import Alert from "@cloudscape-design/components/alert";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ButtonDropdown from "@cloudscape-design/components/button-dropdown";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import Container from "@cloudscape-design/components/container";
import CopyToClipboard from "@cloudscape-design/components/copy-to-clipboard";
import Header from "@cloudscape-design/components/header";
import KeyValuePairs, { type KeyValuePairsProps } from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import SpaceBetween from "@cloudscape-design/components/space-between";
import SplitPanel from "@cloudscape-design/components/split-panel";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import Tabs from "@cloudscape-design/components/tabs";
import TextFilter from "@cloudscape-design/components/text-filter";
import Toggle from "@cloudscape-design/components/toggle";
import { useState } from "react";
import type { OurIcon } from "../ours/icons";
import { AppIcon } from "../parts";
import { services } from "../nav";
import { Shell } from "../Shell";

interface Obj {
  id: string;
  name: string;
  icon?: OurIcon;
  type: string;
  version: string;
  modified: string;
  size: string;
  storage: string;
  marker?: boolean;
  children?: Obj[];
}

const version = (id: string, name: string, v: string, modified: string, size: string, storage: string): Obj => ({ id, name, type: "Version", version: v, modified, size, storage });

const objects: Obj[] = [
  { id: "mx5yuk", name: "Adapter pouch/", icon: "bin", type: "Folder", version: "–", modified: "–", size: "–", storage: "–" },
  {
    id: "mzs67n",
    name: "Ethernet cable, 10 m",
    icon: "asset",
    type: "cable",
    version: "Delete marker",
    marker: true,
    modified: "December 8, 2026, 14:12",
    size: "0 m",
    storage: "Unverified",
    children: [
      version("e3", "Ethernet cable, 10 m", "cnt.8Qm2vLx0", "November 14, 2026, 10:41", "10 m", "Standard"),
      version("e2", "Ethernet cable, 10 m", "add.T41kdP9a", "October 22, 2026, 19:03", "10 m", "Standard"),
    ],
  },
  {
    id: "nc8q9w",
    name: "HDMI cable, 2 m",
    icon: "asset",
    type: "cable",
    version: "cnt.Wb7rN5eJ",
    modified: "December 8, 2026, 14:12",
    size: "2 m",
    storage: "Standard-IA",
    children: [
      version("h3", "HDMI cable, 2 m", "cnt.3Hs9yUf1", "November 14, 2026, 10:41", "2 m", "Standard-IA"),
      version("h2", "HDMI cable, 2 m", "add.pZ6cVq2R", "October 22, 2026, 19:04", "2 m", "Standard"),
    ],
  },
];

const arn = "arn:aws:s3:::cable-tote";

const copy = (text: string, shown = text) => <CopyToClipboard variant="inline" textToCopy={text} textToDisplay={shown} copySuccessText="Copied" copyErrorText="Not copied" />;

const pairs = (title: string, columns: number, items: KeyValuePairsProps.Pair[], actions?: string) => (
  <Container header={<Header variant="h2" actions={actions && <Button>{actions}</Button>}>{title}</Header>}>
    <KeyValuePairs columns={columns} items={items} />
  </Container>
);

const actions = [
  { id: "count", text: "Count" },
  { id: "photo", text: "Photo of contents" },
  { id: "move", text: "Move" },
  { id: "split", text: "Split bin" },
  { id: "organizer", text: "Make an organizer" },
  { id: "lend", text: "Lend to a friend" },
  { id: "pick", text: "Add to pick list" },
  { id: "print", text: "Print label" },
  { id: "inside", text: "Print inside label" },
  { id: "edit", text: "Edit" },
];

