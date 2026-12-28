import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ButtonDropdown from "@cloudscape-design/components/button-dropdown";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import Container from "@cloudscape-design/components/container";
import CopyToClipboard from "@cloudscape-design/components/copy-to-clipboard";
import Header from "@cloudscape-design/components/header";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import PropertyFilter, { type PropertyFilterProps } from "@cloudscape-design/components/property-filter";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator, { type StatusIndicatorProps } from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import Tabs from "@cloudscape-design/components/tabs";
import { useCollection } from "@cloudscape-design/collection-hooks";
import { type BinColor, type OurIcon, PATHS, PLASTIC } from "../ours/icons";
import { Name } from "../parts";
import { services } from "../nav";
import { Shell } from "../Shell";
import css from "./Places.module.css";

interface Box_ {
  id: string;
  name: string;
  sub: string;
  icon: OurIcon;
  color?: BinColor;
  from?: string;
  row: number;
}

const BOX = 204;
const X = [1, 268, 535, 802, 1069];
const y = (row: number) => 42 + row * 34;

const columns: { title: string; sub: string; boxes: Box_[] }[] = [
  {
    title: "VPH (1)",
    sub: "Your virtual house",
    boxes: [{ id: "house", name: "House", sub: "loc-z6ef3e", icon: "location", row: 0 }],
  },
  {
    title: "Rooms (3)",
    sub: "Availability Zones",
    boxes: [
      { id: "basement", name: "Basement", sub: "us-house-1a", icon: "location", from: "house", row: 0 },
      { id: "garage", name: "Garage", sub: "us-house-1b", icon: "location", from: "house", row: 3 },
      { id: "kitchen", name: "Kitchen", sub: "us-house-1c", icon: "location", from: "house", row: 6 },
    ],
  },
  {
    title: "Racks and furniture (7)",
    sub: "Where bins are kept",
    boxes: [
      { id: "storage", name: "Storage rack", sub: "3 shelves", icon: "shelf", from: "basement", row: 0 },
      { id: "m2", name: "Metal rack 2", sub: "4 levels", icon: "shelf", from: "basement", row: 1 },
      { id: "m1", name: "Metal rack 1", sub: "3 levels", icon: "shelf", from: "basement", row: 2 },
      { id: "wire", name: "Wire shelf", sub: "1 level", icon: "shelf", from: "garage", row: 3 },
      { id: "winter", name: "Winter gear", sub: "1 item", icon: "bin", color: "green", from: "garage", row: 4 },
      { id: "bench", name: "Workbench drawer", sub: "2 items", icon: "bin", from: "garage", row: 5 },
      { id: "pantry", name: "Pantry shelf", sub: "1 past date", icon: "bin", from: "kitchen", row: 6 },
    ],
  },
  {
    title: "Shelves and levels (6)",
    sub: "Positions",
    boxes: [
      { id: "u20", name: "U20 Middle shelf", sub: "2 bins", icon: "level", from: "storage", row: 0 },
      { id: "u30", name: "U30 Top shelf", sub: "empty", icon: "level", from: "storage", row: 1 },
      { id: "u5", name: "U5 Bottom shelf", sub: "4 items", icon: "level", from: "storage", row: 2 },
      { id: "l1", name: "Level 1", sub: "rack 2", icon: "level", from: "m2", row: 3 },
      { id: "l2", name: "Level 2", sub: "rack 2", icon: "level", from: "m2", row: 4 },
      { id: "l3", name: "Level 3", sub: "rack 2", icon: "level", from: "m2", row: 5 },
    ],
  },
  {
    title: "Bins (6)",
    sub: "General purpose",
    boxes: [
      { id: "cable", name: "Cable tote", sub: "jk6nr5", icon: "bin", color: "blue", from: "u20", row: 0 },
      { id: "hardware", name: "Hardware tote", sub: "cjzk62", icon: "bin", color: "gray", from: "u20", row: 1 },
      { id: "blankets", name: "Picnic blankets", sub: "vp2c4d", icon: "bin", color: "stone", from: "l1", row: 3 },
      { id: "lanterns", name: "Lanterns", sub: "gu6q26", icon: "bin", color: "red", from: "l2", row: 4 },
      { id: "cooler", name: "Cooler", sub: "rc45bp", icon: "bin", color: "blue", from: "l3", row: 5 },
      { id: "soup", name: "Soup tote", sub: "p66mv5", icon: "bin", color: "red", from: "pantry", row: 6 },
    ],
  },
];

const path = ["house", "basement", "storage", "u20", "cable"];

const place = new Map(columns.flatMap((column, c) => column.boxes.map((box) => [box.id, { x: X[c], y: y(box.row), box }] as const)));

