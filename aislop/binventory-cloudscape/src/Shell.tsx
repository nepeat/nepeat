import { ConsoleShell, type ConsoleShellProps, type Favorite } from "./console/ConsoleShell";

const favorites: Favorite[] = [
  { name: "Elastic Thing Cloud", glyph: "chip", color: "orange", href: "#/thing" },
  { name: "S3", glyph: "bucket", color: "green", href: "#/bin" },
  { name: "VPH", glyph: "network", color: "purple", href: "#/places" },
  { name: "Resource Explorer", glyph: "search", color: "pink", href: "#/find" },
  { name: "Household Migration Service", glyph: "move", color: "teal", href: "#/move" },
  { name: "Rekollection", glyph: "camera", color: "teal", href: "#/scan" },
  { name: "AWS Count", glyph: "check", color: "pink", href: "#/count" },
  { name: "CodePick", glyph: "pipeline", color: "blue", href: "#/picks" },
  { name: "Parcel Family", glyph: "truck", color: "green", href: "#/orders" },
  { name: "Label Batch", glyph: "printer", color: "orange", href: "#/labels" },
  { name: "AWS Households", glyph: "people", color: "red", href: "#/admin" },
];

/** The console around every page. Each page brings its own service with its side navigation. */
export const Shell = (props: ConsoleShellProps) => (
  <ConsoleShell favorites={favorites} region="House" account="demo @ 1234-5678-9012" {...props} />
);
