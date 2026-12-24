# Ford `HU5T-14C184-AAK`

Body control module, address `0x726`. From the
[2018 Fusion Energi](../../fusion_2018/PROGRESS.md).

## Status
- Static analysis, plus reads and one horn test on the car (2026-12-23). The car runs this part number.
- [Horn over CAN](horn.md): the diagnostic route works on the car; the `0x446` route is untested.
- **Leaving the extended session restarts this module** (from the code, and seen on the car), and so does moving faster than
  about 5 km/h with it open. Do not open it on the road.
- Fault codes stored on the car: `B124D:02` and `B1182:00`, both tyre pressure sensors. Confirmed,
  not failing at that moment.
- Notes and tables: `bcm-can` and `bcm-diag` in `fusion_2018/analysis/atlas/` (local only).
- `firmware/` holds the Ford file (local only); its checksums pass.
