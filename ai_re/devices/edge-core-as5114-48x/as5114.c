/* AP806 boot environment for the Edge-Core AS5114-48X. GPL-2.0-or-later. */
#include "qemu/osdep.h"
#include "qemu/units.h"
#include "qemu/log.h"
#include "qemu/timer.h"
#include "qapi/error.h"
#include "qom/object.h"
#include "hw/core/boards.h"
#include "hw/core/sysbus.h"
#include "hw/core/qdev-properties.h"
#include "hw/arm/machines-qom.h"
#include "hw/char/serial-mm.h"
#include "hw/intc/arm_gic.h"
#include "system/address-spaces.h"
#include "system/system.h"
#include "target/arm/cpu.h"
#include "target/arm/cpu-qom.h"

#define TYPE_AS5114_MACHINE MACHINE_TYPE_NAME("as5114")
OBJECT_DECLARE_SIMPLE_TYPE(As5114State, AS5114_MACHINE)

#define AP_BASE 0xf0000000ULL
#define CP_BASE 0xf2000000ULL
#define DEVICE_SIZE 0x1000000ULL
#define FLASH_BASE 0xf8000000ULL
#define SRAM_BASE 0xffe00000ULL
#define ROM_BASE 0xffff0000ULL

struct As5114State {
    MachineState parent;
    MemoryRegion ap;
    MemoryRegion cp;
    MemoryRegion sram;
    MemoryRegion flash;
    MemoryRegion rom;
    MemoryRegion low_dram;
    MemoryRegion high_dram;
    GICState gic;
    uint32_t *ap_regs;
    uint32_t *cp_regs;
    uint8_t *cp_read_seen;
    uint8_t *cp_write_seen;
    bool blank_kak;
    char *kak_digest_hex;
    uint8_t kak_digest[32];
    bool kak_digest_valid;
    bool strap_compat;
    bool insecure_latch;
    bool trace_timer;
    ARMCPU *cpu;
    QEMUTimer *diagnostic_timer;
    uint8_t spi_command;
    unsigned spi_position;
    uint32_t spi_address;
    uint8_t eeprom[256];
    uint16_t eeprom_pointer;
    unsigned i2c_pointer_bytes;
    bool i2c_started;
    bool i2c_expect_address;
    bool i2c_read;
    bool i2c_expect_pointer;
};

/* Raw sibling TN48M readout, including ECC and lock words. */
static const uint32_t hd_fuses[64][4] = {
    [0] = { 0x1001b1b5, 0x1f03e04c, 1 },
    [25] = { 0x11164362, 0x6474495d, 1 },
    [26] = { 0x8847d505, 0x345b9e93, 1 },
    [27] = { 0x20b6f371, 0xfa49c554, 1 },
    [28] = { 0x6854677c, 0xf673e71c, 1 },
    [29] = { 0x0bd852b5, 0x46000000, 1 },
    [30] = { 0xc0dec0de, 0x0a000000, 1 },
    [31] = { 0xde8de800, 0x6a000000, 1 },
    [37] = { 1, 0x86000000, 1 },
    [38] = { 1, 0x86000000, 1 },
    [39] = { 1, 0x86000000, 1 },
};

static const uint32_t ap_ld[2][8] = {
    { 0x001c2818, 0x3a586f2a, 0x686e2854, 0x000a6a6a,
      0, 0, 0x00000080, 0 },
    { 1, 0x8000c000, 0, 0, 0, 0, 0, 0 },
};

static const uint32_t cp_ld[2][8] = {
    { 0x000340b9, 0x3a584a31, 0, 0, 0, 0, 0, 0 },
    { 0x000000d3, 1, 0, 0, 0, 0, 0, 0 },
};

