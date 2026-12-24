# third-party material

## rshim-user-space (NVIDIA / Mellanox)

- source: https://github.com/Mellanox/rshim-user-space
- commit: `a0e15b63c7529f292e4c6141445299763bade600`
- licence: offered under GPL-2.0 or BSD-3-Clause; melonshim takes the
  **BSD-3-Clause** option (file headers say `GPL-2.0 or BSD-3-Clause`).

nothing is copied verbatim. `core/ms_regs.h` restates register offsets, masks
and magic numbers from `src/rshim_regs.h`, `src/rshim.h`, `src/rshim.c` and
`src/rshim_pcie.c`; `core/melonshim.c` reimplements the behaviour of these
functions as non-blocking state machines:

| upstream | melonshim |
|---|---|
| `rshim_fifo_msg_update_checksum`, `rshim_fifo_msg_verify_checksum` | `ms_tx_hdr`, control check in `ms_rx_word` |
| `rshim_fifo_input` | `ms_rx_word`, `rx_pump` |
| `rshim_fifo_output`, `rshim_write_delayed`, `rshim_fifo_tx_avail` | `tx_pump`, `fifo_credit` |
| `rshim_fifo_sync` | `fifo_sync` |
| `rshim_access_check` | `ms_claim`, `claim_step` |
| `rshim_work_handler` keepalive, `rshim_handle_ownership_transfer` | `ownership_step`, `yield_step` |
| `rshim_update_locked_mode` | lock checks in `ms_claim`, `claim_step`, `ownership_step` |
| `rshim_reset_control` | `write_reset_key`, `ms_reset` |
| `rshim_boot_open`, `rshim_boot_write`, `rshim_boot_release` | `ms_boot_begin`, `ms_boot_write`, `ms_boot_finish` |
| `rshim_net_rx`, `rshim_net_tx` (framing, limits, default MAC addresses) | `ms_net_read`, `ms_net_write`, `net_init` |
| `rshim_log_show` (log window, semaphore, message layout) | `ms_log_read`, `rshim_log_decode` |
| `rshim_pcie_read` / `rshim_pcie_write` (BF2 address form) | `MS_REG`, `msRd64` / `msWr64` |

deliberate differences are commented at the spot and listed in
[PLAN.md](PLAN.md#where-melonshim-departs-from-upstream). `make check-upstream`
fetches the pinned commit and asserts every constant.

upstream licence text (BSD-3-Clause part):

```
Copyright (c) 2024 NVIDIA CORPORATION & AFFILIATES. All rights reserved.
Copyright (C) 2019-2023 Mellanox Technologies. All Rights Reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this
   list of conditions, and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice,
   this list of conditions, and the following disclaimer in the documentation
   and/or other materials provided with the distribution.

3. Neither the name of the copyright holder nor the names of its contributors
   may be used to endorse or promote products derived from this software without
   specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE
LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.
```

## bfscripts (NVIDIA / Mellanox)

- source: https://github.com/Mellanox/bfscripts
- used as a reference for the BFB image header layout, image ids and CRC
  (`mlx-mkbfb`), reimplemented in `host/bfb.c`, and run by `make test-bfb` to build
  test images. nothing is copied. `bfb-install` was read for the order of
  installer steps and log polling.

## MelonDMA

- source: https://github.com/b-ostrov/MelonDMA (local fork `~/git/melondma`)
- commit: `9f4f475355022ca6a889acc87eca78c84b2f47db`
- licence: Apache-2.0

no MelonDMA file is copied. the DEXT follows its proven DriverKit patterns:
`Start(provider, SUPERDISPATCH)` before caching the provider, the timer on
the `Default` queue with `Cancel`-with-completion teardown
(`MlxPCIDriver::StartEqPoller` / `StopEqPoller`), `IOService::Create` from a
personality property for the user client (`NewUserClient_Impl`), matching
`IOUserClass` under `IOPropertyMatch` (`MlxServiceMatch.h`), the bundle
layout and `.systemextension` naming in its `Makefile`, and the shape of
`loader/mlx_activate.swift` in `loader/activate.swift`.
