import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ButtonDropdown from "@cloudscape-design/components/button-dropdown";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import Container from "@cloudscape-design/components/container";
import ContentLayout from "@cloudscape-design/components/content-layout";
import CopyToClipboard from "@cloudscape-design/components/copy-to-clipboard";
import Header from "@cloudscape-design/components/header";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import ProgressBar from "@cloudscape-design/components/progress-bar";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import Tabs from "@cloudscape-design/components/tabs";
import TextFilter from "@cloudscape-design/components/text-filter";
import { useState } from "react";
import { AppIcon, Name, ShelfDrawing } from "../parts";
import type { BinColor, OurIcon } from "../ours/icons";
import { services } from "../nav";
import { Shell } from "../Shell";
import styles from "./Shelf.module.css";

const crumbs = [
  { text: "Dedicated Racks", href: "#/shelf" },
  { text: "loc-74ub9a", href: "#/shelf" },
];

interface Instance {
  id: string;
  name: string;
  type: string;
  level: string;
  icon: OurIcon;
  color?: BinColor;
}

const instance = (id: string, name: string, level: string, color?: BinColor): Instance => ({
  id,
  name,
  level,
  color,
  icon: color ? "bin" : "asset",
  type: color ? `tote.${color}` : "loose.metal",
});

const instances: Instance[] = [
  instance("bin-2ch3bt", "Sleeping bags", "4", "orange"),
  instance("itm-39gfe4", "Camping stove", "4"),
  instance("bin-rc45bp", "Cooler", "3", "blue"),
  instance("bin-kat2vz", "Rain ponchos", "3", "yellow"),
  instance("bin-9uvyah", "Camp kitchen", "2", "gray"),
  instance("bin-gu6q26", "Lanterns", "2", "red"),
  instance("bin-vp2c4d", "Picnic blankets", "1", "stone"),
  instance("bin-qcms6g", "Tent", "1", "green"),
];

const levels = [
  { name: "Level 4", tag: "c3pswv" },
  { name: "Level 3", tag: "m59dmg" },
  { name: "Level 2", tag: "87gbmm" },
  { name: "Level 1", tag: "b36rn4" },
];

const Id = ({ text }: { text: string }) => (
  <CopyToClipboard variant="inline" textToCopy={text} copyButtonAriaLabel={`Copy ${text}`} copySuccessText="Copied" copyErrorText="Not copied" />
);

const actions = [
  { id: "new", text: "New item" },
  { id: "count", text: "Count" },
  { id: "move", text: "Move" },
  { id: "photo", text: "Photo of contents" },
  { id: "print", text: "Print label" },
  { id: "inside", text: "Print labels inside" },
  { id: "edit", text: "Edit" },
];

