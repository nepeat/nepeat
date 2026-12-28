import Badge from "@cloudscape-design/components/badge";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ButtonDropdown from "@cloudscape-design/components/button-dropdown";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import CopyToClipboard from "@cloudscape-design/components/copy-to-clipboard";
import Header from "@cloudscape-design/components/header";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import PropertyFilter from "@cloudscape-design/components/property-filter";
import SideNavigation from "@cloudscape-design/components/side-navigation";
import SpaceBetween from "@cloudscape-design/components/space-between";
import SplitPanel from "@cloudscape-design/components/split-panel";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table, { type TableProps } from "@cloudscape-design/components/table";
import Tabs from "@cloudscape-design/components/tabs";
import { useCollection } from "@cloudscape-design/collection-hooks";
import { useState } from "react";
import { services } from "../nav";
import { Shell } from "../Shell";

interface Row {
  type: string;
  name: string;
  vendor: string;
  family: string;
  generation: "Current" | "Previous" | "Past best-by";
  vhandles: number;
  weight: number;
  power: string;
  units: number;
  network: string;
  price: string;
  free: "Yes" | "No";
  parts: string;
  things: number;
}

const row = (
  type: string,
  name: string,
  vendor: string,
  family: string,
  vhandles: number,
  weight: number,
  power: string,
  units: number,
  network: string,
  price: string,
  parts: string,
  things: number,
  generation: Row["generation"] = "Current",
): Row => ({ type, name, vendor, family, generation, vhandles, weight, power, units, network, price, free: price === "$0.00" ? "Yes" : "No", parts, things });

const rows: Row[] = [
  row("n1.nc2", "Example Network card", "Example", "Network", 0, 0.14, "4 W", 1, "Up to 1 Gigabit", "$18.00", "0ABCDE", 3),
  row("c1.hdmi2m", "Example HDMI cable", "Example", "Cable", 0, 0.11, "0 W", 1, "2 meters", "$6.00", "0HD2M1", 0),
  row("t1.et771", "Example Tools Cordless drill", "Example Tools", "Tool", 1, 1.6, "18 V pack", 2, "None", "$89.00", "ET-771-KIT", 0),
  row("t1.em20", "Example Tools Multimeter", "Example Tools", "Tool", 1, 0.32, "9 V", 1, "Two probes", "$24.00", "EM-20-B", 0),
  row("s1.8tb", "Sample Storage Hard drive 8 TB", "Sample Storage", "Storage", 0, 0.65, "7 W", 1, "SATA only", "$139.00", "SX8000-A, -B", 0),
  row("m1.2u", "Sample Storage Rack server", "Sample Storage", "Compute", 2, 17.5, "210 W", 2, "Up to 1 Gigabit", "$419.00", "RS2U-04", 0),
  row("c1.eth10m", "Ethernet cable, 10 m", "Example", "Cable", 0, 0.41, "0 W", 1, "10 meters", "$9.00", "ETH-10-GR", 1),
  row("b1.tote", "Cable tote", "Sample Storage", "Bin", 2, 1.2, "0 W", 4, "Lid", "$12.00", "TOTE-45-BL", 1),
  row("o1.tent", "Tent", "Example Outdoors", "Outdoor", 2, 3.8, "0 W", 4, "None", "$129.00", "TN-4P", 1),
  row("o1.stove", "Camping stove", "Example Outdoors", "Outdoor", 1, 2.1, "Propane", 2, "None", "$54.00", "CS-2B", 1),
  row("o1.lantern", "Lantern", "Example Outdoors", "Outdoor", 1, 0.5, "4 × AA", 1, "Line of sight", "$17.00", "LN-300", 2),
  row("o1.cooler", "Cooler", "Example Outdoors", "Outdoor", 2, 4.4, "0 W", 6, "None", "$0.00", "CL-48Q", 1),
  row("o1.kite", "Kite", "Sample Hobby", "Outdoor", 1, 0.2, "Wind", 2, "One string", "$0.00", "KT-DLT", 3),
  row("h1.loco", "Model trains", "Sample Hobby", "Hobby", 2, 2.9, "12 V", 3, "Track", "$210.00", "HO-SET-3", 1, "Previous"),
  row("a1.jumper", "Jumper cables", "Example Tools", "Automotive", 1, 2.3, "Donor car", 2, "Red to red", "$22.00", "JC-4GA", 1),
  row("a1.flare", "Road flares", "Example Outdoors", "Automotive", 1, 0.9, "Single use", 1, "Visual only", "$14.00", "RF-6PK", 2),
  row("x1.duct", "Duct tape", "Example Tools", "Consumable", 1, 0.45, "0 W", 1, "Adhesive", "$0.00", "DT-48", 1),
  row("x1.roller", "Brushes and rollers", "Sample Paint", "Consumable", 1, 0.8, "Elbow", 2, "None", "$0.00", "BR-SET", 1, "Previous"),
  row("x1.paint", "Paint cans", "Sample Paint", "Consumable", 1, 4.9, "0 W", 3, "None", "$38.00", "PNT-EGG-1G", 4),
  row("p1.tomato", "Tomato soup, can", "Sample Pantry", "Pantry", 1, 0.31, "0 W", 1, "None", "$1.29", "TS-305", 6, "Past best-by"),
  row("p1.lentil", "Lentil soup, can", "Sample Pantry", "Pantry", 1, 0.4, "0 W", 1, "None", "$1.89", "LS-400", 3),
  row("p1.catsalmon", "Cat food, salmon", "Sample Pantry", "Pantry", 1, 0.09, "Cat", 1, "Audible to cat", "$0.79", "CF-SAL-85", 18),
  row("b1.pouch", "Adapter pouch", "Sample Storage", "Bin", 1, 0.3, "0 W", 1, "Zipper", "$0.00", "POUCH-S", 1),
  row("o1.blanket", "Picnic blankets", "Example Outdoors", "Outdoor", 2, 1.4, "0 W", 3, "None", "$0.00", "PB-150", 2),
];

