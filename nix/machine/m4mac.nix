{ pkgs, lib, ... }:
{
# i don't think we need a remote builder on this machine
# saving the file for other machine specific configs tho
  imports = [ ../module/no-apple-ai ];
  noAppleAI.enable = true;
}