const links = [...place.values()]
  .filter(({ box }) => box.from)
  .map((to) => {
    const from = place.get(to.box.from!)!;
    const a = from.x + BOX;
    const mid = (a + to.x) / 2;
    return {
      id: to.box.id,
      on: path.includes(to.box.id),
      d: `M${a} ${from.y + 14}C${mid} ${from.y + 14} ${mid} ${to.y + 14} ${to.x} ${to.y + 14}`,
    };
  })
  .sort((a, b) => Number(a.on) - Number(b.on));

const ResourceMap = () => (
  <svg className={css.map} viewBox="0 0 1274 276" role="img" aria-label="Resource map of House">
    {links.map((link) => (
      <path key={link.id} d={link.d} className={link.on ? css.path : css.line} />
    ))}
    {columns.map((column, c) => (
      <g key={column.title}>
        <text x={X[c]} y={14} className={css.head}>
          {column.title}
        </text>
        <text x={X[c]} y={30} className={css.sub}>
          {column.sub}
        </text>
        {column.boxes.map((box) => (
          <g key={box.id} transform={`translate(${X[c]} ${y(box.row)})`}>
            <rect width={BOX} height={28} rx={8} className={path.includes(box.id) ? css.on : css.box} />
            <svg x={9} y={6} width={16} height={16} viewBox="0 0 24 24">
              <path d={PATHS[box.icon]} fill={box.color ? PLASTIC[box.color] : "none"} stroke="#d1d1d6" strokeWidth={1.8} />
            </svg>
            <text x={32} y={19}>
              {box.name}
            </text>
            <text x={BOX - 9} y={19} textAnchor="end" className={css.sub}>
              {box.sub}
            </text>
          </g>
        ))}
      </g>
    ))}
  </svg>
);

interface Row {
  name: string;
  tag: string;
  icon: OurIcon;
  color?: BinColor;
  type: string;
  room: string;
  inside: string;
  things: string;
  state: [StatusIndicatorProps.Type, string];
  counted: string;
}

const row = (name: string, tag: string, icon: OurIcon, type: string, room: string, inside: string, things: string, rest: Partial<Row> = {}): Row => ({
  name,
  tag,
  icon,
  type,
  room,
  inside,
  things,
  state: ["success", "Available"],
  counted: "Never",
  ...rest,
});

const never: Row["state"] = ["pending", "Never counted"];

const rows: Row[] = [
  row("Cable tote", "jk6nr5", "bin", "bin.portable", "Basement", "U20 Middle shelf", "3", { color: "blue", counted: "20 days ago", state: ["warning", "1 thing unverified"] }),
  row("Middle shelf", "kned5c", "level", "shelf.u20", "Basement", "Storage rack", "2", { counted: "10 days ago" }),
  row("Hardware tote", "cjzk62", "bin", "bin.portable", "Basement", "U20 Middle shelf", "2", { color: "gray", state: ["warning", "Running low"] }),
  row("Bottom shelf", "r8c92k", "level", "shelf.u5", "Basement", "Storage rack", "4", { state: never }),
  row("Storage rack", "ta34b8", "shelf", "rack.open", "Basement", "Basement", "3"),
  row("Metal rack 1", "32a5rv", "shelf", "rack.metal", "Basement", "Basement", "4"),
  row("Metal rack 2", "74ub9a", "shelf", "rack.metal", "Basement", "Basement", "8"),
  row("Lanterns", "gu6q26", "bin", "bin.portable", "Basement", "Metal rack 2, Level 2", "1", { color: "red", state: never }),
  row("Camp kitchen", "9uvyah", "bin", "bin.portable", "Basement", "Metal rack 2, Level 2", "0", { color: "gray", state: never }),
  row("Cooler", "rc45bp", "bin", "bin.portable", "Basement", "Metal rack 2, Level 3", "0", { color: "blue", state: never }),
  row("Brushes and rollers", "qn6m7y", "bin", "bin.portable", "Basement", "Metal rack 1, Level 2", "1", { color: "yellow", state: never }),
  row("Pantry shelf", "r58epn", "bin", "shelf.food", "Kitchen", "Kitchen", "2", { state: ["error", "1 past date"] }),
  row("Winter gear", "q3rqhd", "bin", "bin.portable", "Garage", "Garage", "1", { color: "green", state: never }),
];

const properties: PropertyFilterProps.FilteringProperty[] = [
  ["name", "Name"],
  ["tag", "Place ID"],
  ["type", "Type"],
  ["room", "Room"],
  ["inside", "Inside"],
].map(([key, label]) => ({ key, propertyLabel: label, groupValuesLabel: `${label} values`, operators: ["=", "!=", ":"] }));

const filterStrings: PropertyFilterProps.I18nStrings = {
  filteringAriaLabel: "Find places",
  filteringPlaceholder: "Find places by attribute or tag",
  clearFiltersText: "Clear filters",
  operationAndText: "and",
  operationOrText: "or",
  dismissAriaLabel: "Dismiss",
  groupPropertiesText: "Properties",
  groupValuesText: "Values",
  operatorsText: "Operators",
  applyActionText: "Apply",
  cancelActionText: "Cancel",
  removeTokenButtonAriaLabel: () => "Remove filter",
};

