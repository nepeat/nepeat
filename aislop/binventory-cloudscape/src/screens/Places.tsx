import Box from "@cloudscape-design/components/box";
import BreadcrumbGroup from "@cloudscape-design/components/breadcrumb-group";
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
import { useState } from "react";
import type { BinColor, OurIcon } from "../ours/icons";
import { AppIcon, Name } from "../parts";
import { Shell } from "../Shell";

interface Node {
  id: string;
  name: string;
  icon: OurIcon;
  color?: BinColor;
  count?: number;
  note?: string;
  children?: Node[];
}

const node = (name: string, icon: OurIcon, rest: Partial<Node> = {}, id = name): Node => ({ id, name, icon, ...rest });
const levels = (rack: string, numbers: number[]) => numbers.map((n) => node(`Level ${n}`, "level", {}, `${rack} ${n}`));

const tree: Node[] = [
  node("Car", "location", { count: 2, children: [node("Roadside tote", "bin", { color: "red", count: 2 })] }),
  node("House", "location", {
    count: 3,
    children: [
      node("Basement", "location", {
        count: 3,
        children: [
          node("Metal rack 1", "shelf", { count: 4, children: levels("Metal rack 1", [1, 2, 4]) }),
          node("Metal rack 2", "shelf", { count: 8, children: levels("Metal rack 2", [1, 2, 3, 4]) }),
          node("Storage rack", "bin", {
            count: 3,
            children: [node("Top shelf", "bin"), node("Middle shelf", "bin"), node("Bottom shelf", "bin")],
          }),
        ],
      }),
      node("Garage", "location", {
        count: 4,
        children: [
          node("Winter gear", "bin", { color: "green", count: 1 }),
          node("Wire shelf", "shelf", { children: levels("Wire shelf", [1]) }),
          node("Workbench drawer", "bin", { count: 2 }),
        ],
      }),
      node("Kitchen", "location", {
        count: 1,
        children: [node("Pantry shelf", "bin", { count: 2, note: "1 past", children: [node("Soup tote", "bin")] })],
      }),
    ],
  }),
];

const segment: Record<string, string> = {
  House: "House #z6ef3e",
  Basement: "Basement #skf3n4",
  Car: "Car #ch9fr9",
  Garage: "Garage #r4nv4x",
  Storage: "Storage rack #ta34b8",
  U20: "U20 Middle shelf #kned5c",
  U5: "U5 Bottom shelf #r8c92k",
  Cable: "Cable tote #jk6nr5",
  M1: "Metal rack 1 #32a5rv",
  M2: "Metal rack 2 #74ub9a",
  L1: "Level 1 #b36rn4",
  L1b: "Level 1 #jbgk49",
  Kitchen: "Kitchen #zm96e8",
  L2: "Level 2 #87gbmm",
  L2a: "Level 2 #r9rdnd",
  L3: "Level 3 #m59dmg",
  L4: "Level 4 #kk7f55",
  Tower: "Tower #mguk6z",
  L10: "Level 10 #d7ycy2",
};

interface Row {
  name: string;
  tag: string;
  icon: OurIcon;
  color?: BinColor;
  elevation?: string;
  where: string;
  qty?: string;
  counted?: string;
}