static uint32_t as5114_word(As5114State *s, bool cp, hwaddr offset)
{
    uint32_t *regs = cp ? s->cp_regs : s->ap_regs;

    if (!cp && offset >= 0x6f9000 && offset < 0x6f9400) {
        unsigned row = (offset - 0x6f9000) / 16;
        unsigned word = ((offset - 0x6f9000) % 16) / 4;

        if (s->kak_digest_valid && row >= 25 && row <= 29) {
            /* Our KAK-digest rows: 7 bytes per row, w0 LE + low 3 of w1,
               same encoding as the recorded factory rows (top byte = ECC,
               unread by the ROM). */
            const uint8_t *d = &s->kak_digest[(row - 25) * 7];
            switch (word) {
            case 0: return d[0] | d[1] << 8 | d[2] << 16 | (uint32_t)d[3] << 24;
            case 1: return d[4] | d[5] << 8 | d[6] << 16;
            default: return 1; /* lock word, as the recorded rows have */
            }
        }
        if (s->blank_kak && row >= 25 && row <= 29) {
            return 0;
        }
        return hd_fuses[row][word];
    }
    if (!cp && offset >= 0x6f8f00 && offset < 0x6f8f20) {
        unsigned bank = (regs[0x6f8008 / 4] >> 6) & 1;
        return ap_ld[bank][(offset - 0x6f8f00) / 4];
    }
    if (cp && offset >= 0x400f00 && offset < 0x400f20) {
        unsigned bank = (regs[0x400008 / 4] >> 6) & 1;
        return cp_ld[bank][(offset - 0x400f00) / 4];
    }
    return regs[offset / 4];
}

static uint64_t as5114_mmio_read(void *opaque, hwaddr addr, unsigned size)
{
    As5114State *s = opaque;
    bool cp = addr >= DEVICE_SIZE;
    hwaddr offset = cp ? addr - DEVICE_SIZE : addr;
    uint32_t word = as5114_word(s, cp, offset & ~3ULL);
    unsigned shift = (offset & 3) * 8;
    bool ld = cp ? offset >= 0x400f00 && offset < 0x400f20 :
                   offset >= 0x6f8f00 && offset < 0x6f8f20;

    if (ld && qemu_loglevel_mask(LOG_UNIMP)) {
        uint32_t *regs = cp ? s->cp_regs : s->ap_regs;
        unsigned bank = (regs[cp ? 0x400008 / 4 : 0x6f8008 / 4] >> 6) & 1;

        qemu_log_mask(LOG_UNIMP,
                      "as5114 pc=%08" PRIx64 " LD%u read %08" HWADDR_PRIx
                      " = %08x\n",
                      current_cpu ? ARM_CPU(current_cpu)->env.pc : 0,
                      bank, (hwaddr)((cp ? CP_BASE : AP_BASE) + offset), word);
    } else if (qemu_loglevel_mask(LOG_UNIMP) &&
        ((cp && !s->cp_read_seen[offset / 4]) ||
         (!cp && ((offset >= 0x6f9000 && offset < 0x6f9400) ||
                  offset == 0x6f4730 || offset == 0x6f82d4)))) {
        if (cp) {
            s->cp_read_seen[offset / 4] = 1;
        }
        qemu_log_mask(LOG_UNIMP,
                      "as5114 pc=%08" PRIx64 " read %08" HWADDR_PRIx " = %08x\n",
                      current_cpu ? ARM_CPU(current_cpu)->env.pc : 0,
                      (hwaddr)((cp ? CP_BASE : AP_BASE) + offset), word);
    }
    return ((uint64_t)word >> shift) & ((1ULL << (size * 8)) - 1);
}

static uint8_t as5114_spi_exchange(As5114State *s, uint8_t output)
{
    const uint8_t jedec_id[] = { 0xc2, 0x20, 0x18 };
    uint8_t *flash = memory_region_get_ram_ptr(&s->flash);

    if (!s->spi_command) {
        s->spi_command = output;
        s->spi_position = 0;
        s->spi_address = 0;
        return 0;
    }

    switch (s->spi_command) {
    case 0x9f:
        return s->spi_position++ < sizeof(jedec_id) ?
               jedec_id[s->spi_position - 1] : 0;
    case 0x03:
    case 0x0b:
        if (s->spi_position++ < 3) {
            s->spi_address = (s->spi_address << 8) | output;
            return 0;
        }
        if (s->spi_command == 0x0b && s->spi_position == 4) {
            return 0;
        }
        return flash[(s->spi_address++) & (16 * MiB - 1)];
    case 0x05:
    case 0x35:
        return 0;
    default:
        return 0xff;
    }
}

