import Badge from "@cloudscape-design/components/badge";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import Container from "@cloudscape-design/components/container";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import TextFilter from "@cloudscape-design/components/text-filter";
import TreeView from "@cloudscape-design/components/tree-view";
import { type ReactNode, useState } from "react";
import type { BinColor, OurIcon } from "../ours/icons";
import { AppIcon, Name } from "../parts";
import { Shell } from "../Shell";

const crumbs = [
  { text: "House", href: "#/places" },
  { text: "Basement", href: "#/places" },
  { text: "Storage rack", href: "#/places" },
  { text: "U20 Middle shelf", href: "#/places" },
  { text: "Cable tote", href: "#/bin" },
];

interface Place {
  name: string;
  icon: OurIcon;
  color?: BinColor;
  elevation?: string;
  count?: number;
  note?: string;
  children?: Place[];
}

const places: Place[] = [
  { name: "Car", icon: "location", count: 2, children: [{ name: "Roadside tote", icon: "bin", color: "red", count: 2 }] },
  {
    name: "House",
    icon: "location",
    count: 3,
    children: [
      {
        name: "Basement",
        icon: "location",
        count: 3,
        children: [
          { name: "Metal rack 1", icon: "shelf", count: 4, children: [] },
          { name: "Metal rack 2", icon: "shelf", count: 8, children: [] },
          {
            name: "Storage rack",
            icon: "bin",
            count: 3,
            children: [
              { name: "Top shelf", icon: "bin", elevation: "U30" },
              {
                name: "Middle shelf",
                icon: "bin",
                elevation: "U20",
                count: 2,
                children: [
                  { name: "Cable tote", icon: "bin", color: "blue", count: 3, children: [{ name: "Adapter pouch", icon: "bin", count: 1 }] },
                  { name: "Hardware tote", icon: "bin", color: "gray", count: 2 },
                ],
              },
              { name: "Bottom shelf", icon: "bin", elevation: "U5", count: 4, children: [] },
            ],
          },
        ],
      },
    ],
  },
  {
    name: "Garage",
    icon: "location",
    count: 4,
    children: [
      { name: "Winter gear", icon: "bin", color: "green", count: 1 },
      { name: "Wire shelf", icon: "shelf", children: [] },
      { name: "Workbench drawer", icon: "bin", count: 2 },
    ],
  },
  { name: "Kitchen", icon: "location", count: 1, children: [{ name: "Pantry shelf", icon: "bin", count: 2, note: "1 past", children: [] }] },
];

const things = [
  { name: "Adapter pouch", tag: "mx5yuk", icon: "bin" as const, qty: <Link href="#/thing">1 inside</Link>, status: null },
  { name: "Ethernet cable, 10 m", tag: "mzs67n", icon: "asset" as const, qty: "1", status: <StatusIndicator type="warning">Unverified</StatusIndicator> },
  { name: "HDMI cable, 2 m", tag: "nc8q9w", icon: "asset" as const, qty: "1", status: <StatusIndicator type="success">Stored</StatusIndicator> },
];

const tag = (t: string) => <Box variant="small" display="inline">#{t}</Box>;

const history: { thing?: [string, string]; what: ReactNode; when: string }[] = [
  { what: "Set bin color to blue", when: "2 minutes ago by demo" },
  { what: "Counted: 2 confirmed, 0 found, 1 missing", when: "20 days ago by demo" },
  { thing: ["Ethernet cable, 10 m", "mzs67n"], what: <>Not seen when counting Cable tote {tag("jk6nr5")}, now unverified</>, when: "20 days ago by demo" },
  { what: "Counted: 3 confirmed, 0 found, 0 missing", when: "last month by demo" },
  { thing: ["Ethernet cable, 10 m", "mzs67n"], what: <>Added to Cable tote {tag("jk6nr5")}</>, when: "2 months ago by demo" },
  { thing: ["HDMI cable, 2 m", "nc8q9w"], what: <>Added to Cable tote {tag("jk6nr5")}</>, when: "2 months ago by demo" },
  { thing: ["Adapter pouch", "mx5yuk"], what: <>Added to Cable tote {tag("jk6nr5")}</>, when: "4 months ago by demo" },
  { what: <>Added to Middle shelf {tag("kned5c")}</>, when: "4 months ago by demo" },
];

