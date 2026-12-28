import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ButtonDropdown from "@cloudscape-design/components/button-dropdown";
import ColumnLayout from "@cloudscape-design/components/column-layout";
import Container from "@cloudscape-design/components/container";
import CopyToClipboard from "@cloudscape-design/components/copy-to-clipboard";
import Header from "@cloudscape-design/components/header";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import Tabs from "@cloudscape-design/components/tabs";
import TextFilter from "@cloudscape-design/components/text-filter";
import { useState } from "react";
import { services } from "../nav";
import { AppIcon } from "../parts";
import { Shell } from "../Shell";

const ARN = "arn:aws:etc:us-house-1:123456789012:thing/itm-zcttw3";

const Copy = ({ text, children }: { text: string; children?: React.ReactNode }) => (
  <span style={{ display: "inline-flex", alignItems: "center", gap: 2, maxWidth: "100%" }}>
    <CopyToClipboard variant="icon" textToCopy={text} copyButtonAriaLabel={`Copy ${text}`} copySuccessText="Copied" copyErrorText="Not copied" />
    {children ?? <span>{text}</span>}
  </span>
);

const summary = [
  { label: "Thing ID", value: <Copy text="itm-zcttw3">itm-zcttw3 (Rack server)</Copy> },
  { label: "Asset tag", value: <Copy text="HOME-0001" /> },
  { label: "Serial number", value: <Copy text="SRV-123456789" /> },
  { label: "Instance state", value: <StatusIndicator type="success">Stored</StatusIndicator> },
  { label: "Status check", value: <StatusIndicator type="warning">2/3 checks passed</StatusIndicator> },
  { label: "Last seen", value: "Oct 29, 2026 by demo (2 months ago)" },
  {
    label: "Thing type",
    value: <Link href="#/types">rs-2u.server (Sample Storage)</Link>,
  },
  { label: "VPH ID", value: <Copy text="loc-z6ef3e"><Link href="#/places">loc-z6ef3e (House)</Link></Copy> },
  { label: "Subnet ID", value: <Copy text="bin-r8c92k"><Link href="#/places">bin-r8c92k (Bottom shelf)</Link></Copy> },
  { label: "Availability Zone", value: "us-house-1a (Basement)" },
  { label: "Rack position", value: "Storage rack, U5" },
  { label: "Placement group", value: "–" },
  { label: "Attached volumes", value: <Link href="#/thing">2 (16 TB, never counted)</Link> },
  { label: "Auto Scaling group", value: "– (one server has been enough)" },
  { label: "Thing ARN", value: <Copy text={ARN}><span style={{ overflowWrap: "anywhere" }}>{ARN}</span></Copy> },
];

const volumes = [
  { id: "itm-g9wrdj", device: "/dev/bay0", serial: "ZX8-000451", at: "Oct 29, 2026, 19:12" },
  { id: "itm-4m2vjq", device: "/dev/bay1", serial: "ZX8-000452", at: "Oct 29, 2026, 19:14" },
];

const events = [
  { at: "Oct 29, 2026, 19:14", name: "AttachVolume", who: "demo", what: "Hard drive 8 TB (itm-4m2vjq) added to Rack server" },
  { at: "Oct 29, 2026, 19:12", name: "AttachVolume", who: "demo", what: "Hard drive 8 TB (itm-g9wrdj) added to Rack server" },
  { at: "Oct 29, 2026, 18:57", name: "ModifyPlacement", who: "demo", what: "Rack server added to Bottom shelf (bin-r8c92k)" },
];

const checks = [
  { check: "System reachability", type: "success" as const, result: "Passed", detail: "The shelf under the instance is reachable." },
  { check: "Attached volume", type: "success" as const, result: "Passed", detail: "Both drives are still inside the server." },
  { check: "Count", type: "warning" as const, result: "Insufficient data", detail: "This subnet has never been counted." },
];

const tags = [
  ["Name", "Rack server"],
  ["Description", "2U server for backups"],
  ["Bought", "Mar 14, 2025"],
  ["Price", "$419.00"],
  ["Seller", "Example Surplus"],
  ["aws:house:createdBy", "demo"],
];

const cols = <T,>(list: [string, string, (row: T) => React.ReactNode, number?][]) =>
  list.map(([id, header, cell, width]) => ({ id, header, cell, width, minWidth: width }));
const resize = { resizerRoleDescription: "Resize column" };