static void as5114_i2c_step(As5114State *s, uint32_t control)
{
    uint32_t *regs = s->cp_regs;
    const unsigned base = 0x701000 / 4;
    uint8_t data = regs[base + 1];

    if (control & 0x10) {
        s->i2c_started = false;
        regs[base + 2] = control & ~0x08;
        regs[base + 3] = 0xf8;
        return;
    }
    if (control & 0x20) {
        regs[base + 3] = s->i2c_started ? 0x10 : 0x08;
        s->i2c_started = true;
        s->i2c_expect_address = true;
    } else if (s->i2c_started && s->i2c_expect_address) {
        s->i2c_read = data & 1;
        s->i2c_expect_address = false;
        s->i2c_expect_pointer = !s->i2c_read;
        if (s->i2c_expect_pointer) {
            s->i2c_pointer_bytes = 0;
            s->eeprom_pointer = 0;
        }
        regs[base + 3] = (data >> 1) == 0x56 ?
                         (s->i2c_read ? 0x40 : 0x18) :
                         (s->i2c_read ? 0x48 : 0x20);
    } else if (s->i2c_started && s->i2c_read) {
        regs[base + 1] = s->eeprom[(s->eeprom_pointer++) & 0xff];
        regs[base + 3] = (control & 0x04) ? 0x50 : 0x58;
    } else if (s->i2c_started) {
        if (s->i2c_expect_pointer) {
            s->eeprom_pointer = (s->eeprom_pointer << 8) | data;
            s->i2c_pointer_bytes++;
            s->i2c_expect_pointer = s->i2c_pointer_bytes < 2;
        }
        regs[base + 3] = 0x28;
    }
    regs[base + 2] = (control & ~0x20) | 0x08;
}

static void as5114_init_eeprom(As5114State *s)
{
    static const uint8_t mac[] = { 0x02, 0, 0, 0, 0x51, 0x14 };
    const char product[] = "AS5114-48X-O-AC-F";
    const char platform[] = "arm64-accton_as5114_48x-r0";
    size_t pos = 11;
    uint32_t crc = UINT32_MAX;

    memcpy(s->eeprom, "TlvInfo", 7);
    s->eeprom[8] = 1;
    s->eeprom[pos++] = 0x21;
    s->eeprom[pos++] = strlen(product);
    memcpy(s->eeprom + pos, product, strlen(product));
    pos += strlen(product);
    s->eeprom[pos++] = 0x24;
    s->eeprom[pos++] = sizeof(mac);
    memcpy(s->eeprom + pos, mac, sizeof(mac));
    pos += sizeof(mac);
    s->eeprom[pos++] = 0x28;
    s->eeprom[pos++] = strlen(platform);
    memcpy(s->eeprom + pos, platform, strlen(platform));
    pos += strlen(platform);
    s->eeprom[pos++] = 0xfe;
    s->eeprom[pos++] = 4;
    s->eeprom[9] = (pos + 4 - 11) >> 8;
    s->eeprom[10] = pos + 4 - 11;

    for (size_t i = 0; i < pos; i++) {
        crc ^= s->eeprom[i];
        for (unsigned bit = 0; bit < 8; bit++) {
            crc = (crc >> 1) ^ (0xedb88320U & -(crc & 1));
        }
    }
    crc = ~crc;
    s->eeprom[pos++] = crc >> 24;
    s->eeprom[pos++] = crc >> 16;
    s->eeprom[pos++] = crc >> 8;
    s->eeprom[pos] = crc;
    s->cp_regs[0x70100c / 4] = 0xf8;
}

static void as5114_mmio_write(void *opaque, hwaddr addr,
                              uint64_t value, unsigned size)
{
    As5114State *s = opaque;
    bool cp = addr >= DEVICE_SIZE;
    hwaddr offset = cp ? addr - DEVICE_SIZE : addr;
    uint32_t *regs = cp ? s->cp_regs : s->ap_regs;
    uint32_t mask = (size == 4 ? UINT32_MAX : (1U << (size * 8)) - 1);
    unsigned shift = (offset & 3) * 8;
    bool old_cs = cp && offset == 0x700600 && (regs[offset / 4] & 1);

    if (!cp && offset >= 0x6f9000 && offset < 0x6f9400) {
        return;
    }
    if (cp && qemu_loglevel_mask(LOG_UNIMP) &&
        !s->cp_write_seen[offset / 4]) {
        s->cp_write_seen[offset / 4] = 1;
        qemu_log_mask(LOG_UNIMP,
                      "as5114 write %08" HWADDR_PRIx " = %08x\n",
                      (hwaddr)((cp ? CP_BASE : AP_BASE) + offset),
                      (uint32_t)value);
    }
    mask <<= shift;
    regs[offset / 4] = (regs[offset / 4] & ~mask) |
                       (((uint32_t)value << shift) & mask);
    if (cp && offset == 0x700600) {
        bool new_cs = regs[offset / 4] & 1;

        if (old_cs != new_cs) {
            s->spi_command = 0;
            s->spi_position = 0;
        }
    }
    if (cp && offset == 0x700608 && (regs[0x700600 / 4] & 1)) {
        regs[0x70060c / 4] = as5114_spi_exchange(s, value & 0xff);
        regs[0x700610 / 4] |= 1;
    }
    if (cp && offset == 0x701008) {
        as5114_i2c_step(s, regs[offset / 4]);
    }
}