const properties: [keyof Row, string, boolean?][] = [
  ["type", "Thing type"],
  ["name", "Name"],
  ["vendor", "Vendor"],
  ["family", "Family"],
  ["generation", "Generation"],
  ["vhandles", "vHandles", true],
  ["units", "Shelf units", true],
  ["free", "Free tier eligible"],
  ["parts", "Part numbers"],
];

const column = (id: keyof Row, header: string, width: number, cell?: (r: Row) => React.ReactNode): TableProps.ColumnDefinition<Row> => ({
  id,
  header,
  width,
  minWidth: 70,
  sortingField: id,
  cell: cell ?? ((r) => r[id]),
});

const columns = [
  column("type", "Thing type", 130, (r) => <Link href="#/types">{r.type}</Link>),
  column("generation", "Generation", 136),
  column("vhandles", "vHandles", 120),
  column("weight", "Weight", 108, (r) => r.weight.toFixed(2) + " kg"),
  column("power", "Power draw", 136),
  column("units", "Shelf units", 128),
  column("network", "Network", 138),
  column("price", "On-Demand price", 182),
  column("free", "Free tier eligible", 168),
  column("things", "Things", 108),
  column("parts", "Part numbers", 158),
];

const things = [
  ["uha6k5", "NC2-0001"],
  ["9tsdsj", "NC2-0002"],
  ["q2n77x", "NC2-0003"],
];

const nav = { ...services.etc, items: [...services.etc.items] };

