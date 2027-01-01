# AWS rack power: 12 V and 52 V

From public sources only, read on 2026-12-25. **AWS has published no drawing, bar size or connector for either system.** Customs records are quoted as the linked page showed them that day. Such pages change and hide older rows.

## Short answer

| | 12 V, "WMW" | 48 V class, 52 V at the device |
|---|---|---|
| Earliest source here | Power shelf certified in July 2020 | Trainium2 racks, December 2024 |
| Voltage | 12.5 V at the shelf | 52 V ± 5 %, so 49.4 to 54.6 V |
| Power shelf | 18 kW, 1440 A | 22 kW, from one record |
| Clip on the device | Two slots, one bar each. Very likely an [Amphenol part for Open Rack v2](open-rack.md#who-made-it) | One slot for one blade. Looks like Open Rack v3 |
| Name in records | WMW; later "12V … RISING POWER" | "RISING POWER 48" |

- **52 V and 48 V are the same system.** 48 V is the class name. 52 V is the nominal input on a device label.
- **The two cannot mate.** Never adapt a 12 V connector to a 52 V bar: it would put four times the voltage into the device.
- **They run side by side.** Records from 2025 and 2026 show 12 V and 48 V parts of the "Rising Power" family being shipped.

## The name

"WMW" very likely means **"Who Made Who"**. That reading comes from public staff profiles and is not confirmed by AWS. The profiles are not linked here, to protect the people.

Customs records use WMW for a rack family and give its voltage:

| Record | Source |
|---|---|
| "WMW RACK 12V FUSION_V3 … 15 N+C", on the page for Amazon Data Services India | [52wmb](https://en.52wmb.com/buyer/66548508) |
| "POWERSHELF, LITE-ON, WMW 12V X6 SAME AS X5 WITH MODIFIED BACK PANEL /MPN:PF-1153-1ADN-LF", April 2024 | [TradeImeX](https://www.tradeimex.in/data/customs-data/Indonesia-85371020-solar-panel-import-data/country-china/port-cengkareng-soekarno-hatta) |
| "LITEON WMW 12V ATSPSU.PS-2322-1ADU-LF" | [Eximpedia](https://www.eximpedia.app/companies/lite-on-technology-corporation/19268523) |
| "PSU, 3KVA, DELTA, ATS-BUILT IN, WMW/MPN:DPS-3000AB-3", importer Amazon Data Services Indonesia, December 2024 | [ImportKey](https://importkey.com/countries/indonesia/hyve-solutions-corporation) |
| "Network Rack Switch Set , model WMW-NW.FUSION_SECONDARY_V2", with six [DMC-12-48R-AS0](../dmc-12-48r-as0/PROGRESS.md) and nine AZ4444-52X-DC-10, March 2025 | [Volza](https://www.volza.com/p/dc-switch/import-data/origin-united-kingdom/) |

## The 12 V system

- **AWS describes the layout for Outposts racks:** "A central power shelf in each Outposts rack converts from AC to DC power and supplies power to servers in the rack via a bus bar architecture." Half the supplies can fail. Figure 3 there shows six supplies above six battery modules, and one vertical bar cover in the middle of the rear. [AWS whitepaper](https://docs.aws.amazon.com/whitepapers/latest/aws-outposts-high-availability-design/aws-outposts-high-availability-design.html)
- **An engineering lead at AWS:** "you simply snap a server into place and that is it". [InfoQ](https://www.infoq.com/news/2020/01/AWS-Outposts-Hybrid/)
- **Rack options:** 10, 15 and 30 kVA; 80 x 24 x 48 inches. [AWS specifications](https://aws.amazon.com/outposts/rack/hardware-specs/)

AWS does not state the voltage of the Outposts bar. That it is this 12 V system is inferred from the layout and the parts.

| Part | Certified output | Source |
|---|---|---|
| Lite-On PF-1153-1ADN-LF, "Power Shelf" | +12.5 V, 1440 A, 18000 W max | [Certificate, July 2020](https://device.report/erac/EESS-200303) |
| Lite-On PS-2322-1ADU-LF, supply with transfer switch | +12.5 V, 240 A, 3000 W max | [Certificate listing](https://device.report/lite-on/ps-2322-1adu-lf) |

Six supplies of 240 A make 1440 A, so the shelf rating is six supplies at full load.

**Amazon patents** show what was considered, not what was built:

- [US10725519B1](https://patents.google.com/patent/US10725519B1/en): shelf with transfer-switch supplies and battery modules feeding the DC bus bars of a rack.
- [US11889652B1](https://patents.google.com/patent/US11889652B1/en): adapter for a server, whose connector "may include prongs or other suitable structure for engaging vertical copper bars". This is the closest public description of the part measured here.

**No public source says AWS uses Open Rack.** The link in [open-rack.md](open-rack.md) comes from measuring and from a maker's label. A connector sold for Open Rack does not make the rack an Open Rack.

## The 52 V system

- **Device label:** "Input: 52V (52V +/- 5%); 65A" on the [Celestica AZ9074-64X-DC-42](../celestica-az9074-64x/hardware.md#power), a switch registered to [Amazon Data Services](https://fccid.io/R-R-amz-AZ907464XDC42).
- **Customs records call the same switch 48 V:** "SWITCH, DATA, 64X800G, 21"", 48V-DC, /MPN:AZ9074-64X-DC-42", April 2025. The CS8274-32X-DC-42 is also "48V DC". [Eximpedia](https://www.eximpedia.app/product-data-switch-import-data/hs-code-85176299/coo-thailand/destination-country-indonesia)
- **Trainium2 racks** have a "rack level 48V DC bus bar power distribution system". [SemiAnalysis, December 2024](https://newsletter.semianalysis.com/p/amazons-ai-self-sufficiency-trainium2-architecture-networking), an analyst
- **AWS itself** announced "a new power shelf" in December 2024, as part of supporting "a 6x increase in rack power density over the next two years". It gave no voltage. [Press release](https://press.aboutamazon.com/2024/12/aws-announces-new-data-center-components-to-support-ai-innovation-and-further-improve-energy-efficiency)

### Rising Power parts

| Record | Source |
|---|---|
| "DELTA; 12V ATSPSU; RISING POWER/MPN:DPS-4200AB", December 2024 | [ImportKey](https://importkey.com/countries/indonesia/hyve-solutions-corporation) |
| "LITE-ON 12V BATTERY BACKUP UNIT BBU, RISING POWER /MPN:BM-2422-1A0U", June 2025 | [Eximpedia](https://www.eximpedia.app/product-battery-backup-unit-import-data/hs-code-85076039) |
| "DELTA; POWERSHELF; RISING POWER 48 22KW/MPN: AC-198 A_S2", June 2025. **Seen only in a search result**, not on the page itself | [Volza](https://www.volza.com/p/hsn-code-85371020/import-data/) |
| "POWER SHELF CONTROLLER PSC BOARD + TRAY; SFP+ RISING POWER 48 CM-12EC-020U_X4", Lite-On, May 2026 | [Eximpedia](https://www.eximpedia.app/product-power-board-import-data/hs-code-85371020) |
| "Lite-on 48v Battery Backup Unit Bbu, Rising Power Bm-2552-1a0u", September 2026 | [Indonesian Importer](https://www.indonesianimporter.com/search?product=backup-battery&tab=shipments&type=import) |
| Delta AC-198 A, "Power Shelf", registered in Korea in October 2026, no ratings shown | [fccid.io](https://fccid.io/R-R-DVP-AC-198A) |

22 kW at 52 V is about 420 A (arithmetic, not a rating).

### Its connector

The clip on the AZ9074 is **very likely the Open Rack v3 server connector**. It has one slot, two large washers and springs on the outside. Three proportions in the listing photo match the [connector specification](https://www.opencompute.org/documents/ocp-open-rack-v3-it-gear-input-connector-rev01-6-220929-pdf/) within 3 %:

| Compared with the screw spacing | Photo | Open Rack v3 |
|---|---|---|
| Panel opening | 0.65 | 26 / 40 = 0.65 |
| Top notch | 0.22 | 9 / 40 = 0.225 |
| Washer | 0.49 | 20 / 40 = 0.50 |

- **Not proved:** these are ratios from one photo. A black block beside the clip is not in the specification and could be a key.
- **The voltage window is AWS's own.** [Open Rack v3](https://www.opencompute.org/documents/open-rack-base-specification-version-3-rev1-1-030524-pdf/) has two options: 51 V nominal with 46 to 52 V accepted, or 54 V nominal with 52 to 56 V accepted. 49.4 to 54.6 V matches neither.

## What comes next

- **AWS has announced nothing on 800 V.** It "has made no commitment toward 800 VDC nor announced its own plans". [Network World, August 2026](https://www.networkworld.com/article/4209380/google-microsoft-and-nvidia-back-800v-dc-standard-for-ai-data-centers.html)
- **Two analysts say it is coming.** One calls AWS "the first major customer to deploy 800 V power racks", 640 kW for two server racks, stepped down to 50 V inside the server rack: [Omer Cheema](https://cheemaomer.substack.com/p/update-on-data-center-power-semiconductors). The other expects a 1.5 MW side rack in small volumes by the end of 2027: [FundaAI](https://fundaai.substack.com/p/deepdelta-electronics-2h26-re-acceleration). No named supplier confirms either.

## Safety

- **12 V will not normally shock you, but this supply can burn you.** A ring or a spanner across the bars can get red hot, because the shelf can feed up to 18 kW into it.
- Test with a current-limited supply first. Check polarity with a meter. Take off rings and watches.
- Never plug or unplug either system under load. The contacts can arc.

## Not found

- Bar thickness, bar position or plating for either system.
- Output voltage and current of the 22 kW shelf.
- The maker of the 52 V clip. The 12 V clip is very likely [Amphenol's](open-rack.md#who-made-it).