static const MemoryRegionOps as5114_ap_ops = {
    .read = as5114_mmio_read,
    .write = as5114_mmio_write,
    .endianness = DEVICE_LITTLE_ENDIAN,
    .valid = { .min_access_size = 1, .max_access_size = 4 },
};

/* The CP window uses the same register logic with an offset marker. */
static uint64_t as5114_cp_read(void *opaque, hwaddr addr, unsigned size)
{
    return as5114_mmio_read(opaque, addr + DEVICE_SIZE, size);
}

static void as5114_cp_write(void *opaque, hwaddr addr,
                            uint64_t value, unsigned size)
{
    as5114_mmio_write(opaque, addr + DEVICE_SIZE, value, size);
}

static const MemoryRegionOps as5114_cp_ops = {
    .read = as5114_cp_read,
    .write = as5114_cp_write,
    .endianness = DEVICE_LITTLE_ENDIAN,
    .valid = { .min_access_size = 1, .max_access_size = 4 },
};

static bool as5114_get_blank_kak(Object *obj, Error **errp)
{
    return AS5114_MACHINE(obj)->blank_kak;
}

static void as5114_set_blank_kak(Object *obj, bool value, Error **errp)
{
    AS5114_MACHINE(obj)->blank_kak = value;
}

static char *as5114_get_kak_digest(Object *obj, Error **errp)
{
    return g_strdup(AS5114_MACHINE(obj)->kak_digest_hex);
}

static void as5114_set_kak_digest(Object *obj, const char *value, Error **errp)
{
    As5114State *s = AS5114_MACHINE(obj);

    g_free(s->kak_digest_hex);
    s->kak_digest_hex = g_strdup(value);
    s->kak_digest_valid = false;
    if (!value) {
        return;
    }
    if (strlen(value) != 64) {
        error_setg(errp, "kak-digest must be 64 hex characters");
        return;
    }
    uint8_t out[32];
    for (unsigned i = 0; i < 32; i++) {
        char hex[3] = { value[2 * i], value[2 * i + 1], 0 };
        char *end;
        unsigned long b = strtoul(hex, &end, 16);
        if (*end) {
            error_setg(errp, "kak-digest is not valid hex");
            return;
        }
        out[i] = b;
    }
    memcpy(s->kak_digest, out, 32);
    s->kak_digest_valid = true;
}

static bool as5114_get_strap_compat(Object *obj, Error **errp)
{
    return AS5114_MACHINE(obj)->strap_compat;
}

static void as5114_set_strap_compat(Object *obj, bool value, Error **errp)
{
    AS5114_MACHINE(obj)->strap_compat = value;
}

static bool as5114_get_insecure_latch(Object *obj, Error **errp)
{
    return AS5114_MACHINE(obj)->insecure_latch;
}

static void as5114_set_insecure_latch(Object *obj, bool value, Error **errp)
{
    AS5114_MACHINE(obj)->insecure_latch = value;
}

static bool as5114_get_trace_timer(Object *obj, Error **errp)
{
    return AS5114_MACHINE(obj)->trace_timer;
}

static void as5114_set_trace_timer(Object *obj, bool value, Error **errp)
{
    AS5114_MACHINE(obj)->trace_timer = value;
}

static void as5114_timer_diagnostic(void *opaque)
{
    As5114State *s = opaque;
    CPUARMState *env = &s->cpu->env;

    fprintf(stderr, "as5114 timer pc=%016" PRIx64 " cntfrq=%" PRIu64
            " virt_ctl=%" PRIx64 " virt_cval=%" PRIu64
            " phys_ctl=%" PRIx64 "\n",
            env->pc, env->cp15.c14_cntfrq,
            env->cp15.c14_timer[GTIMER_VIRT].ctl,
            env->cp15.c14_timer[GTIMER_VIRT].cval,
            env->cp15.c14_timer[GTIMER_PHYS].ctl);
    timer_mod(s->diagnostic_timer,
              qemu_clock_get_ms(QEMU_CLOCK_VIRTUAL) + 1000);
}

