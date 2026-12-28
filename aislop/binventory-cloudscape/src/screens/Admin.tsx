import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ButtonDropdown from "@cloudscape-design/components/button-dropdown";
import CopyToClipboard from "@cloudscape-design/components/copy-to-clipboard";
import Header from "@cloudscape-design/components/header";
import Icon from "@cloudscape-design/components/icon";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import ProgressBar from "@cloudscape-design/components/progress-bar";
import SegmentedControl from "@cloudscape-design/components/segmented-control";
import SpaceBetween from "@cloudscape-design/components/space-between";
import SplitPanel from "@cloudscape-design/components/split-panel";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import TextFilter from "@cloudscape-design/components/text-filter";
import { useState } from "react";
import { services } from "../nav";
import { Shell } from "../Shell";

interface Node {
  name: string;
  id: string;
  kind: "root" | "ou" | "account";
  email?: string;
  status?: "active" | "suspended" | "invited";
  note?: string;
  things?: number;
  joined?: string;
  management?: boolean;
  children?: Node[];
}

const account = (name: string, id: string, email: string, things: number, joined: string, extra: Partial<Node> = {}): Node => ({
  name,
  id,
  email,
  things,
  joined,
  kind: "account",
  status: "active",
  ...extra,
});

const ou = (name: string, id: string, children: Node[]): Node => ({ name, id, kind: "ou", children });

const tree: Node[] = [
  {
    name: "Root",
    id: "r-h1a2",
    kind: "root",
    children: [
      account("demo", "1234-5678-9012", "demo@example.com", 85, "Created Mar 2, 2025", { management: true }),
      ou("Adults", "ou-h1a2-4kq7", [account("demo-weekends", "2210-4471-0938", "weekends@example.com", 0, "Created Mar 2, 2025")]),
      ou("Guests", "ou-h1a2-9tfd", [
        account("overnight-guest", "Pending", "guest@example.com", 0, "Invited Dec 27, 2026", { status: "invited" }),
        account("the-cat", "5093-1180-7764", "cat@example.com", 0, "Invited Jun 9, 2025", { status: "suspended", note: "keyboard" }),
      ]),
      ou("Storage", "ou-h1a2-c3ps", [
        ou("Basement (us-house-1a)", "ou-h1a2-skf3", [
          account("cable-tote", "3318-0042-6617", "cable-tote@example.com", 3, "Created Mar 14, 2025"),
          account("camp-kitchen", "5120-7734-9086", "camp-kitchen@example.com", 4, "Created Mar 14, 2025"),
          account("metal-rack-2", "7429-5510-0274", "metal-rack-2@example.com", 8, "Created Mar 14, 2025"),
        ]),
        ou("Garage (us-house-1b)", "ou-h1a2-g7r4", [
          account("winter-gear", "4471-8820-1563", "winter-gear@example.com", 1, "Created May 4, 2025"),
          account("workbench-drawer", "9035-1177-4402", "workbench@example.com", 2, "Created May 4, 2025"),
        ]),
        ou("Kitchen (us-house-1c)", "ou-h1a2-zm96", [account("pantry-shelf", "6604-2918-3051", "pantry@example.com", 27, "Created Apr 1, 2025")]),
      ]),
      ou("Car (us-house-1-car-1)", "ou-h1a2-ch9f", [account("roadside-tote", "8812-6630-4195", "roadside-tote@example.com", 3, "Created Aug 30, 2025")]),
    ],
  },
];

const flatten = (nodes: Node[]): Node[] => nodes.flatMap((n) => [n, ...flatten(n.children ?? [])]);
const all = flatten(tree);

const policies = [
  { name: "FullHouseAccess", kind: "Service control policy", from: "Root" },
  { name: "DenyFactoryLogins", kind: "Service control policy", from: "Root" },
  { name: "DenyUnnamedClose", kind: "Service control policy", from: "Root" },
  { name: "DenyCountertops", kind: "Service control policy", from: "Guests" },
  { name: "InviteExpiresIn7Days", kind: "Service control policy", from: "Guests" },
];

const invites = [
  { code: "K7Q 2MX 9RD", until: "Jan 3, 2027, 4:12 PM", ou: "Guests" },
  { code: "PW4 N8C 3TH", until: "Jan 1, 2027, 9:40 AM", ou: "Adults" },
];

const nav = { ...services.households, items: [...services.households.items] };

const copy = (text: string) => (
  <CopyToClipboard variant="inline" textToCopy={text} copyButtonAriaLabel="Copy" copySuccessText="Copied" copyErrorText="Not copied" />
);