const rows: Row[] = [
  { name: "Adapter pouch", tag: "mx5yuk", icon: "bin", where: "Storage U20 Cable", qty: "1" },
  { name: "Basement", tag: "skf3n4", icon: "location", where: "House", qty: "3" },
  { name: "Bottom shelf", tag: "r8c92k", icon: "bin", elevation: "U5", where: "House Basement Storage", qty: "4" },
  { name: "Brushes and rollers", tag: "qn6m7y", icon: "bin", color: "yellow", where: "Basement M1 L2a", qty: "1" },
  { name: "Cable tote", tag: "jk6nr5", icon: "bin", color: "blue", where: "Basement Storage U20", qty: "3", counted: "20 days ago" },
  { name: "Camp kitchen", tag: "9uvyah", icon: "bin", color: "gray", where: "Basement M2 L2" },
  { name: "Car", tag: "ch9fr9", icon: "location", where: "", qty: "2" },
  { name: "Cooler", tag: "rc45bp", icon: "bin", color: "blue", where: "Basement M2 L3" },
  { name: "Garage", tag: "r4nv4x", icon: "location", where: "House", qty: "4" },
  { name: "Hardware tote", tag: "cjzk62", icon: "bin", color: "gray", where: "Basement Storage U20", qty: "2" },
  { name: "House", tag: "z6ef3e", icon: "location", where: "", qty: "3" },
  { name: "Kitchen", tag: "zm96e8", icon: "location", where: "House", qty: "1" },
  { name: "Kites", tag: "nsyr7u", icon: "bin", color: "red", where: "M1 L4 Tower L10" },
  { name: "Lanterns", tag: "gu6q26", icon: "bin", color: "red", where: "Basement M2 L2", qty: "1" },
  { name: "Metal rack 1", tag: "32a5rv", icon: "shelf", where: "House Basement", qty: "4" },
  { name: "Metal rack 2", tag: "74ub9a", icon: "shelf", where: "House Basement", qty: "8" },
  { name: "Middle shelf", tag: "kned5c", icon: "bin", elevation: "U20", where: "House Basement Storage", qty: "2", counted: "10 days ago" },
  { name: "Model trains", tag: "xm42ut", icon: "bin", color: "brown", where: "M1 L4 Tower" },
  { name: "Paint cans", tag: "tumq9y", icon: "bin", where: "M1 L1b" },
  { name: "Pantry shelf", tag: "r58epn", icon: "bin", where: "House Kitchen", qty: "2" },
  { name: "Picnic blankets", tag: "vp2c4d", icon: "bin", color: "stone", where: "M2 L1" },
];

export default function Places() {
  const [filter, setFilter] = useState("");
  const [expanded, setExpanded] = useState(["Car", "House", "Basement", "Garage", "Kitchen"]);
  return (
    <Shell active="#/places" contentType="table">
      <Grid gridDefinition={[{ colspan: 3 }, { colspan: 9 }]}>
        <Container
          header={
            <Header variant="h2" actions={<Button href="#/add">Add a location</Button>}>
              Places
            </Header>
          }
        >
          <TreeView
            ariaLabel="Places"
            items={tree}
            getItemId={(item) => item.id}
            getItemChildren={(item) => item.children}
            expandedItems={expanded}
            onItemToggle={({ detail }) =>
              setExpanded((open) => (detail.expanded ? [...open, detail.id] : open.filter((id) => id !== detail.id)))
            }
            connectorLines="vertical"
            renderItem={(item) => ({
              icon: <AppIcon name={item.icon} color={item.color} />,
              content: (
                <SpaceBetween direction="horizontal" size="xs">
                  <Link href="#/thing">{item.name}</Link>
                  {item.count && <Box color="text-body-secondary">{item.count}</Box>}
                </SpaceBetween>
              ),
              secondaryContent: item.note && <StatusIndicator type="error">{item.note}</StatusIndicator>,
              announcementLabel: item.name,
            })}
          />
        </Container>
        <Table
          items={rows}
          trackBy="tag"
          contentDensity="compact"
          header={
            <Header variant="h1" counter="33 places">
              All places
            </Header>
          }
          filter={
            <TextFilter
              filteringText={filter}
              filteringPlaceholder="Name, color or code"
              filteringAriaLabel="Filter places"
              onChange={({ detail }) => setFilter(detail.filteringText)}
            />
          }
          pagination={<Pagination currentPageIndex={1} pagesCount={2} />}
          preferences={<CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" preferences={{}} />}
          columnDefinitions={[
            {
              id: "name",
              header: "Name",
              minWidth: 230,
              cell: (row) => <Name name={row.name} tag={row.tag} icon={row.icon} color={row.color} elevation={row.elevation} />,
            },
            {
              id: "where",
              header: "Where",
              minWidth: 340,
              cell: (row) =>
                row.where ? (
                  <BreadcrumbGroup items={row.where.split(" ").slice(-2).map((key) => ({ text: segment[key], href: "#/places" }))} />
                ) : (
                  "On its own"
                ),
            },
            { id: "qty", header: "Qty", cell: (row) => row.qty },
            { id: "status", header: "Status", cell: () => "" },
            { id: "counted", header: "Last counted", cell: (row) => row.counted ?? "Never" },
          ]}
        />
      </Grid>
    </Shell>
  );
}