function Storage() {
  const [filter, setFilter] = useState("");
  return (
    <SpaceBetween size="s">
      <Container header={<Header variant="h2">Root device details</Header>}>
        <KeyValuePairs
          columns={4}
          items={[
            { label: "Root device name", value: <Copy text="/dev/chassis" /> },
            { label: "Root device type", value: "Sheet metal" },
            { label: "Drive bays optimization", value: "Enabled (2 bays in use)" },
            { label: "Other things can go inside", value: <StatusIndicator type="success">Yes</StatusIndicator> },
          ]}
        />
      </Container>
      <Table
        variant="container"
        contentDensity="compact"
        resizableColumns
        ariaLabels={resize}
        items={volumes.filter((v) => `${v.id} ${v.serial} ${v.device}`.includes(filter))}
        header={
          <Header counter="(2)" actions={<SpaceBetween direction="horizontal" size="xs"><Button>Detach volume</Button><Button>Put something in it</Button></SpaceBetween>}>
            Block devices
          </Header>
        }
        filter={<TextFilter filteringText={filter} filteringPlaceholder="Filter block devices" filteringAriaLabel="Filter block devices" onChange={({ detail }) => setFilter(detail.filteringText)} />}
        columnDefinitions={cols<(typeof volumes)[number]>([
          ["id", "Volume ID", (v) => <Copy text={v.id}><Link href="#/thing">{v.id}</Link></Copy>, 150],
          ["device", "Device name", (v) => v.device, 135],
          ["name", "Name", () => <><AppIcon name="asset" /> Hard drive 8 TB</>, 160],
          ["size", "Volume size", () => "8 TB", 130],
          ["serial", "Serial number", (v) => v.serial, 145],
          ["status", "Attachment status", () => <StatusIndicator type="success">Attached</StatusIndicator>, 175],
          ["at", "Attachment time", (v) => v.at, 170],
          ["del", "Delete on termination", () => "No", 185],
        ])}
      />
      <Table
        variant="container"
        contentDensity="compact"
        resizableColumns
        ariaLabels={resize}
        items={events}
        header={<Header counter="(3)" actions={<Button iconName="external" iconAlign="right">View in CloudTrail (History)</Button>}>Event history</Header>}
        columnDefinitions={cols<(typeof events)[number]>([
          ["at", "Event time", (e) => e.at, 200],
          ["name", "Event name", (e) => <Link href="#/history">{e.name}</Link>, 200],
          ["who", "User name", (e) => e.who, 140],
          ["what", "Description", (e) => e.what, 560],
        ])}
      />
    </SpaceBetween>
  );
}

export default function ThingPage() {
  const [tab, setTab] = useState("storage");
  return (
    <Shell
      service={services.etc}
      active="#/thing"
      crumbs={["Things", "itm-zcttw3"]}
      help={{ header: "Instance summary", body: <p>A thing is a virtual server in the Elastic Thing Cloud that is also a real server on a shelf.</p> }}
    >
      <SpaceBetween size="s">
        <Header
          variant="h1"
          info={<Link variant="info">Info</Link>}
          description="Updated less than a minute ago"
          actions={
            <SpaceBetween direction="horizontal" size="xs">
              <Button iconName="refresh" ariaLabel="Refresh" />
              <ButtonDropdown items={["Mark in use", "Lend to a friend", "Mark to sell", "Sold", "Gave it away", "Threw it out"].map((text) => ({ id: text, text }))}>Instance state</ButtonDropdown>
              <ButtonDropdown
                items={["Edit", "Put something in it", "Count", "Print label", "Add to pick list", "Add a photo", "Add a receipt", "Link to an order"].map((text) => ({ id: text, text }))}
              >
                Actions
              </ButtonDropdown>
              <Button variant="primary">Move</Button>
            </SpaceBetween>
          }
        >
          Instance summary for itm-zcttw3 (Rack server)
        </Header>
        <Container>
          <ColumnLayout columns={3} variant="text-grid">
            {[0, 1, 2].map((column) => (
              <KeyValuePairs key={column} items={summary.filter((_, i) => i % 3 === column)} />
            ))}
          </ColumnLayout>
        </Container>
        <Tabs
          activeTabId={tab}
          onChange={({ detail }) => setTab(detail.activeTabId)}
          tabs={[
            {
              id: "details",
              label: "Details",
              content: (
                <Container header={<Header>Instance details</Header>}>
                  <KeyValuePairs
                    columns={3}
                    items={[
                      { label: "Bought", value: "Mar 14, 2025" },
                      { label: "Price", value: "$419.00" },
                      { label: "Seller", value: "Example Surplus" },
                      { label: "Vendor", value: "Sample Storage" },
                      { label: "Model", value: "RS-2U" },
                      { label: "Description", value: "2U server for backups" },
                    ]}
                  />
                </Container>
              ),
            },
            {
              id: "status",
              label: "Status and alarms (1)",
              content: (
                <Table
                  variant="container"
                  contentDensity="compact"
                  items={checks}
                  header={<Header counter="(3)">Status checks</Header>}
                  columnDefinitions={[
                    { id: "check", header: "Check", cell: (c) => c.check },
                    { id: "result", header: "Result", cell: (c) => <StatusIndicator type={c.type}>{c.result}</StatusIndicator> },
                    { id: "detail", header: "Detail", cell: (c) => c.detail },
                  ]}
                />
              ),
            },
            { id: "monitoring", label: "Monitoring", content: <Container><Box>Fan noise, CPU utilization and temperature: no data. The instance is not plugged in.</Box></Container> },
            { id: "security", label: "Security", content: <Container><KeyValuePairs items={[{ label: "Factory login", value: "None recorded" }]} /></Container> },
            { id: "networking", label: "Networking", content: <Container><KeyValuePairs columns={3} items={[{ label: "VPH ID", value: "loc-z6ef3e (House)" }, { label: "Subnet ID", value: "bin-r8c92k (Bottom shelf)" }, { label: "Network cards on the same shelf", value: "3 (not installed)" }]} /></Container> },
            { id: "storage", label: "Storage (2)", content: <Storage /> },
            {
              id: "tags",
              label: "Tags (6)",
              content: (
                <Table
                  variant="container"
                  contentDensity="compact"
                  items={tags}
                  header={<Header counter="(6)" actions={<Button>Manage tags</Button>}>Tags</Header>}
                  columnDefinitions={[
                    { id: "key", header: "Key", cell: (t) => t[0] },
                    { id: "value", header: "Value", cell: (t) => t[1] },
                  ]}
                />
              ),
            },
          ]}
        />
      </SpaceBetween>
    </Shell>
  );
}