static void as5114_init(MachineState *machine)
{
    As5114State *s = AS5114_MACHINE(machine);
    MemoryRegion *sysmem = get_system_memory();
    Object *cpu = object_new(machine->cpu_type);
    DeviceState *cpu_dev = DEVICE(cpu);
    DeviceState *gic_dev = DEVICE(&s->gic);
    SysBusDevice *gic_bus = SYS_BUS_DEVICE(&s->gic);
    const unsigned ppi_base = 320 - 16;

    object_property_set_bool(cpu, "has_el3", true, &error_fatal);
    qdev_prop_set_uint64(cpu_dev, "cntfrq", 25000000);
    qdev_realize(cpu_dev, NULL, &error_fatal);
    s->cpu = ARM_CPU(cpu);

    memory_region_init_alias(&s->low_dram, NULL, "as5114.low-dram",
                             machine->ram, 0, 3 * GiB);
    memory_region_add_subregion(sysmem, 0, &s->low_dram);
    memory_region_init_alias(&s->high_dram, NULL, "as5114.high-dram",
                             machine->ram, 3 * GiB, 5 * GiB);
    memory_region_add_subregion(sysmem, 0x100000000ULL, &s->high_dram);
    memory_region_init_ram(&s->sram, NULL, "as5114.sram",
                           512 * KiB, &error_fatal);
    memory_region_add_subregion(sysmem, SRAM_BASE, &s->sram);
    memory_region_init_rom(&s->rom, NULL, "as5114.rom",
                           64 * KiB, &error_fatal);
    memory_region_add_subregion(sysmem, ROM_BASE, &s->rom);
    memory_region_init_rom(&s->flash, NULL, "as5114.flash",
                           16 * MiB, &error_fatal);
    memset(memory_region_get_ram_ptr(&s->flash), 0xff, 16 * MiB);
    memory_region_add_subregion(sysmem, FLASH_BASE, &s->flash);

    s->ap_regs = g_new0(uint32_t, DEVICE_SIZE / 4);
    s->cp_regs = g_new0(uint32_t, DEVICE_SIZE / 4);
    s->cp_read_seen = g_new0(uint8_t, DEVICE_SIZE / 4);
    s->cp_write_seen = g_new0(uint8_t, DEVICE_SIZE / 4);
    s->ap_regs[0x6f4730 / 4] = (2 << 8) | 1;
    s->ap_regs[0x6f4720 / 4] = ROM_BASE + 0xb000;
    s->ap_regs[0x6f4724 / 4] = 1;
    s->ap_regs[0x6f82d4 / 4] = s->strap_compat ? 0x200 : 0x0055001a;
    s->ap_regs[0x6f82d8 / 4] = s->strap_compat ? 0x200 : 0x0055001a;
    if (s->insecure_latch) {
        /* Power-on state of an unfused part: secure-latch bit0 clear, so the
           ROM (0xFFFF0C84/0xFFFF19C0) takes its non-secure path natively:
           the UART detect runs, the type-1 extension auth is skipped
           (0xFFFF167C) and the image signature verify too (0xFFFF1008).
           The boot device then comes from the S@R strap (0xFFFF2C5C), so
           select SPI (device field 2) as the baseline strap does. */
        s->ap_regs[0x6f4730 / 4] = 2 << 8;
        s->ap_regs[0x6f82d4 / 4] = 0x200;
        s->ap_regs[0x6f82d8 / 4] = 0x200;
    }
    as5114_init_eeprom(s);

    memory_region_init_io(&s->ap, OBJECT(s), &as5114_ap_ops, s,
                          "as5114.ap", DEVICE_SIZE);
    memory_region_add_subregion_overlap(sysmem, AP_BASE, &s->ap, -1);
    memory_region_init_io(&s->cp, OBJECT(s), &as5114_cp_ops, s,
                          "as5114.cp", DEVICE_SIZE);
    memory_region_add_subregion(sysmem, CP_BASE, &s->cp);

    qdev_prop_set_uint32(gic_dev, "num-irq", 320);
    qdev_prop_set_uint32(gic_dev, "num-cpu", 1);
    qdev_prop_set_uint32(gic_dev, "revision", 2);
    qdev_prop_set_bit(gic_dev, "has-security-extensions", true);
    qdev_prop_set_bit(gic_dev, "has-virtualization-extensions", true);
    sysbus_realize(gic_bus, &error_fatal);
    sysbus_mmio_map(gic_bus, 0, 0xf0210000);
    sysbus_mmio_map(gic_bus, 1, 0xf0220000);
    sysbus_mmio_map(gic_bus, 2, 0xf0240000);
    sysbus_mmio_map(gic_bus, 3, 0xf0260000);
    sysbus_connect_irq(gic_bus, 0, qdev_get_gpio_in(cpu_dev, ARM_CPU_IRQ));
    sysbus_connect_irq(gic_bus, 1, qdev_get_gpio_in(cpu_dev, ARM_CPU_FIQ));
    sysbus_connect_irq(gic_bus, 2, qdev_get_gpio_in(cpu_dev, ARM_CPU_VIRQ));
    sysbus_connect_irq(gic_bus, 3, qdev_get_gpio_in(cpu_dev, ARM_CPU_VFIQ));
    sysbus_connect_irq(gic_bus, 4, qdev_get_gpio_in(gic_dev, ppi_base + 9));
    qdev_connect_gpio_out(cpu_dev, GTIMER_PHYS,
                          qdev_get_gpio_in(gic_dev, ppi_base + 14));
    qdev_connect_gpio_out(cpu_dev, GTIMER_VIRT,
                          qdev_get_gpio_in(gic_dev, ppi_base + 11));
    qdev_connect_gpio_out(cpu_dev, GTIMER_HYP,
                          qdev_get_gpio_in(gic_dev, ppi_base + 10));
    qdev_connect_gpio_out(cpu_dev, GTIMER_SEC,
                          qdev_get_gpio_in(gic_dev, ppi_base + 13));
    serial_mm_init(sysmem, 0xf0512000, 2,
                   qdev_get_gpio_in(gic_dev, 19), 25000000,
                   serial_hd(0), DEVICE_LITTLE_ENDIAN);
    serial_mm_init(sysmem, 0xf0512100, 2,
                   qdev_get_gpio_in(gic_dev, 29), 25000000,
                   serial_hd(1), DEVICE_LITTLE_ENDIAN);
    if (s->trace_timer) {
        s->diagnostic_timer = timer_new_ms(QEMU_CLOCK_VIRTUAL,
                                           as5114_timer_diagnostic, s);
        timer_mod(s->diagnostic_timer,
                  qemu_clock_get_ms(QEMU_CLOCK_VIRTUAL) + 1000);
    }
    object_unref(cpu);
}