const BINS = new Set(["ta34b8", "bm6psg", "kned5c", "r8c92k", "r58epn", "6c3w98", "jk6nr5", "cjzk62", "q3rqhd", "mx5yuk", "hsc85s", "qn6m7y", "tumq9y", "2ch3bt", "qcms6g", "nsyr7u", "xm42ut", "p66mv5", "rc45bp", "kat2vz", "gu6q26", "9uvyah", "vp2c4d"]);

export default function Places() {
  const { items, collectionProps, propertyFilterProps, filteredItemsCount } = useCollection(rows, {
    propertyFiltering: { filteringProperties: properties, defaultQuery: { operation: "and", tokens: [{ propertyKey: "room", operator: "=", value: "Basement" }] } },
    sorting: {},
  });

  return (
    <Shell service={services.vph} active="#/places" crumbs={["Your houses", "loc-z6ef3e"]}>
      <SpaceBetween size="s">
        <Header
          variant="h1"
          info={<Link variant="info">Info</Link>}
          actions={
            <SpaceBetween direction="horizontal" size="xs">
              <Button iconName="refresh" ariaLabel="Refresh" />
              <ButtonDropdown
                items={[
                  { id: "rename", text: "Rename place" },
                  { id: "move", text: "Move into another place" },
                  { id: "count", text: "Start a count" },
                  { id: "labels", text: "Print labels" },
                  { id: "delete", text: "Delete place" },
                ]}
              >
                Actions
              </ButtonDropdown>
              <Button variant="primary" href="#/add">
                Add a location
              </Button>
            </SpaceBetween>
          }
        >
          loc-z6ef3e / House
        </Header>
        <Container>
          <KeyValuePairs
            columns={4}
            items={[
              {
                label: "Place ID",
                value: <CopyToClipboard variant="inline" textToCopy="loc-z6ef3e" copyButtonAriaLabel="Copy place ID" copySuccessText="Copied" copyErrorText="Failed" />,
              },
              { label: "State", value: <StatusIndicator>Available</StatusIndicator> },
              { label: "Tenancy", value: "Dedicated (one household)" },
              { label: "Default VPH", value: "Yes. There is no other house." },
            ]}
          />
        </Container>
        <Tabs
          activeTabId="map"
          tabs={[
            {
              id: "map",
              label: "Resource map",
              content: (
                <Container
                  header={
                    <Header variant="h2" info={<Link variant="info">Info</Link>}>
                      Resource map
                    </Header>
                  }
                >
                  <ResourceMap />
                </Container>
              ),
            },
            { id: "flow", label: "Flow logs (20)" },
            { id: "tags", label: "Tags (3)" },
          ]}
        />
        <Table
          {...collectionProps}
          items={items}
          trackBy="tag"
          selectionType="single"
          selectedItems={[rows[0]]}
          contentDensity="compact"
          resizableColumns
          header={
            <Header variant="h2" counter="(33)" description="Last updated less than a minute ago. The Car is a Local Zone and is not part of this house.">
              Places
            </Header>
          }
          filter={<PropertyFilter {...propertyFilterProps} i18nStrings={filterStrings} countText={`${filteredItemsCount} matches`} expandToViewport />}
          pagination={<Pagination currentPageIndex={1} pagesCount={2} />}
          preferences={<CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" preferences={{}} />}
          columnDefinitions={[
            { id: "name", header: "Name", width: 230, sortingField: "name", cell: (r) => <Name name={r.name} icon={r.icon} color={r.color} /> },
            {
              id: "tag",
              header: "Place ID",
              width: 150,
              cell: (r) => <CopyToClipboard variant="inline" textToCopy={`${BINS.has(r.tag) ? "bin" : "loc"}-${r.tag}`} copyButtonAriaLabel="Copy place ID" copySuccessText="Copied" copyErrorText="Failed" />,
            },
            { id: "state", header: "State", width: 180, cell: (r) => <StatusIndicator type={r.state[0]}>{r.state[1]}</StatusIndicator> },
            { id: "type", header: "Type", width: 130, cell: (r) => r.type },
            { id: "room", header: "Room", width: 110, sortingField: "room", cell: (r) => r.room },
            { id: "inside", header: "Inside", width: 200, cell: (r) => <Link href="#/places">{r.inside}</Link> },
            { id: "things", header: "Things", width: 90, cell: (r) => <Box textAlign="right">{r.things}</Box> },
            { id: "counted", header: "Last counted", width: 140, cell: (r) => r.counted },
          ]}
        />
      </SpaceBetween>
    </Shell>
  );
}
