module top (
  input clk,
  input we,
  input [7:0] addr,
  input [7:0] data,
  input [7:0] factor,
  output reg [7:0] q,
  output reg [15:0] product
);
  (* ramstyle = "M9K" *) reg [7:0] words [0:255];
  always @(posedge clk) begin
    if (we) words[addr] <= data;
    q <= words[addr];
    product <= data * factor;
  end
endmodule
