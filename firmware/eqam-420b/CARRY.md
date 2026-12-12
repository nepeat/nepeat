# EQAM-420B LUT and carry references

The Quartus II 13.1 Cyclone III and IV E simulation models index the physical LUT mask with DATAA as the least significant index bit. The sum LUT uses CIN in place of DATAC when the active-low carry selector is enabled. The carry output uses the same mask at DATAD zero.

~~~verilog
wire sum_c = carry_input_bypass ? datac : cin;
assign combout = mask[{datad, sum_c, datab, dataa}];
assign cout = mask[{1'b0, cin, datab, dataa}];
~~~

For the tested Quartus placements, a carry-enabled receiver at X, Y, N takes COUT from the cell at X, Y, N−2. An N0 receiver takes COUT from X, Y+1, N30 in the same column. The carry path uses dedicated wiring. At a probe's grounded chain head, the fitted VO labels the LUT CIN mode and CRAM sets carry bypass. Unoccupied sites can also have carry bypass clear. Interpret the selector in conjunction with the programmed LUT and its connections. [Fitted references](evidence/quartus-carry-reference.txt)

## Reproduce the proof

Run from the EQAM directory in the ai_re devshell with Quartus II 13.1 on PATH. Use the existing offline Quartus environment if available. The script builds one 38-bit unsigned adder per target.

~~~sh
bash probes/build-carry-references.sh "$work/carry"
python probes/audit-carry-references.py "$work/carry"
~~~

Every extracted SOF mask agrees with the corresponding fitted VO mask across 117 cells. The predecessor rule matches 108 same-LAB and six cross-LAB carry connections. The script generates Verilog from the SOF masks and bypass bits plus those predecessor coordinates. It takes data inputs and pad attachments from the fitted VO. Yosys SAT proves all 39 output bits equal unsigned addition for all pairs of 38-bit inputs on each die. The proof validates the carry slice and LUT behavior against controlled references. It leaves vendor data routing, occupancy, reset, clocks and full-design equivalence open. [Proof transcript](evidence/quartus-carry-reference.txt)

## Candidate wires in the vendor source

A cell is a carry candidate when bypass is clear and at least one pair of mask entries differs only in index bit C. The test covers both halves of the mask. Active outputs and reachable minterms require separate evidence. A carry wire can be physically present when C never changes the receiver's result.

~~~sh
python probes/audit-vendor-carry.py "$work/source/features.json" --links "$work/carry-candidates"
~~~

The five firmware bodies yield 50,543 candidates, including 1,080 across LAB boundaries. Every predicted predecessor exists and has a nonzero mask or a named input selector. Of these predecessors, 4,359 have bypass set. All 4,359 use a C-independent carry table, so any ambiguity about their incoming CIN has no effect on the candidate successor's carry value. [Candidate audit](evidence/vendor-carry-candidates.txt)

