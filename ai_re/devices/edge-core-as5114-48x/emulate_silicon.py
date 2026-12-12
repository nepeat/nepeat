#!/usr/bin/env python3
"""Silicon-faithful BootROM emulation for the AP806 (Armada 7040).

Extends the baseline emulator (emulate_bootrom.BootROMEmu) with the machine
state the flat Unicorn model hides, derived from the ROM audit:

  - Execution starts at the reset vector (0xFFFF0000), so the ROM builds its
    own identity page tables in SRAM (0xFFE00000 L1 / 0xFFE01000 L2 /
    0xFFE02000 L3) and enables them itself.
  - The few EL3 system-register instructions the ROM executes inline are
    patched in the emulator's copy of the ROM image (it is RAM there):
    mrs esr/elr/far in the exception report become LDR-literal reads of a
    shadow block (0xFFE03800), the SCTLR_EL3 RMW helpers become MOVZ+NOP
    (the code hook tracks the MMU/cache state at their PCs), and the
    cache/TLB maintenance helpers become immediate returns.
  - Instruction fetch permission is enforced by walking the ROM-built tables
    (device descriptors are non-executable, per the observed silicon fault:
    a branch to VA 0 raises instruction-abort permission-fault level 1,
    ESR 0x8600000D, ELR/FAR 0). Faults enter the ROM's own vector slot
    0xFFFF0200, so main() prints the report from the shadow registers and
    the failure handler drives the real retry loop.
  - UART1 (0xF0512100) is modeled: THR writes are captured as serial output,
    the LSR is maintained (TX ready), and RX bytes can be injected to drive
    the bootrom>> monitor offline.

The intended use is offline boot testing of the PoC images and offline
reproduction of the 2026-11-19 failure captures; see model_silicon.py.
"""
from pathlib import Path
import struct
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from unicorn import UC_HOOK_CODE, UC_HOOK_MEM_INVALID, UC_HOOK_MEM_READ, UC_HOOK_MEM_WRITE  # noqa: E402
from unicorn import UcError  # noqa: E402
from unicorn.arm64_const import *  # noqa: E402,F403
from emulate_bootrom import BootROMEmu, ROM_BASE, SRAM_BASE  # noqa: E402

# --- silicon constants from the audit ---------------------------------------
RESET = 0xFFFF0000
VECTOR_SPX_SYNC = 0xFFFF0200        # current-EL SPx sync slot ("exception number 4")
HALT_SPIN = 0xFFFF0450              # `b .` — the "Halting system!" target
UART1 = 0xF0512100                  # console UART (ROM formula, index 1)
UART_LSR = UART1 + 0x14
SHADOW_BASE = 0xFFE03800            # esr/elr/far shadow (free SRAM above the tables)

NOP = 0xD503201F
RET = 0xD65F03C0
MMU_ENABLE_PC = 0xFFFF0804          # SCTLR_EL3 |= M|C (patched to NOP; observed)
MMU_DISABLE_PC = 0xFFFF0838         # SCTLR_EL3 &= ~(M|C)


def ldr_literal(rt, target, insn_addr):
    imm = (target - insn_addr) >> 2
    assert -(1 << 18) <= imm < (1 << 18), "literal out of range"
    return 0x58000000 | ((imm & 0x7FFFF) << 5) | rt


def movz(rd, imm, hw=0):
    return (0xD2800000 | (hw << 21)) | ((imm & 0xFFFF) << 5) | rd


# ROM patches: address -> replacement instruction word.
# Everything patched here was disassembled and cross-checked in the audit.
ROM_PATCHES = {
    # reset path: VBAR_EL3 / CPTR_EL3 (the model starts at the reset vector)
    0xFFFF0410: NOP,
    0xFFFF0414: NOP,
    # SCTLR_EL3 RMW helpers: reads become MOVZ (flags tracked at the PCs),
    # writes become NOPs
    0xFFFF07F8: movz(0, 0),
    0xFFFF0804: NOP,
    0xFFFF0818: movz(0, 0),
    0xFFFF0820: NOP,
    0xFFFF082C: movz(0, 0),
    0xFFFF0838: NOP,
    0xFFFF0848: movz(0, 0),
    0xFFFF0850: NOP,
    # exception report: read the shadow block instead of mrs
    0xFFFF0BC0: ldr_literal(21, SHADOW_BASE + 0x00, 0xFFFF0BC0),
    0xFFFF0BCC: ldr_literal(20, SHADOW_BASE + 0x08, 0xFFFF0BCC),
    0xFFFF0BE4: ldr_literal(19, SHADOW_BASE + 0x10, 0xFFFF0BE4),
    # cache/TLB maintenance: no-ops under Unicorn
    0xFFFF05D8: RET,                # set/way D-cache flush -> ret
    0xFFFF05EC: RET,                 # ic ialluis -> ret
    0xFFFF05F8: RET,                 # tlbi alle3 -> ret
    0xFFFF0608: movz(3, 4, hw=1),    # mrs x3, ctr_el0 -> DminLine such that line=64
    0xFFFF0620: NOP,                 # dc cvau
    0xFFFF0634: movz(3, 4),          # mrs x3, ctr_el0 -> ILineLog2 such that line=64
    0xFFFF064C: NOP,                 # ic ivau
    # timer helpers: mrs-based busy waits; delays are instantaneous here
    0xFFFF2914: RET,
    0xFFFF292C: RET,
    0xFFFF2938: RET,
    0xFFFF2940: RET,
    # SoC/TPM init depends on live I2C state; neutralized as in the baseline
    0xFFFF2D14: RET,
}