const preferences = <CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" />;
const pages = <Pagination currentPageIndex={1} pagesCount={1} />;

export default function BinPage() {
  const [expanded, setExpanded] = useState(["Car", "House", "Basement", "Storage rack", "Middle shelf", "Cable tote", "Garage", "Kitchen"]);
  const [filter, setFilter] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<typeof things>([]);

  return (
    <Shell active="#/places" crumbs={crumbs} contentType="table">
      <Grid gridDefinition={[{ colspan: 3 }, { colspan: 5 }, { colspan: 4 }]}>
        <Container header={<Header variant="h2" actions={<Button>Add a location</Button>}>Places</Header>}>
          <TreeView
            ariaLabel="Places"
            connectorLines="vertical"
            items={places}
            getItemId={(p) => p.name}
            getItemChildren={(p) => p.children}
            expandedItems={expanded}
            onItemToggle={({ detail }) => setExpanded(detail.expanded ? [...expanded, detail.id] : expanded.filter((id) => id !== detail.id))}
            renderItem={(p) => ({
              icon: <AppIcon name={p.icon} color={p.color} />,
              content: (
                <Box fontWeight={p.name === "Cable tote" ? "bold" : "normal"}>
                  {p.elevation && <Badge>{p.elevation}</Badge>} {p.name}{" "}
                  {p.count && <Box variant="small" display="inline">{p.count}</Box>}
                </Box>
              ),
              secondaryContent: p.note,
              announcementLabel: p.name,
            })}
          />
        </Container>
        <Table
          header={
            <Header variant="h1" info={tag("jk6nr5")} description="3 things, counted 20 days ago" actions={<Button onClick={() => setSelecting(!selecting)}>Select items</Button>}>
              Cable tote
            </Header>
          }
          filter={<TextFilter filteringText={filter} filteringAriaLabel="Name" onChange={({ detail }) => setFilter(detail.filteringText)} />}
          pagination={pages}
          preferences={preferences}
          selectionType={selecting ? "multi" : undefined}
          selectedItems={selected}
          onSelectionChange={({ detail }) => setSelected(detail.selectedItems)}
          trackBy="tag"
          items={things.filter((t) => t.name.toLowerCase().includes(filter.toLowerCase()))}
          columnDefinitions={[
            { id: "name", header: "Name", cell: (t) => <Name name={t.name} tag={t.tag} icon={t.icon} /> },
            { id: "qty", header: "Qty", cell: (t) => t.qty },
            { id: "status", header: "Status", cell: (t) => t.status },
          ]}
        />
        <SpaceBetween size="s">
          <Container header={<Header variant="h2">Cable tote</Header>}>
            <SpaceBetween size="xs">
              <Badge color="severity-low">bin-jk6nr5</Badge>
              <SpaceBetween direction="horizontal" size="xxs" alignItems="center">
                <AppIcon name="bin" color="blue" />
                <Box>Bin, portable, blue</Box>
              </SpaceBetween>
              <Box color="text-body-secondary">Last seen here 10 days ago</Box>
              <Box>Blue lid. HDMI, USB and ethernet</Box>
              <SpaceBetween direction="horizontal" size="xs">
                <Button variant="primary">Stow here</Button>
                <Button iconSvg={<AppIcon name="camera" />}>Photo of contents</Button>
                <Button>New item</Button>
                <Button>Count</Button>
                <Button>Split bin</Button>
                <Button>Make an organizer</Button>
                <Button>Move</Button>
                <Button>Lend to a friend</Button>
                <Button>Print</Button>
                <Button>Print inside</Button>
                <Button>Edit</Button>
                <Button>Add to pick list</Button>
              </SpaceBetween>
            </SpaceBetween>
          </Container>
          <Table
            header={<Header counter={`(${history.length})`}>History</Header>}
            filter={<TextFilter filteringText="" filteringAriaLabel="History" />}
            pagination={pages}
            preferences={preferences}
            contentDensity="compact"
            wrapLines
            items={history}
            columnDefinitions={[
              {
                id: "entry",
                header: "History",
                cell: (h) => (
                  <>
                    {h.thing && <Name name={h.thing[0]} tag={h.thing[1]} />}
                    <Box>{h.what}</Box>
                    <Box variant="small">{h.when}</Box>
                  </>
                ),
              },
            ]}
          />
        </SpaceBetween>
      </Grid>
    </Shell>
  );
}