static void as5114_machine_instance_init(Object *obj)
{
    As5114State *s = AS5114_MACHINE(obj);

    object_initialize_child(obj, "gic", &s->gic, TYPE_ARM_GIC);
    object_property_add_bool(obj, "blank-kak", as5114_get_blank_kak,
                             as5114_set_blank_kak);
    object_property_add_bool(obj, "strap-compat", as5114_get_strap_compat,
                             as5114_set_strap_compat);
    object_property_add_bool(obj, "insecure-latch", as5114_get_insecure_latch,
                             as5114_set_insecure_latch);
    object_property_add_str(obj, "kak-digest", as5114_get_kak_digest,
                            as5114_set_kak_digest);
    object_property_add_bool(obj, "trace-timer", as5114_get_trace_timer,
                             as5114_set_trace_timer);
}

static void as5114_machine_class_init(ObjectClass *oc, const void *data)
{
    MachineClass *mc = MACHINE_CLASS(oc);

    mc->desc = "Edge-Core AS5114-48X AP806 boot environment";
    mc->init = as5114_init;
    mc->default_cpu_type = ARM_CPU_TYPE_NAME("cortex-a72");
    mc->default_ram_size = 8 * GiB;
    mc->default_ram_id = "as5114.dram";
    mc->max_cpus = 1;
}

static const TypeInfo as5114_machine_type = {
    .name = TYPE_AS5114_MACHINE,
    .parent = TYPE_MACHINE,
    .instance_size = sizeof(As5114State),
    .instance_init = as5114_machine_instance_init,
    .class_init = as5114_machine_class_init,
    .interfaces = aarch64_machine_interfaces,
};

static void as5114_machine_register(void)
{
    type_register_static(&as5114_machine_type);
}

type_init(as5114_machine_register)