export default function Admin() {
  const [view, setView] = useState("hierarchy");
  const [expanded, setExpanded] = useState(all.filter((n) => n.kind !== "account"));
  const [selected, setSelected] = useState([all.find((n) => n.name === "the-cat")!]);
  const [filter, setFilter] = useState("");
  const list = view === "list" || filter !== "";
  const items = list
    ? all.filter((n) => n.kind === "account" && (n.name + n.id + n.email).toLowerCase().includes(filter.toLowerCase()))
    : tree;

  const target = selected[0] ?? tree[0]!;

  const panel = (
    <SplitPanel
      header={target.name}
      hidePreferencesButton
      i18nStrings={{ closeButtonAriaLabel: "Close", openButtonAriaLabel: "Open", resizeHandleAriaLabel: "Resize" }}
    >
      <SpaceBetween size="m">
        <KeyValuePairs
          columns={2}
          minColumnWidth={120}
          items={[
            { label: "Joined", value: target.joined ?? "–" },
            { label: "Things", value: target.things ?? "–" },
          ]}
        />
        <Table
          variant="embedded"
          contentDensity="compact"
          items={policies}
          header={<Header variant="h3" counter="(5)">Policies</Header>}
          columnDefinitions={[
            { id: "name", header: "Policy name", cell: (p) => <Link href="#/admin/policies">{p.name}</Link> },
            { id: "from", header: "From", width: 90, cell: (p) => p.from },
          ]}
        />
        <SpaceBetween size="xs">
          <Header variant="h3">Service quotas</Header>
          <ProgressBar value={0} label="Claude this month" description="$0.00 of $10.00 · 0 readings" />
          <ProgressBar value={0} label="Storage" description="0 MB of photos, receipts and manuals" />
          <Box>
            <Box variant="awsui-key-label">Things</Box>85 · Not adjustable. Ask the basement.
          </Box>
          <Box>
            <Box variant="awsui-key-label">Mistyped invite codes, 24 hours</Box>
            <StatusIndicator type="success">0 · Within limits</StatusIndicator>
          </Box>
        </SpaceBetween>
        <Table
          variant="embedded"
          contentDensity="compact"
          items={invites}
          header={<Header variant="h3" counter="(2)" actions={<Button>Create invite</Button>}>Open invite codes</Header>}
          columnDefinitions={[
            { id: "code", header: "Invite code", cell: (i) => copy(i.code) },
            { id: "until", header: "Open until", cell: (i) => i.until.split(", ")[0] },
          ]}
        />
      </SpaceBetween>
    </SplitPanel>
  );

  return (
    <Shell service={nav} active="#/admin" crumbs={["AWS accounts"]} contentType="table" splitPanel={panel} splitPanelPosition="side" splitPanelSize={360}>
      <SpaceBetween size="m">
        <Header
          variant="h1"
          counter={"(" + all.filter((n) => n.kind === "account").length + ")"}
          info={<Link variant="info">Info</Link>}
          description="Last updated less than a minute ago · Household ID h-1a2b3c4d5e"
          actions={
            <SpaceBetween direction="horizontal" size="xs">
              <Button iconName="refresh" ariaLabel="Refresh" />
              <ButtonDropdown
                items={[
                  { id: "rename", text: "Edit household" },
                  { id: "owner", text: "Make owner" },
                  { id: "handover", text: "Hand over ownership" },
                  { id: "remove", text: "Remove from household" },
                  { id: "close", text: "Close household", disabled: true, disabledReason: "Type the household name to confirm" },
                ]}
              >
                Actions
              </ButtonDropdown>
              <Button variant="primary">Add an AWS account</Button>
            </SpaceBetween>
          }
        >
          AWS accounts
        </Header>
        <Table
          variant="container"
          contentDensity="compact"
          resizableColumns
          trackBy="id"
          items={items}
          selectionType="multi"
          selectedItems={selected}
          onSelectionChange={({ detail }) => setSelected(detail.selectedItems)}
          ariaLabels={{ selectionGroupLabel: "Accounts", allItemsSelectionLabel: () => "Select all", itemSelectionLabel: (_, n) => n.name }}
          expandableRows={
            list
              ? undefined
              : {
                  getItemChildren: (n) => n.children ?? [],
                  isItemExpandable: (n) => !!n.children,
                  expandedItems: expanded,
                  onExpandableItemToggle: ({ detail }) =>
                    setExpanded(detail.expanded ? [...expanded, detail.item] : expanded.filter((n) => n.id !== detail.item.id)),
                }
          }
          header={
            <Header
              variant="h2"
              actions={
                <SegmentedControl
                  selectedId={view}
                  onChange={({ detail }) => setView(detail.selectedId)}
                  label="View"
                  options={[
                    { id: "hierarchy", text: "Hierarchy" },
                    { id: "list", text: "List" },
                  ]}
                />
              }
            >
              Organizational structure
            </Header>
          }
          filter={
            <TextFilter
              filteringText={filter}
              filteringPlaceholder="Find AWS accounts by name, email or account ID"
              filteringAriaLabel="Find accounts"
              onChange={({ detail }) => setFilter(detail.filteringText)}
            />
          }
          columnDefinitions={[
            {
              id: "name",
              header: "Account or unit",
              width: 292,
              cell: (n) => (
                <span style={{ whiteSpace: "nowrap" }}>
                  <Icon name={n.kind === "account" ? "user-profile" : "folder"} />
                  {" "}
                  <Link href="#/admin">{n.name}</Link>
                  {n.management && <Box variant="small" display="inline"> management</Box>}
                </span>
              ),
            },
            { id: "id", header: "Account or OU ID", width: 168, cell: (n) => (n.id === "Pending" ? "–" : copy(n.id)) },
            { id: "email", header: "Email", width: 230, cell: (n) => n.email ?? "–" },
            {
              id: "status",
              header: "Status",
              width: 204,
              cell: (n) =>
                n.status === "suspended" ? (
                  <StatusIndicator type="error">Suspended: {n.note}</StatusIndicator>
                ) : n.status === "invited" ? (
                  <StatusIndicator type="pending">Invitation open</StatusIndicator>
                ) : n.status ? (
                  <StatusIndicator type="success">Active</StatusIndicator>
                ) : (
                  "–"
                ),
            },
          ]}
        />
      </SpaceBetween>
    </Shell>
  );
}
