# Feeding the bench bus bar from the HP server supply

How to get 60 A out of six small cables and into two 2 AWG ones, and what the supply's 12.7 V means. **Nothing here has been bought, built or measured.** Prices and totals are in the [README](README.md#parts-and-prices).

## The joint

**Each small cable gets its own screw on a red and black pair of bus bars. The 2 AWG cable bolts to a stud on the same bar.**

```mermaid
flowchart LR
  P[HP supply and breakout board] -->|"6 cables, 3 x 16 AWG for +"| R["Red bar: 6 screws, 1 stud used"]
  P -->|"same 6 cables, 3 x 16 AWG for -"| K["Black bar: 6 screws, 1 stud used"]
  R -->|2 AWG| F[80 A fuse] -->|2 AWG| B[Bench bus bar]
  K -->|2 AWG| B
```

| At 60 A | Each | Limit |
|---|---|---|
| Cable | 10 A | |
| Pin of a 6-pin plug | 3.3 A | 7 or 8 A with 16 AWG, [Molex Mini-Fit Jr](https://www.corsa-technic.com/item_docs/PS-5556-001_H2.pdf). The plugs on these cables may be copies |
| Screw on the bar | 10 A | The seller gives 20 A for under a minute, and no continuous figure |
| Whole bar | 60 A | 250 A, seller's figure |

If one cable fails, the other five carry 12 A each. **With fewer than five good cables, stop.** These figures assume all three + and all three - wires are present in each cable. Some 6-pin cables leave one out, so count them.

**Parts for the joint**

- **Bars:** MOFEEZ pair, four 5/16 inch studs and six #8 screws each, with covers. A [sister listing](https://www.amazon.com/MOFEEZ-Distribution-Battery-Terminal-Terminals/dp/B0DGLC9XFT) says nickel-plated brass.
- **Better documented, but about 130 dollars with covers:** two Blue Sea [2128](https://consumermarinesupply.com/product/blue-sea-maxibus-250a-busbar-two-5-16in-18-studs-and-six-10-24-screws/) at 38.00 and two [2719 covers](https://12voltpower.com/product/blue-sea-2719-maxibus-cover) at 26.99. They need #10 rings instead of #8.
- **Rings:** 12-10 AWG, #8. Three 16 AWG wires are 3.9 mm² together, inside the 2.6 to 6.6 mm² that [TE gives](https://te.com/en/product-2-35112-2.html) for this size.
- **Why not all 18 wires in one big lug?** Together they are 23.6 mm², too little for a 2 AWG lug made for 33.6. One bad crimp would also carry everything.

### Build it

Do this with the supply unplugged from the wall, except where it says otherwise.

1. **Do not trust wire colours.** The listing says all six cables are white.
2. Find + and - on the breakout board. Plug in the supply, switch it on with no cables fitted, and measure an empty port. Note which row of pins is +. Switch off, unplug, and wait until it reads zero.
3. Cut one plug off each cable. Trace each wire with the meter's beeper to its pin in the remaining plug, and mark it + or -.
4. Crimp the three + wires of a cable into one ring, and the three - wires into another. That is 12 rings. Pull every wire hard.
5. Screw the two bars to a board at least 50 mm apart, close to the supply. Fit one ring under each screw, + on red and - on black.
6. Bolt the 2 AWG lugs to an end stud: ring lug straight on the bar, then washer, lock washer and nut.
7. Put the fuse between the red bar and the bench bus bar, as close to the red bar as the cable allows.
8. Check for no continuity between red and black. Fit the covers. Tie the six cables down so that nothing pulls on the plugs.

### What the fuse does not protect

- **The six small cables sit before the fuse.** If one is crushed, only the supply's own shutdown stops the current. Keep them short, sleeved and away from edges. Whether the board has fuses of its own is unknown.
- **On a 120 V outlet the supply is rated for 75 A**, and 100 A only on 200 to 240 V ([label](https://chargerlab.com/teardown-of-the-hp-1200w-server-power-supply-dps-1200fb-a)). So it may shut down, or run overloaded, without ever blowing the 80 A fuse.
- **So the fuse does not enforce the 60 A limit.** Watch the current with a DC clamp meter on a 2 AWG cable.
- **The supply's minus is tied to its metal case and so to mains earth** ([notes on the same model](https://ke0ff.github.io/hpsc/DPS-1200FBA_mods.pdf)). If the device's case is earthed too, a reversed connection can short through earth, not just through the device.

A safer board exists: [Alkly Designs](https://alklydesigns.com/products/hp-server-psu-breakout-board-v2-1), 28.00, has a fuse of up to 20 A on each output and reports the current. It needs a supply bought alone, and 12 AWG wire instead of the six cables.

## What 12.7 V means

**Probably harmless for a device from this kind of rack, but not proven.** 12.7 is the seller's reading from the board's small display, without load. The real value could be different.

| Compared with | Voltage | 12.7 V is |
|---|---|---|
| AWS WMW power shelf, [on its certificate](../aws-rack-power.md#the-12-v-system) | 12.5 | 0.2 above |
| Open Rack v2 bars, 12.2 ± 0.4 | 11.8 to 12.6 | 0.1 above the top |
| 12 V ± 5 %, a common tolerance | 11.4 to 12.6 | 0.1 above the top |
| **This device's own limit** | **unknown** | **unknown** |

- **Without load the device gets all of it.** At 60 A, about 0.15 V is lost in the joint and fuse and 0.10 V in the rest, so about 12.45 V arrives if the supply holds 12.7. From [heat.py](heat.py), not measured.
- **If the supply fails high, its own protection trips at about 13.2 to 13.4 V**, according to the same notes. Nothing in this design limits the voltage below that.
- **Do not open the supply to turn it down.** It has a trimmer inside, but also a capacitor at dangerous voltage.

**What to do:**

1. Read the device's label. If it gives a voltage range, that decides.
2. Measure the supply at the socket of the bench bus bar, with the device unplugged.

| Meter reads | Do |
|---|---|
| Up to 12.6 V | Go on with the normal [bring-up](README.md#bring-up) |
| 12.6 to 12.8 V | Use it only if the label allows it. Without a range on the label, this is the owner's decision |
| Above 12.8 V | Do not connect. Use another supply, or the adjustable one set to 12.2 to 12.5 V |

## Still to check by hand

| Needs | What |
|---|---|
| A meter | The supply's real voltage, idle and under load. Which pins are + and -. The device's polarity |
| The supply kit | Whether the cables have all six wires and really are 16 AWG. Whether the plugs fit the board tightly. Whether the board has fuses |
| The bars | What metal they are. Ring and lug fit under the covers. At 60 A, measure along one bar from the farthest screw to the stud: more than 10 mV means a poor bar or joint |
| A load test | Temperature of plugs, rings and studs after 15 minutes at 20, 40 and 60 A. Stop if anything passes 60 °C |
| The device's label | Voltage range and maximum current |
