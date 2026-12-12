# EQAM-420B readable routing source

The source names 695,262 selected programmable edges across all five distinct bodies. Each row gives the source wire, destination wire and signed flat CRAM addresses. A plus sign means that the bit is set. A minus sign means that the bit is clear. The numeric wire type stays in the listing alongside its Quartus name and physical coordinates.

The inverse uses the Quartus II 13.1 ASM selector rules. A plain condition or `eh` requires a set bit. The `e` flag requires a clear bit. The scanner matched all exposed interconnect hops in the controlled fits. Terminal `LOCAL_INTERCONNECT` to `BLOCK_INPUT_MUX` hops are outside that graph and use the independently decoded LUT-input fields. [Feature layer](CRAM-FEATURES.md)

An all-low global clock is included only when a selected LAB or I/O clock mux consumes its vertical wire through a unique fixed row-buffer connection. This matched the external-clock, divider-clock and I/O-register references. It names 178 clock routes in the captured bodies. The 20 DQS all-low defaults, and fixed or unclassified edges outside the corroboration rule, require more evidence. They remain outside the asserted programmable edge list. [Clock evidence](evidence/quartus-clock-routing.txt)

The split checks bit ownership and every selector's programmed value before clearing its positions in the residual frames. It leaves conflicting claims in the residual. Rebuilding uses the addresses carried in the readable listing and the calibrated logic-element maps supplied in this folder. [Byte comparisons and ownership](evidence/readable-source-roundtrip.txt)

## Rebuild a saved readable source

Run from firmware/eqam-420b in the ai_re devshell. The first command checks the five files directly. The next three keep the rebuilt files.

~~~sh
python cram_routes.py verify "$source" 1.1.13
python cram_routes.py join "$source" "$work/joined-routes"
python cram_features.py join "$work/joined-routes" "$work/joined-features"
python epcs_codec.py encode "$work/joined-features" "$work/rebuilt"
~~~

## Regenerate the readable source

Set `work` to a scratch directory and `ddb` to the patched executable. Set `quartus` to the Quartus II 13.1.0 Build 162 quartus directory. The scan streams the edge tables through a pipe and keeps only the node index, fixed edges and selector results. [Database build](CRAM-FEATURES.md#routing-databases)

~~~sh
python epcs_codec.py decode 1.1.13 "$work/frames"
python cram_features.py split "$work/frames" "$work/features"
python cram_routes.py flat "$work/frames" "$work/flat"
c++ -O2 -std=c++20 probes/scan-route-selectors.cpp -o "$work/scan-selectors"
bash probes/export-route-matches.sh \
  "$ddb" "$work/scan-selectors" "$quartus/common/devinfo" "$work/flat" "$work/matches"
python probes/extract-element-enums.py "$quartus/linux64/libddb_dstr.so" "$work"
python cram_routes.py split "$work/features" "$work/source" "$work/matches/candidates.tsv" \
  --nodes 298 "$work/matches/cuda3/nodes.csv" \
  --nodes 543 "$work/matches/cycloneive5/nodes.csv" \
  --nodes 639 "$work/matches/cycloneive6/nodes.csv" \
  --enum-names "$work/enum-routing-element.txt" --include-clocks
python cram_routes.py verify "$work/source" 1.1.13
~~~

The next layer groups programmable arcs, fitted LAB endpoints and fixed row clock links by driver. [Physical net source](NETLIST.md)

