import type { Service } from "./console/ConsoleShell";
import type { SideNavigationProps } from "@cloudscape-design/components/side-navigation";

type Item = SideNavigationProps.Item;

const link = (text: string, href = "#/bins"): Item => ({ type: "link", text, href });
const section = (text: string, items: Item[]): Item => ({ type: "section", text, items });
const divider: Item = { type: "divider" };

export const services = {
  bins: {
    name: "Binventory",
    glyph: "bin",
    color: "orange",
    home: "#/bins",
    items: [
      link("Dashboard", "#/home"),
      link("Binventory Global View", "#/global-view"),
      link("Events", "#/health"),
      section("Bins", [
        link("Bins", "#/bins"),
        link("Bin Types", "#/bin-types"),
        link("Launch Templates", "#/launch"),
        link("Spot Requests", "#/spot"),
        link("Savings Plans", "#/savings-plans"),
        link("Reserved Bins", "#/reserved"),
        link("Dedicated Shelves", "#/dedicated"),
      ]),
      section("Images", [link("AMIs (Material Images)", "#/amis"), link("Material Catalog", "#/ami-catalog")]),
      section("Elastic Lid Store", [
        link("Lids", "#/lids"),
        link("Lid Snapshots", "#/snapshots"),
        link("Lifecycle Manager", "#/lifecycle"),
      ]),
      section("Shelving & Security", [
        link("Security Groups", "#/security-groups"),
        link("Elastic Shelf Addresses", "#/elastic-addresses"),
        link("Placement Groups", "#/placement-groups"),
        link("Key Pairs", "#/key-pairs"),
      ]),
      section("Archive", [link("Glacier Deep Archive", "#/glacier")]),
      divider,
      { type: "link", text: "Documentation", href: "#/docs", external: true },
    ],
  },
  iam: {
    name: "Identity and Access Management (IAM)",
    glyph: "shield",
    color: "red",
    home: "#/iam-policy",
    items: [
      link("Dashboard", "#/iam"),
      section("Access management", [
        link("User groups", "#/iam-groups"),
        link("Users", "#/iam-users"),
        link("Roles", "#/iam-roles"),
        link("Policies", "#/iam-policy"),
        link("Identity providers", "#/iam-idp"),
        link("Household settings", "#/iam-account"),
        link("Root access management", "#/iam-root"),
      ]),
      section("Access reports", [
        link("Access Analyzer", "#/iam-analyzer"),
        link("Unused access", "#/iam-unused"),
        link("Credential report", "#/iam-credentials"),
        link("Household activity", "#/iam-activity"),
        link("Service control policies (SCPs)", "#/iam-scp"),
      ]),
    ],
  },
  billing: {
    name: "Billing and Cost Management",
    glyph: "money",
    color: "green",
    home: "#/billing",
    items: [
      link("Home", "#/billing"),
      link("Getting started", "#/billing-start"),
      section("Billing and Payments", [
        link("Bills", "#/bills"),
        link("Payments", "#/payments"),
        link("Credits", "#/credits"),
        link("Purchase Orders", "#/purchase-orders"),
      ]),
      section("Cost Analysis", [
        link("Cost Explorer", "#/cost-explorer"),
        link("Cost Anomaly Detection", "#/anomaly"),
        link("Free Tier", "#/free-tier"),
        link("Data Exports", "#/exports"),
      ]),
      section("Budgets and Planning", [link("Budgets", "#/budgets"), link("Pricing Calculator", "#/calculator")]),
      section("Savings and Commitments", [
        link("Cost Optimization Hub", "#/optimization"),
        link("Savings Plans", "#/savings-plans"),
        link("Reservations", "#/reservations"),
      ]),
    ],
  },
  cloudwatch: {
    name: "CloudWatch",
    glyph: "chart",
    color: "pink",
    home: "#/cloudwatch",
    items: [
      link("Favorites and recents", "#/cw-recents"),
      link("Dashboards", "#/cw-dashboards"),
      section("Alarms", [
        link("In alarm", "#/cw-in-alarm"),
        link("All alarms", "#/cloudwatch"),
        link("Billing", "#/cw-billing"),
      ]),
      section("Logs", [
        link("Log groups", "#/cw-logs"),
        link("Live Tail", "#/cw-tail"),
        link("Logs Insights", "#/cw-insights"),
      ]),
      section("Metrics", [link("All metrics", "#/cw-metrics"), link("Explorer", "#/cw-explorer"), link("Streams", "#/cw-streams")]),
      section("Bin Insights", [link("Lid Signals", "#/cw-lids"), link("Humidity Lens", "#/cw-humidity"), link("Synthetics Canaries", "#/cw-canaries")]),
    ],
  },
  cloudformation: {
    name: "CloudFormation",
    glyph: "stack",
    color: "pink",
    home: "#/cloudformation",
    items: [
      link("Stacks", "#/cloudformation"),
      link("StackSets", "#/cfn-stacksets"),
      link("Exports", "#/cfn-exports"),
      divider,
      link("Infrastructure Composer", "#/cfn-composer"),
      link("IaC generator", "#/cfn-iac"),
      link("Hooks overview", "#/cfn-hooks"),
      section("Registry", [
        link("Public extensions", "#/cfn-public"),
        link("Activated extensions", "#/cfn-activated"),
        link("Publisher", "#/cfn-publisher"),
      ]),
      link("Spotlight", "#/cfn-spotlight"),
    ],
  },
  glacier: {
    name: "Binventory Glacier",
    glyph: "snow",
    color: "green",
    home: "#/glacier",
    items: [
      link("Vaults", "#/glacier-vaults"),
      link("Deep Archive", "#/glacier"),
      link("Retrieval jobs", "#/glacier-jobs"),
      link("Vault Lock policies", "#/glacier-lock"),
      divider,
      section("Data retrieval", [
        link("Provisioned capacity", "#/glacier-capacity"),
        link("Data retrieval settings", "#/glacier-settings"),
        link("Batch Operations", "#/glacier-batch"),
      ]),
      link("Storage Lens", "#/glacier-lens"),
      link("Block Public Access settings", "#/glacier-bpa"),
    ],
  },
  quotas: {
    name: "Service Quotas",
    glyph: "shield",
    color: "pink",
    home: "#/quotas",
    items: [
      link("Dashboard", "#/quotas-dashboard"),
      link("AWS services", "#/quotas"),
      link("Quota request history", "#/quotas-history"),
      divider,
      section("Household", [link("Quota request template", "#/quotas-template"), link("Automatic management", "#/quotas-auto")]),
      divider,
      link("Support Center", "#/support"),
    ],
  },
  health: {
    name: "AWS Health Dashboard",
    glyph: "health",
    color: "pink",
    home: "#/health",
    items: [
      section("Service health", [link("Open and recent issues", "#/health"), link("Service history", "#/health-history")]),
      section("Your account health", [
        link("Open and recent issues ", "#/health-account"),
        link("Scheduled changes", "#/health-scheduled"),
        link("Other notifications", "#/health-other"),
        link("Event log", "#/health-log"),
      ]),
      section("Your household health", [
        link("Configurations", "#/health-config"),
        link("Household event log", "#/health-org"),
      ]),
    ],
  },
  sls: {
    name: "Simple Label Service",
    glyph: "message",
    color: "pink",
    home: "#/dead-letters",
    items: [
      link("Dashboard", "#/sls"),
      link("Topics", "#/sls-topics"),
      link("Queues", "#/dead-letters"),
      link("Printers", "#/sls-printers"),
      link("Subscriptions", "#/sls-subscriptions"),
      section("Label delivery", [
        link("Adhesive policies", "#/sls-adhesive"),
        link("Delivery status logging", "#/sls-delivery"),
        link("Origination tape widths", "#/sls-origination"),
        link("Opt-out list", "#/sls-optout"),
      ]),
    ],
  },
  q: {
    name: "Amazon Q for Bins",
    glyph: "spark",
    color: "purple",
    home: "#/amazon-q",
    items: [
      link("Chat", "#/amazon-q"),
      link("Conversation history", "#/q-history"),
      link("Prompt library", "#/q-prompts"),
      section("Administration", [
        link("Data sources", "#/q-sources"),
        link("Guardrails", "#/q-guardrails"),
        link("Subscriptions", "#/q-subscriptions"),
        link("Usage", "#/q-usage"),
      ]),
    ],
  },
} satisfies Record<string, Service>;

export type ServiceKey = keyof typeof services;