export default function Types() {
  const [preferences] = useState({ pageSize: 50 });
  const { items, filteredItemsCount, collectionProps, propertyFilterProps, paginationProps } = useCollection(rows, {
    propertyFiltering: {
      filteringProperties: properties.map(([key, label, numeric]) => ({
        key,
        propertyLabel: label,
        groupValuesLabel: label + " values",
        operators: numeric ? ["=", "!=", "<=", ">="] : ["=", "!=", ":", "!:"],
      })),
      defaultQuery: { operation: "and", tokens: [{ propertyKey: "generation", operator: "!=", value: "Previous" }] },
    },
    pagination: { pageSize: preferences.pageSize },
    sorting: {},
    selection: { trackBy: "type", defaultSelectedItems: [rows[0]!] },
  });
  const selected = collectionProps.selectedItems?.[0] ?? rows[0]!;
  const isCard = selected.type === "n1.nc2";
  const arn = "arn:aws:etc:us-house-1:123456789012:thing-type/" + selected.type;

  const panel = (
    <SplitPanel
      header={"Thing type: " + selected.type + " (" + selected.name + ")"}
      hidePreferencesButton
      i18nStrings={{ closeButtonAriaLabel: "Close", openButtonAriaLabel: "Open", resizeHandleAriaLabel: "Resize" }}
    >
      <Tabs
        tabs={[
          {
            id: "details",
            label: "Details",
            content: (
              <KeyValuePairs
                columns={5}
                minColumnWidth={180}
                items={[
                  { label: "Thing type ARN", value: <CopyToClipboard variant="inline" textToCopy={arn} copyButtonAriaLabel="Copy ARN" copySuccessText="ARN copied" copyErrorText="Not copied" textToDisplay={"…:thing-type/" + selected.type} /> },
                  { label: "Vendor", value: <Link href="#/types">{selected.vendor}</Link> },
                  { label: "Model", value: isCard ? "NC-2" : selected.parts },
                  { label: "Part numbers", value: selected.parts },
                  { label: "Things of this type", value: <Link href="#/thing">{selected.things}</Link> },
                  { label: "Weight", value: selected.weight.toFixed(2) + " kg" },
                  { label: "Burstable", value: "No. Does not stretch." },
                  { label: "Hibernation support", value: <StatusIndicator type="success">Supported (drawer)</StatusIndicator> },
                  { label: "Deletion", value: selected.things > 0 ? <StatusIndicator type="warning">Blocked: {selected.things} in the inventory</StatusIndicator> : <StatusIndicator type="info">Allowed</StatusIndicator> },
                  { label: "Manuals", value: isCard ? <Link href="#/types">nc2-quick-start.pdf</Link> : "None" },
                ]}
              />
            ),
          },
          {
            id: "things",
            label: "Things (" + selected.things + ")",
            content: isCard ? (
              <SpaceBetween size="xs">
                {things.map(([tag, serial]) => (
                  <Box key={tag}>
                    <Link href="#/thing">itm-{tag}</Link> · {serial}
                  </Box>
                ))}
              </SpaceBetween>
            ) : (
              <Box>{selected.things} of {selected.name}</Box>
            ),
          },
          { id: "manuals", label: "Manuals (" + (isCard ? 1 : 0) + ")", content: <Button iconName="upload">Add a manual</Button> },
          { id: "photo", label: "Photo", content: <Button iconName="upload">Add a photo</Button> },
        ]}
      />
    </SplitPanel>
  );

  return (
    <Shell
      service={nav}
      active="#/types"
      crumbs={["Thing types"]}
      splitPanel={panel}
      splitPanelSize={250}
      navigationClosed
      contentType="table"
    >
      <Table
        {...collectionProps}
        variant="full-page"
        stickyHeader
        resizableColumns
        stripedRows={false}
        contentDensity="compact"
        selectionType="single"
        trackBy="type"
        items={items}
        stickyColumns={{ first: 1 }}
        columnDefinitions={columns}
        ariaLabels={{ selectionGroupLabel: "Thing types", itemSelectionLabel: (_, r) => r.type }}
        header={
          <Header
            variant="awsui-h1-sticky"
            counter={"(" + filteredItemsCount + "/" + rows.length + ")"}
            info={<Link variant="info">Info</Link>}
            description="Last updated less than a minute ago"
            actions={
              <SpaceBetween direction="horizontal" size="xs">
                <Button iconName="refresh" ariaLabel="Refresh" />
                <ButtonDropdown
                  items={[
                    { id: "edit", text: "Edit type" },
                    { id: "things", text: "View things" },
                    { id: "manual", text: "Add a manual" },
                    { id: "delete", text: "Delete type", disabled: selected.things > 0 },
                  ]}
                >
                  Actions
                </ButtonDropdown>
                <Button variant="primary">Add a type</Button>
              </SpaceBetween>
            }
          >
            Thing types
          </Header>
        }
        filter={
          <PropertyFilter
            {...propertyFilterProps}
            filteringPlaceholder="Find thing types by attribute, vendor or part number"
            filteringAriaLabel="Filter thing types"
            countText={filteredItemsCount + " matches"}
            i18nStrings={{
              operationAndText: "and",
              operationOrText: "or",
              operatorEqualsText: "Equals",
              operatorDoesNotEqualText: "Does not equal",
              operatorContainsText: "Contains",
              operatorDoesNotContainText: "Does not contain",
              clearFiltersText: "Clear filters",
              applyActionText: "Apply",
              cancelActionText: "Cancel",
              editTokenHeader: "Edit filter",
              propertyText: "Property",
              operatorText: "Operator",
              valueText: "Value",
              allPropertiesLabel: "All properties",
              groupPropertiesText: "Properties",
              groupValuesText: "Values",
              operatorsText: "Operators",
              removeTokenButtonAriaLabel: () => "Remove filter",
              enteredTextLabel: (text) => "Use: " + text,
            }}
          />
        }
        pagination={<Pagination {...paginationProps} />}
        preferences={<CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" preferences={preferences} />}
        empty={<Badge>No types</Badge>}
      />
    </Shell>
  );
}