function Objects({ selected, onSelect }: { selected: Obj[]; onSelect: (o: Obj[]) => void }) {
  const [expanded, setExpanded] = useState<Obj[]>(objects.filter((o) => o.children));
  const [filter, setFilter] = useState("");
  const [versions, setVersions] = useState(true);
  return (
    <Table
      contentDensity="compact"
      resizableColumns
      trackBy="id"
      selectionType="multi"
      selectedItems={selected}
      onSelectionChange={({ detail }) => onSelect(detail.selectedItems)}
      ariaLabels={{ selectionGroupLabel: "Objects", itemSelectionLabel: (_, o) => o.name, allItemsSelectionLabel: () => "All objects" }}
      items={objects.filter((o) => o.name.toLowerCase().startsWith(filter.toLowerCase()))}
      expandableRows={{
        getItemChildren: (o) => o.children ?? [],
        isItemExpandable: (o) => versions && !!o.children,
        expandedItems: expanded,
        onExpandableItemToggle: ({ detail }) => setExpanded(detail.expanded ? [...expanded, detail.item] : expanded.filter((o) => o.id !== detail.item.id)),
      }}
      header={
        <Header
          counter="(3)"
          info={<Link variant="info">Info</Link>}
          description="Objects are the things stored in this bin. To get a list of the objects that are actually in it, run a count. For others to access your objects, you must lend them."
          actions={
            <SpaceBetween direction="horizontal" size="xxs">
              <Button iconName="refresh" ariaLabel="Refresh" />
              <Button iconName="copy">Copy S3 URI</Button>
              <Button iconName="copy">Copy URL</Button>
              <Button>Take out</Button>
              <Button href="#/thing">Open</Button>
              <Button>Throw out</Button>
              <ButtonDropdown items={actions}>Actions</ButtonDropdown>
              <Button>Create folder</Button>
              <Button variant="primary" iconName="upload" href="#/stow">Stow</Button>
            </SpaceBetween>
          }
        >
          Objects
        </Header>
      }
      filter={
        <SpaceBetween direction="horizontal" size="m" alignItems="center">
          <div style={{ width: 340 }}>
            <TextFilter filteringText={filter} filteringPlaceholder="Find objects by prefix" filteringAriaLabel="Find objects by prefix" onChange={({ detail }) => setFilter(detail.filteringText)} />
          </div>
          <Toggle checked={versions} onChange={({ detail }) => setVersions(detail.checked)}>Show versions</Toggle>
        </SpaceBetween>
      }
      pagination={<Pagination currentPageIndex={1} pagesCount={1} />}
      preferences={<CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" />}
      columnDefinitions={[
        {
          id: "name",
          header: "Name",
          width: 235,
          cell: (o) => (
            <span style={{ whiteSpace: "nowrap" }}>
              {o.icon && <AppIcon name={o.icon} />} <Link href="#/thing">{o.name}</Link>
            </span>
          ),
        },
        { id: "type", header: "Type", width: 90, cell: (o) => o.type },
        ...(versions
          ? [{ id: "version", header: "Version ID", width: 150, cell: (o: Obj) => (o.marker ? <StatusIndicator type="warning">Delete marker</StatusIndicator> : o.version) }]
          : []),
        { id: "modified", header: "Last modified", width: 210, cell: (o) => o.modified },
        { id: "size", header: "Size", width: 75, cell: (o) => o.size },
        { id: "storage", header: "Storage class", width: 110, cell: (o) => o.storage },
      ]}
    />
  );
}

export default function BinPage() {
  const [selected, setSelected] = useState<Obj[]>([objects[1]]);
  const [tab, setTab] = useState("objects");
  const one = selected.length === 1 ? selected[0] : undefined;
  const key = one?.name ?? "";

  return (
    <Shell
      service={services.s3}
      active="#/bin"
      crumbs={[{ text: "General purpose bins", href: "#/bin" }, { text: "cable-tote", href: "#/bin" }]}
      helpOpen
      help={{
        header: "Objects",
        body: (
          <>
            <p>An object is a thing and any metadata that describes it, such as a name, a tag and the date somebody last saw it.</p>
            <h3>Delete markers</h3>
            <p>When a count does not find an object, a delete marker is placed on it. The object is not deleted. It is not anywhere else either.</p>
            <h3>Folders</h3>
            <p>A bin inside a bin appears as a folder. Cable tote can contain folders. Folders can contain folders. The lid must still close.</p>
            <h3>Storage classes</h3>
            <p><b>Standard</b> is for things on top. <b>Standard-IA</b> is for things underneath the things on top.</p>
          </>
        ),
        footer: (
          <>
            <h3>Learn more</h3>
            <p><Link external href="#/count">Counting a bin</Link></p>
            <p><Link external href="#/stow">Stowing things</Link></p>
          </>
        ),
      }}
      splitPanelSize={270}
      splitPanel={
        <SplitPanel header={one ? key : "Object details"} closeBehavior="collapse" hidePreferencesButton>
          {one ? (
            <SpaceBetween size="s">
              {one.marker && (
                <Alert type="warning" action={<Button href="#/count">Count again</Button>}>
                  NoSuchKey: the count on December 8, 2026 confirmed 2 objects and did not find this one.
                </Alert>
              )}
              <KeyValuePairs
                columns={4}
                items={[
                  { label: "S3 URI", value: copy("s3://cable-tote/" + key) },
                  { label: "Amazon Resource Name (ARN)", value: copy(arn + "/itm-" + one.id, "…cable-tote/itm-" + one.id) },
                  { label: "Entity tag (Etag)", value: copy(one.id) },
                  { label: "Owner", value: "demo" },
                  { label: "AWS Region", value: "House (us-house-1)" },
                  { label: "Last seen by a person", value: one.marker ? "November 14, 2026" : "December 8, 2026" },
                  { label: "Object Lock", value: "Off. Anyone may take it." },
                  { label: "Server-side encryption", value: "Blue lid" },
                ]}
              />
            </SpaceBetween>
          ) : (
            "Select one object to see its details."
          )}
        </SplitPanel>
      }
    >
      <SpaceBetween size="s">
        <Header variant="h1" info={<Link variant="info">Info</Link>}>cable-tote</Header>
        <Tabs
          activeTabId={tab}
          onChange={({ detail }) => setTab(detail.activeTabId)}
          tabs={[
            { id: "objects", label: "Objects", content: <Objects selected={selected} onSelect={setSelected} /> },
            {
              id: "properties",
              label: "Properties",
              content: pairs("Bucket overview", 3, [
                { label: "AWS Region", value: "House (us-house-1) us-house-1a" },
                { label: "Amazon Resource Name (ARN)", value: copy(arn) },
                { label: "Bin ID", value: copy("bin-jk6nr5") },
                { label: "Location", value: <Link href="#/places">Storage rack, U20 Middle shelf</Link> },
                { label: "Tags", value: "color: blue, portable: true" },
                { label: "Note", value: "Blue lid. HDMI, USB and ethernet" },
              ], "Edit"),
            },
            {
              id: "permissions",
              label: "Permissions",
              content: pairs("Access", 2, [
                { label: "Block all public access", value: <StatusIndicator type="success">On. The house has a door.</StatusIndicator> },
                { label: "Lent to", value: "Nobody" },
              ], "Lend to a friend"),
            },
            {
              id: "metrics",
              label: "Metrics",
              content: pairs("Bucket metrics", 3, [
                { label: "Total number of objects", value: "3" },
                { label: "Confirmed at last count", value: "2" },
                { label: "Last counted", value: "December 8, 2026" },
              ], "Count"),
            },
            {
              id: "management",
              label: "Management",
              content: pairs("History", 1, [
                { label: "2 minutes ago", value: "demo set the bin color to blue" },
                { label: "20 days ago", value: "Counted: 2 confirmed, 0 found, 1 missing" },
                { label: "4 months ago", value: "Added to Middle shelf #kned5c" },
              ]),
            },
            {
              id: "points",
              label: "Access Points",
              content: pairs("Access points", 2, [
                { label: "Label on the front", value: <img src={new URL("../ours/labels-small-0.png", import.meta.url).href} alt="Label of Cable tote" /> },
                { label: "Network origin", value: "Basement only" },
              ], "Print label"),
            },
          ]}
        />
      </SpaceBetween>
    </Shell>
  );
}
