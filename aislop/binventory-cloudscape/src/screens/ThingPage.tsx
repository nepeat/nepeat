import Badge from "@cloudscape-design/components/badge";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import Container from "@cloudscape-design/components/container";
import DatePicker from "@cloudscape-design/components/date-picker";
import ExpandableSection from "@cloudscape-design/components/expandable-section";
import FileUpload from "@cloudscape-design/components/file-upload";
import FormField from "@cloudscape-design/components/form-field";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import Input from "@cloudscape-design/components/input";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import Select from "@cloudscape-design/components/select";
import SpaceBetween from "@cloudscape-design/components/space-between";
import SplitPanel from "@cloudscape-design/components/split-panel";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import TextFilter from "@cloudscape-design/components/text-filter";
import TreeView from "@cloudscape-design/components/tree-view";
import { useState } from "react";
import { AppIcon, Name } from "../parts";
import { Shell } from "../Shell";
import type { BinColor, OurIcon } from "../ours/icons";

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
              { name: "Middle shelf", icon: "bin", elevation: "U20", count: 2, children: [] },
              {
                name: "Bottom shelf",
                icon: "bin",
                elevation: "U5",
                count: 4,
                children: [{ name: "Rack server", icon: "asset", elevation: "U5", count: 2 }],
              },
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

const shelf = [
  { name: "Network card", tag: "uha6k5", serial: "NC2-0001" },
  { name: "Network card", tag: "9tsdsj", serial: "NC2-0002" },
  { name: "Network card", tag: "q2n77x", serial: "NC2-0003" },
  { name: "Rack server", tag: "zcttw3", serial: "SRV-123456789", asset: "HOME-0001", elevation: "U5", inside: "2 inside" },
];

const drives = [
  { name: "Hard drive 8 TB", tag: "g9wrdj" },
  { name: "Hard drive 8 TB", tag: "4m2vjq" },
];

const history = [
  { name: "Hard drive 8 TB", tag: "4m2vjq", to: "Rack server", toTag: "zcttw3" },
  { name: "Hard drive 8 TB", tag: "g9wrdj", to: "Rack server", toTag: "zcttw3" },
  { name: "", tag: "", to: "Bottom shelf", toTag: "r8c92k" },
];

const crumbs = ["House", "Basement", "Storage rack", "U5 Bottom shelf", "U5 Rack server"].map((text) => ({ text, href: "#/places" }));

const preferences = <CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" />;
const pages = <Pagination currentPageIndex={1} pagesCount={1} />;