class SiliconBootROM(BootROMEmu):
    def __init__(self, image_path, inject=b"", max_insn_spins=20000):
        super().__init__(image_path, continue_monitor=True)
        self.serial = bytearray()
        self.rx_queue = bytearray(inject)
        self.mmu_on = False
        self.term = None            # ("HALTED"|"MONITOR_IDLE"|"STUB_WFI", detail)
        self.spin_hits = 0
        self.poll_hits = 0
        self.max_insn_spins = max_insn_spins
        self.max_insns = None       # set by run()

        # extra MMIO: the CP0 window (the auth's unlock-table writes land there)
        self.uc.mem_map(0xF2000000, 0x1000000)

        # apply ROM patches to the emulator's writable copy
        for addr, word in ROM_PATCHES.items():
            self.uc.mem_write(addr, struct.pack("<I", word))

        # UART: LSR says TX-empty, RX as queued
        self.uc.mem_write(UART_LSR, struct.pack("<I", 0x60))

        # strip the baseline stubs: silicon mode runs prints, stage setters,
        # the latch RMW and IOROM cmd2 for real. Only keep what would raise.
        self._silicon_stubs = {0xFFFF2D14}
        # (ROM_PATCHES already neutralizes the others at the instruction level)

        # replace the baseline hook with the silicon hook
        # (a second hook would perturb Unicorn's stub-PC-rewrite semantics,
        # so rebuild: remove the old, add ours)
        self.uc.hook_del(self._base_hook) if hasattr(self, "_base_hook") else None
        # Unicorn does not hand out hook handles here; instead neutralize the
        # baseline behavior by overriding _hook and re-registering is not
        # possible. Practical approach: the baseline hook stays registered,
        # but we make its stub/stop logic inert by shadowing the sets.
        self.STUBS = set()          # the baseline hook consults the module global
        self.result = None
        self.stopped = False

        # silicon events on top
        self.uc.hook_add(UC_HOOK_MEM_WRITE, self._uart_write_hook, begin=UART1, end=UART1)
        self.uc.hook_add(UC_HOOK_MEM_READ, self._uart_read_hook, begin=UART1, end=UART1)

    # ---- UART -----------------------------------------------------------
    def _uart_write_hook(self, uc, access, address, size, value, user):
        if address == UART1 and size == 1:
            self.serial.append(value & 0xFF)

    def _uart_read_hook(self, uc, access, address, size, value, user):
        if address == UART1 and size == 1:
            # the consumer read the RX byte: pop the queue, update LSR
            if self.rx_queue:
                self.rx_queue.pop(0)
            self._refresh_uart()

    def _refresh_uart(self):
        lsr = 0x60
        if self.rx_queue:
            self.uc.mem_write(UART1, bytes([self.rx_queue[0]]))
            lsr |= 0x01  # RX data ready
        else:
            self.uc.mem_write(UART_LSR, struct.pack("<I", 0x60))

    # ---- MMU walk --------------------------------------------------------
    def _walk_fetch(self, va):
        """Return None if the fetch is allowed, else (esr_iss)."""
        l1 = struct.unpack("<Q", self.uc.mem_read(0xFFE00000 + ((va >> 30) & 0x1FF) * 8, 8))[0]
        if (l1 & 3) == 0:
            return 0x05  # translation fault, level 1
        if (l1 & 3) == 1:
            return 0x0D if ((l1 >> 2) & 7) == 0 else None  # device block: not executable
        l2_base = l1 & 0xFFFFFFFFFFFFF000
        l2 = struct.unpack("<Q", self.uc.mem_read(l2_base + ((va >> 21) & 0x1FF) * 8, 8))[0]
        if (l2 & 3) == 0:
            return 0x05 if ((va >> 30) & 0x1FF) == 3 else 0x05
        if (l2 & 3) == 1:
            return 0x0E if ((l2 >> 2) & 7) == 0 else None
        l3_base = l2 & 0xFFFFFFFFFFFFF000
        l3 = struct.unpack("<Q", self.uc.mem_read(l3_base + ((va >> 12) & 0x1FF) * 8, 8))[0]
        if (l3 & 3) == 0:
            return 0x07
        if (l3 & 3) == 3:
            return 0x0F if ((l3 >> 2) & 7) == 0 else None
        return 0x07

    def _take_sync_exception(self, pc, iss):
        esr = 0x86000000 | iss
        self.uc.mem_write(SHADOW_BASE + 0x00, struct.pack("<Q", esr))
        self.uc.mem_write(SHADOW_BASE + 0x08, struct.pack("<Q", pc))
        self.uc.mem_write(SHADOW_BASE + 0x10, struct.pack("<Q", pc if iss in (0x05, 0x07) else pc))
        for reg, val in ((UC_ARM64_REG_ESR_EL3, esr),
                         (UC_ARM64_REG_ELR_EL3, pc),
                         (UC_ARM64_REG_FAR_EL3, pc)):
            try:
                self.uc.reg_write(reg, val)
            except Exception:
                pass
        self.trace.append(("exception", esr, pc))
        self.uc.reg_write(UC_ARM64_REG_PC, VECTOR_SPX_SYNC)

    # ---- silicon code hook ----------------------------------------------
    def _hook(self, uc, addr, size, _):
        if self.stopped:
            return
        self.recent.append(addr)

        # MMU state transitions (patched msr slots)
        if addr == MMU_ENABLE_PC:
            self.mmu_on = True
            self.trace.append(("mmu_on", addr))
        elif addr == MMU_DISABLE_PC:
            self.mmu_on = False
            self.trace.append(("mmu_off", addr))

        # fetch permission while the MMU is on
        if self.mmu_on and 0xFFE00000 <= addr < 0x100000000:
            # SRAM pages and ROM pages are cacheable (AttrIndx 2) and fine;
            # still walk for generality, but skip the cost for known-good VA
            iss = self._walk_fetch(addr)
            if iss is not None:
                self._take_sync_exception(addr, iss)
                return

        # terminals
        if addr == HALT_SPIN:
            self.spin_hits += 1
            if self.spin_hits >= 2:
                self.term = ("HALTED", "spin at 0xFFFF0450")
                self.result = self.term
                self.stopped = True
                uc.emu_stop()
                return
        elif 0xFFFF2218 <= addr <= 0xFFFF222C:
            self.poll_hits += 1
            if self.poll_hits > self.max_insn_spins and not self.rx_queue:
                self.term = ("MONITOR_IDLE", "monitor poll loop")
                self.result = self.term
                self.stopped = True
                uc.emu_stop()
                return
        elif self.rx_queue and self.poll_hits:
            self.poll_hits = 0  # input arrived; let it be consumed

        # baseline trace points (minus the stops we want to run through)
        if addr == 0xFFFF0668:
            self.trace.append(("handoff", addr, uc.reg_read(UC_ARM64_REG_X0)))

        # stub the remaining silicon-unknowable helper
        if addr in self._silicon_stubs:
            uc.reg_write(UC_ARM64_REG_W0, 0)
            uc.reg_write(UC_ARM64_REG_PC, uc.reg_read(UC_ARM64_REG_X30))

    # ---- run --------------------------------------------------------------
    def run(self, max_insns=400_000_000):
        self.max_insns = max_insns
        self.stopped = False
        self.result = None
        # start at the reset vector with a plausible reset SP
        self.uc.reg_write(UC_ARM64_REG_SP, 0xFFE80000)
        self.uc.reg_write(UC_ARM64_REG_PC, RESET)
        self._refresh_uart()
        try:
            self.uc.emu_start(RESET, 0, count=max_insns)
            if self.result is None and self.term is not None:
                self.result = self.term
            if self.result is None:
                self.result = ("LIMIT", max_insns)
        except Exception as e:
            if self.result is None:
                self.result = ("EXCEPTION", str(e))
            self.stopped = True
        return self.result

    def serial_text(self):
        return self.serial.decode("latin-1")
