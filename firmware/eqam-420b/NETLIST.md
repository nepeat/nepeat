# EQAM-420B physical net source

Each `*.nets` file groups selected interconnect and LUT DATA sinks by driver. `LCCOMB_….COMBOUT` names the LUT output. `FF_….Q` names the registered output. A wire in the `net` heading marks the earliest recovered interconnect wire on that path. The cell and route features keep their original site and CRAM addresses.

For example, on the EP3C25 body, `LCCOMB_X10_Y11_N24.COMBOUT` reaches `LCCOMB_X10_Y11_N2.DATAB` through LE buffer 24, two H4 segments and local interconnect line 26.

~~~text
net LCCOMB_X10_Y11_N24.COMBOUT
  arc LE_BUFFER:45:X10Y11S0I24 -> H4:264:X10Y11S0I15	+3867358 -3869744 +3869745
  arc H4:264:X10Y11S0I15 -> H4:264:X7Y11S0I29	+3891188 +3893573 -3893574
  arc H4:264:X7Y11S0I29 -> LAB_LINE:276:X10Y11S0I26	-3862586 +3862588 -3864972
  sink LOCAL_INTERCONNECT:X10Y11S0I26 -> LCCOMB_X10_Y11_N2.DATAB
~~~

Quartus calls wire type 276 `LAB_LINE` in the database and `LOCAL_INTERCONNECT` in the fitted RCF. A DATA mux can also consume a same-LAB `LOCAL_LINE`. The three output-source controls determine which buffer or local line carries the LUT's output and which carries the FF's Q. Six independent fits across EP3C25, EP4CE75 and EP4CE115 matched the driver and physical pin of all 328 LUT DATA connections and the source of all 83 LE buffer outputs. [LAB net audit](probes/audit-lab-nets.py) · [Fit transcript](evidence/quartus-lab-nets.txt)

For a qualified global clock, a `fixed` row links the selected vertical wire to a row buffer that feeds a selected LAB or I/O clock mux. The link has no configuration bits. Three fits reproduced all four such links and a combinational fit produced zero. [Clock transcript](evidence/quartus-clock-routing.txt)

The five vendor bodies yield 294,763 net groups, with 695,262 programmable edges, 2,303 fixed row clock links and 703,781 LAB DATA sinks. Groups headed by a wire can gain new driver or sink attachments as more of the die is decoded. [Net source comparison](evidence/net-source-roundtrip.txt)

## Rebuild

Generate the routed physical source using the [routing recipe](ROUTING.md#regenerate-the-readable-source). From the ai_re devshell in `firmware/eqam-420b`, with `work` set to a scratch directory, run the following.

~~~sh
python cram_nets.py split "$work/source" "$work/nets"
python cram_nets.py verify "$work/nets" 1.1.13
~~~

To keep the rebuilt files, run the following.

~~~sh
python cram_nets.py join "$work/nets" "$work/rejoined-routes"
python cram_routes.py join "$work/rejoined-routes" "$work/rejoined-features"
python cram_features.py join "$work/rejoined-features" "$work/rejoined-frames"
python epcs_codec.py encode "$work/rejoined-frames" "$work/rebuilt"
~~~

The join reconstructs the input selector map from the `sink` lines and checks the route grouping before replaying the signed CRAM addresses. The residual frames and PROM layout round-trip alongside these nets. [Net source comparison](evidence/net-source-roundtrip.txt)

Derived tables add verified register control terminals, I/O on all three dies and selected EP3C25 hard-block inputs. The carry probes establish dedicated-wire geometry and behavior on all three dies. Register data, hard-block modes, additional fixed links and carry occupancy still need recovery in the vendor bodies. [Register control tables](REGISTERS.md) · [Hard-block inputs](ENDPOINTS.md) · [Carry proof](CARRY.md)