export default function Shelf() {
  const [tab, setTab] = useState("capacity");
  const [find, setFind] = useState("");
  const shown = instances.filter((each) => `${each.id} ${each.name}`.toLowerCase().includes(find.toLowerCase()));

  const capacity = (
    <div className={styles.columns}>
      <Container header={<Header variant="h2" description="Front elevation. 4 of 4 levels online.">Capacity map</Header>} fitHeight>
        <div className={styles.drawing}>
          <ShelfDrawing />
        </div>
      </Container>
      <SpaceBetween size="s">
        <Table
          variant="container"
          contentDensity="compact"
          resizableColumns
          header={<Header variant="h2" counter="(4)">Capacity by level</Header>}
          items={levels}
          columnDefinitions={[
            { id: "level", header: "Level", width: 210, cell: (l) => <Name name={l.name} tag={l.tag} icon="level" href="#/shelf" /> },
            { id: "used", header: "Positions occupied", width: 230, cell: () => <ProgressBar value={100} ariaLabel="Positions occupied" /> },
            { id: "count", header: "Used / total", width: 120, cell: () => "2 / 2" },
            { id: "free", header: "Available", cell: () => <StatusIndicator type="warning">InsufficientCapacity</StatusIndicator> },
          ]}
        />
        <Table
          variant="container"
          contentDensity="compact"
          resizableColumns
          trackBy="id"
          header={<Header variant="h2" counter="(8)">Instances on this rack</Header>}
          filter={<TextFilter filteringText={find} filteringPlaceholder="Find instance by attribute or tag" filteringAriaLabel="Find instance" onChange={({ detail }) => setFind(detail.filteringText)} />}
          pagination={<Pagination currentPageIndex={1} pagesCount={1} />}
          preferences={<CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" />}
          items={shown}
          columnDefinitions={[
            { id: "name", header: "Name", width: 160, cell: (i) => <Name name={i.name} icon={i.icon} color={i.color} /> },
            { id: "id", header: "Instance ID", width: 140, cell: (i) => <Id text={i.id} /> },
            { id: "type", header: "Type", width: 125, cell: (i) => i.type },
            { id: "level", header: "Level", width: 80, cell: (i) => i.level },
            { id: "state", header: "State", width: 105, cell: () => <StatusIndicator type="success">Stored</StatusIndicator> },
            { id: "counted", header: "Counted", cell: () => "Never" },
          ]}
        />
      </SpaceBetween>
    </div>
  );

  return (
    <Shell service={services.etc} active="#/shelf" crumbs={crumbs} contentType="table">
      <ContentLayout
        header={
          <Header
            variant="h1"
            counter="(8)"
            info={<Link variant="info">Info</Link>}
            actions={
              <SpaceBetween direction="horizontal" size="xs" alignItems="center">
                <Box variant="small">Last updated less than a minute ago</Box>
                <Button iconName="refresh" ariaLabel="Refresh" />
                <ButtonDropdown items={actions}>Actions</ButtonDropdown>
                <Button variant="primary">Stow here</Button>
              </SpaceBetween>
            }
          >
            Metal rack 2
          </Header>
        }
      >
        <SpaceBetween size="s">
          <Container header={<Header variant="h2">Details</Header>}>
            <KeyValuePairs
              columns={4}
              minColumnWidth={200}
              items={[
                { type: "group", items: [
                  { label: "Rack ID", value: <Id text="loc-74ub9a" /> },
                  { label: "State", value: <StatusIndicator type="success">Available</StatusIndicator> },
                  { label: "Rack family", value: "shelf.steel (stationary)" },
                ] },
                { type: "group", items: [
                  { label: "Rack ARN", value: <Id text="arn:aws:etc:us-house-1:123456789012:rack/loc-74ub9a" /> },
                  { label: "Availability Zone", value: "us-house-1a (Basement)" },
                  { label: "Allocated", value: "3 months ago by demo" },
                ] },
                { type: "group", items: [
                  { label: "Sockets / physical cores", value: "0 / 0" },
                  { label: "Auto-placement", value: "Off. Requires a person." },
                  { label: "Last seen here", value: "3 months ago" },
                ] },
                { type: "group", items: [
                  { label: "Host recovery", value: "Disabled" },
                  { label: "Scheduled maintenance", value: "Dusting: not scheduled" },
                  { label: "Tenancy", value: "Dedicated to camping" },
                ] },
              ]}
            />
          </Container>
          <Tabs
            activeTabId={tab}
            onChange={({ detail }) => setTab(detail.activeTabId)}
            tabs={[
              { id: "capacity", label: "Capacity", content: capacity },
              { id: "instances", label: "Instances (8)" },
              {
                id: "events",
                label: "Events (1)",
                content: (
                  <Table
                    items={[{}]}
                    columnDefinitions={[
                      { id: "event", header: "Event", cell: () => <Name name="Added to Basement" tag="skf3n4" /> },
                      { id: "time", header: "Time", cell: () => "3 months ago" },
                      { id: "by", header: "User name", cell: () => "demo" },
                    ]}
                  />
                ),
              },
              { id: "tags", label: "Tags (0)" },
            ]}
          />
        </SpaceBetween>
      </ContentLayout>
    </Shell>
  );
}