export default function ThingPage() {
  const [expanded, setExpanded] = useState(["Car", "House", "Basement", "Storage rack", "Bottom shelf", "Garage", "Kitchen"]);
  const [filter, setFilter] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState([shelf[3]]);
  const [price, setPrice] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [date, setDate] = useState("");

  const panel = (
    <SplitPanel
      header="U5 Rack server"
      hidePreferencesButton
      i18nStrings={{ closeButtonAriaLabel: "Close", openButtonAriaLabel: "Open", resizeHandleAriaLabel: "Resize" }}
    >
      <SpaceBetween size="s">
        <SpaceBetween direction="horizontal" size="xs" alignItems="center">
          <Badge>itm-zcttw3</Badge>
          <Box>
            <AppIcon name="asset" /> Asset
          </Box>
          <Box color="text-body-secondary">Last seen here 2 months ago</Box>
        </SpaceBetween>
        <Box>2U server for backups</Box>
        <SpaceBetween direction="horizontal" size="xs">
          {["Put something in it", "Count", "Move", "Mark in use", "Lend to a friend", "Print", "Edit", "Add to pick list"].map((text) => (
            <Button key={text}>{text}</Button>
          ))}
        </SpaceBetween>
        <Table
          variant="container"
          contentDensity="compact"
          items={drives}
          header={
            <Header counter="(2)" info={<Box variant="small">Never counted</Box>}>
              Inside
            </Header>
          }
          columnDefinitions={[{ id: "name", header: "Name", cell: (drive) => <Name name={drive.name} tag={drive.tag} icon="asset" /> }]}
        />
        <Container>
          <KeyValuePairs
            columns={3}
            minColumnWidth={140}
            items={[
              { label: "Serial number", value: "SRV-123456789" },
              { label: "Asset tag", value: "HOME-0001" },
              { label: "Bought", value: "Mar 14, 2025" },
              { label: "Price", value: "$419.00" },
              { label: "Seller", value: "Example Surplus" },
            ]}
          />
        </Container>
        <Link href="#/orders">Link to an order</Link>
        <Container header={<Header variant="h3">Photos and receipts</Header>}>
          <SpaceBetween direction="horizontal" size="s">
            {["Add a photo", "Add a receipt"].map((text) => (
              <FileUpload
                key={text}
                value={[]}
                multiple
                onChange={() => {}}
                i18nStrings={{ uploadButtonText: () => text, dropzoneText: () => text, removeFileAriaLabel: () => "Remove" }}
              />
            ))}
          </SpaceBetween>
        </Container>
        <ExpandableSection variant="container" headerText="Sell or get rid of it">
          <SpaceBetween size="s">
            <Button>Mark to sell</Button>
            <FormField label="Sold for">
              <SpaceBetween direction="horizontal" size="xs">
                <Input inputMode="decimal" placeholder="0.00" value={price} onChange={({ detail }) => setPrice(detail.value)} />
                <Select
                  selectedOption={{ value: currency }}
                  options={[{ value: "USD" }]}
                  onChange={({ detail }) => setCurrency(detail.selectedOption.value!)}
                />
              </SpaceBetween>
            </FormField>
            <FormField label="Date">
              <DatePicker value={date} onChange={({ detail }) => setDate(detail.value)} openCalendarAriaLabel={() => "Date"} />
            </FormField>
            <SpaceBetween direction="horizontal" size="xs">
              <Button>Sold</Button>
              <Button>Gave it away</Button>
              <Button>Threw it out</Button>
            </SpaceBetween>
          </SpaceBetween>
        </ExpandableSection>
        <Table
          variant="container"
          contentDensity="compact"
          wrapLines
          items={history}
          header={<Header counter="(3)">History</Header>}
          filter={<TextFilter filteringText="" filteringAriaLabel="History" />}
          pagination={pages}
          preferences={preferences}
          columnDefinitions={[
            { id: "name", header: "", cell: (row) => row.name && <Name name={row.name} tag={row.tag} /> },
            {
              id: "text",
              header: "",
              cell: (row) => (
                <SpaceBetween direction="horizontal" size="xxs">
                  <Box>Added to</Box>
                  <Name name={row.to} tag={row.toTag} />
                </SpaceBetween>
              ),
            },
            { id: "when", header: "", cell: () => "2 months ago by demo" },
          ]}
        />
      </SpaceBetween>
    </SplitPanel>
  );

  const node = (place: Place) => ({
    content: (
      <SpaceBetween direction="horizontal" size="xxs" alignItems="center">
        <Name name={place.name} icon={place.icon} color={place.color} elevation={place.elevation} href="#/places" />
        {place.count && <Box variant="small">{place.count}</Box>}
        {place.note && <Badge color="red">{place.note}</Badge>}
      </SpaceBetween>
    ),
  });

  return (
    <Shell active="#/places" crumbs={crumbs} splitPanel={panel} splitPanelSize={520} contentType="table">
      <Grid gridDefinition={[{ colspan: { default: 12, s: 4 } }, { colspan: { default: 12, s: 8 } }]}>
        <Container disableContentPaddings={false} header={<Header actions={<Button>Add a location</Button>}>Places</Header>}>
          <TreeView
            ariaLabel="Places"
            items={places}
            getItemId={(place) => place.name}
            getItemChildren={(place) => place.children}
            expandedItems={expanded}
            onItemToggle={({ detail }) =>
              setExpanded(detail.expanded ? [...expanded, detail.id] : expanded.filter((id) => id !== detail.id))
            }
            renderItem={node}
          />
        </Container>
        <Table
          variant="container"
          contentDensity="compact"
          wrapLines
          trackBy="tag"
          selectionType={selecting ? "multi" : undefined}
          selectedItems={selected}
          onSelectionChange={({ detail }) => setSelected(detail.selectedItems)}
          items={shelf.filter((row) => `${row.name} ${row.serial} ${row.tag}`.toLowerCase().includes(filter.toLowerCase()))}
          header={
            <Header
              counter="(4)"
              description="4 things, never counted"
              actions={<Button onClick={() => setSelecting(!selecting)}>Select items</Button>}
            >
              U5 Bottom shelf <Box variant="small" display="inline">#r8c92k</Box>
            </Header>
          }
          filter={<TextFilter filteringText={filter} filteringAriaLabel="Name" onChange={({ detail }) => setFilter(detail.filteringText)} />}
          pagination={pages}
          preferences={preferences}
          columnDefinitions={[
            {
              id: "name",
              header: "Name",
              minWidth: 150,
              cell: (row) => (
                <SpaceBetween size="xxxs">
                  <Name name={row.name} tag={row.tag} icon="asset" elevation={row.elevation} />
                  {row.inside && <Link href="#/thing">{row.inside}</Link>}
                </SpaceBetween>
              ),
            },
            { id: "serial", header: "Serial", cell: (row) => row.serial },
            { id: "asset", header: "Asset tag", cell: (row) => row.asset },
            { id: "qty", header: "Qty", cell: () => 1 },
            { id: "status", header: "Status", cell: () => <StatusIndicator type="success">Stored</StatusIndicator> },
          ]}
        />
      </Grid>
    </Shell>
  );
}
