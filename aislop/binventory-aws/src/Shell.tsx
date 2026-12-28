import { ConsoleShell, type ConsoleShellProps, type Favorite } from "./console/ConsoleShell";
import { ACCOUNT, REGION, USER } from "./data";
import { type ServiceKey, services } from "./nav";

const favorites: Favorite[] = [
  { name: "Binventory", glyph: "bin", color: "orange", href: "#/bins" },
  { name: "Glacier Deep Archive", glyph: "snow", color: "green", href: "#/glacier" },
  { name: "IAM", glyph: "shield", color: "red", href: "#/iam-policy" },
  { name: "CloudWatch", glyph: "chart", color: "pink", href: "#/cloudwatch" },
  { name: "CloudFormation", glyph: "stack", color: "pink", href: "#/cloudformation" },
  { name: "Simple Label Service", glyph: "message", color: "pink", href: "#/dead-letters" },
  { name: "Billing and Cost Management", glyph: "money", color: "green", href: "#/billing" },
  { name: "Service Quotas", glyph: "shield", color: "pink", href: "#/quotas" },
  { name: "AWS Health Dashboard", glyph: "health", color: "pink", href: "#/health" },
  { name: "Amazon Q", glyph: "spark", color: "purple", href: "#/amazon-q" },
];

export type ShellProps = Omit<ConsoleShellProps, "service"> & { service: ServiceKey };

export const Shell = ({ service, ...props }: ShellProps) => (
  <ConsoleShell favorites={favorites} region={REGION.name} account={`${USER} @ ${ACCOUNT}`} service={services[service]} {...props} />
);
