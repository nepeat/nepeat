import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ButtonDropdown from "@cloudscape-design/components/button-dropdown";
import Checkbox from "@cloudscape-design/components/checkbox";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import Container from "@cloudscape-design/components/container";
import CopyToClipboard from "@cloudscape-design/components/copy-to-clipboard";
import ExpandableSection from "@cloudscape-design/components/expandable-section";
import Header from "@cloudscape-design/components/header";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import PropertyFilter, { type PropertyFilterProps } from "@cloudscape-design/components/property-filter";
import Select from "@cloudscape-design/components/select";
import SpaceBetween from "@cloudscape-design/components/space-between";
import SplitPanel from "@cloudscape-design/components/split-panel";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import Tabs from "@cloudscape-design/components/tabs";
import { useState } from "react";
import { services } from "../nav";
import type { BinColor, OurIcon } from "../ours/icons";
import { Name } from "../parts";
import { Shell } from "../Shell";
import css from "./Find.module.css";

type Kind = "etc:thing" | "s3:bin" | "vph:place";
type Status = "Stored" | "Unverified" | "Past best-by" | "Not reported";

interface Row {
  id: string;
  name: string;
  kind: Kind;
  zone: string;
  status: Status;
  icon: OurIcon;
  color?: BinColor;
  where: string;
  qty: string;
  seen: string;
  serial?: string;
}

const row = (id: string, name: string, icon: OurIcon, zone: string, status: Status, where: string, qty: string, seen: string, extra: Partial<Row> = {}): Row => ({
  id,
  name,
  icon,
  zone,
  status,
  where,
  qty,
  seen,
  kind: id.startsWith("itm") ? "etc:thing" : id.startsWith("bin") ? "s3:bin" : "vph:place",
  ...extra,
});

const basement = "us-house-1a";
const kitchen = "us-house-1c";
const car = "us-house-1-car-1";
const shelf = "Storage rack › U5 Bottom shelf";
const soup = "Pantry shelf › Soup tote";
const card = (tag: string, n: number) => row("itm-" + tag, "Network card", "asset", basement, "Stored", shelf, "1", "4 days ago", { serial: "NC2-000" + n });

const rows: Row[] = [
  row("itm-7k454j", "Cat food, salmon", "consumable", kitchen, "Stored", "Kitchen › Pantry shelf", "18 left", "2 months ago"),
  row("itm-9u95zc", "Tomato soup, can", "food", kitchen, "Past best-by", soup, "6 left", "2 minutes ago"),
  row("itm-n5xasr", "Lentil soup, can", "food", kitchen, "Stored", soup, "3 left", "2 minutes ago"),
  row("bin-jk6nr5", "Cable tote", "bin", basement, "Not reported", "Storage rack › U20 Middle shelf", "3 inside", "10 days ago", { color: "blue" }),
  row("itm-mzs67n", "Ethernet cable, 10 m", "asset", basement, "Unverified", "Cable tote", "1", "last month"),
  row("itm-nc8q9w", "HDMI cable, 2 m", "asset", basement, "Stored", "Cable tote", "1", "20 days ago"),
  row("bin-9uvyah", "Camp kitchen", "bin", basement, "Not reported", "Metal rack 2 › Level 2", "0 inside", "1 minute ago", { color: "gray" }),
  row("itm-39gfe4", "Camping stove", "asset", basement, "Stored", "Metal rack 2 › Level 4", "1", "2 months ago"),
  row("loc-ch9fr9", "Car", "location", car, "Not reported", "On its own", "2 inside", "4 months ago"),
  row("itm-85nf37", "Jumper cables", "asset", car, "Stored", "Car › Roadside tote", "1", "2 months ago"),
  card("uha6k5", 1),
  card("9tsdsj", 2),
  card("q2n77x", 3),
  row("bin-tumq9y", "Paint cans", "bin", basement, "Not reported", "Metal rack 1 › Level 1", "0 inside", "4 months ago"),
  row("loc-cax9sn", "Level 4", "level", basement, "Not reported", "Level 4 › Tower", "0 inside", "3 months ago"),
];

const arn = (r: Row) =>
  r.kind === "s3:bin"
    ? "arn:aws:s3:::" + r.name.toLowerCase().replaceAll(" ", "-")
    : "arn:aws:" + r.kind.split(":")[0] + ":us-house-1:123456789012:" + r.kind.split(":")[1] + "/" + r.id;

const indicator = { Stored: "success", Unverified: "warning", "Past best-by": "error", "Not reported": "stopped" } as const;

const facets = [
  { key: "kind", label: "Resource type" },
  { key: "zone", label: "Region or Zone" },
  { key: "status", label: "Status" },
] as const;

const filteringProperties: PropertyFilterProps.FilteringProperty[] = [
  { key: "kind", propertyLabel: "Resource type", groupValuesLabel: "Resource types", operators: ["=", "!="] },
  { key: "zone", propertyLabel: "Region or Zone", groupValuesLabel: "Zones", operators: ["=", "!="] },
  { key: "status", propertyLabel: "Status", groupValuesLabel: "Statuses", operators: ["=", "!="] },
];

const i18nStrings: PropertyFilterProps.I18nStrings = {
  filteringAriaLabel: "Query",
  filteringPlaceholder: "Name, serial, tag or bin code",
  groupValuesText: "Values",
  groupPropertiesText: "Properties",
  operatorsText: "Operators",
  operationAndText: "and",
  operationOrText: "or",
  clearFiltersText: "Clear query",
  applyActionText: "Apply",
  cancelActionText: "Cancel",
  editTokenHeader: "Edit filter",
  propertyText: "Property",
  operatorText: "Operator",
  valueText: "Value",
  allPropertiesLabel: "All properties",
  operatorEqualsText: "Equals",
  operatorDoesNotEqualText: "Does not equal",
  operatorContainsText: "Contains",
  enteredTextLabel: (value) => "Use: " + value,
  removeTokenButtonAriaLabel: (token) => "Remove " + token.value,
};

const text = (r: Row) => (r.name + " " + r.id + " " + (r.serial ?? "") + " " + r.where).toLowerCase();

const matches = (r: Row, token: PropertyFilterProps.Token) => {
  if (!token.propertyKey) return text(r).includes(String(token.value).toLowerCase());
  const equal = r[token.propertyKey as "kind" | "zone" | "status"] === token.value;
  return token.operator === "!=" ? !equal : equal;
};

export default function Find() {
  const [query, setQuery] = useState<PropertyFilterProps.Query>({
    operation: "and",
    tokens: [
      { value: "ca", operator: ":" },
      { propertyKey: "status", value: "Sold, given away or thrown out", operator: "!=" },
    ],
  });
  const [selected, setSelected] = useState<Row[]>([rows[0]]);
  const items = rows.filter((r) => query.tokens.every((t) => matches(r, t)));
  const one = selected[0];
  const stock = one?.qty.endsWith("left");

  const toggle = (key: string, value: string, checked: boolean) =>
    setQuery({
      ...query,
      tokens: checked
        ? [...query.tokens.filter((t) => t.propertyKey !== key || t.operator !== "="), { propertyKey: key, operator: "=", value }]
        : query.tokens.filter((t) => !(t.propertyKey === key && t.value === value)),
    });

  const panel = one && (
    <SplitPanel
      header={one.name + " (" + one.id + ")"}
      hidePreferencesButton
      i18nStrings={{ openButtonAriaLabel: "Open panel", closeButtonAriaLabel: "Close panel", resizeHandleAriaLabel: "Resize panel" }}
    >
      <Tabs
        tabs={[
          {
            id: "details",
            label: "Details",
            content: (
              <KeyValuePairs
                columns={5}
                items={[
                  { label: "Location", value: <Link href="#/places">{one.where}</Link> },
                  { label: "Quantity", value: one.qty },
                  { label: "Last seen", value: one.seen },
                  { label: "Status", value: <StatusIndicator type={indicator[one.status]}>{one.status}</StatusIndicator> },
                  { label: "Serial", value: one.serial ?? "–" },
                ]}
              />
            ),
          },
          { id: "tags", label: "Tags (0)", content: <Box>No tags</Box> },
          { id: "activity", label: "Activity (1)", content: <Box>Last seen {one.seen} by demo</Box> },
        ]}
      />
    </SplitPanel>
  );

  return (
    <Shell service={services.explorer} active="#/find" crumbs={["Resource search"]} navigationClosed splitPanel={panel} splitPanelSize={188} contentType="table">
      <SpaceBetween size="s">
        <Header
          variant="h1"
          info={<Link variant="info">Info</Link>}
          actions={
            <SpaceBetween direction="horizontal" size="xs">
              <Box color="text-body-secondary" padding={{ top: "xxs" }}>Last updated less than a minute ago</Box>
              <Button iconName="refresh" ariaLabel="Refresh" />
              <Button iconName="download">Export to CSV</Button>
              <ButtonDropdown
                disabled={!one}
                items={[
                  { id: "pick", text: "Add to pick list" },
                  { id: "move", text: "Move" },
                  { id: "print", text: "Print label" },
                  { id: "edit", text: "Manage tags" },
                ]}
              >
                Actions
              </ButtonDropdown>
              <Button disabled={!stock}>Take</Button>
              <Button variant="primary" disabled={!stock} href="#/stow">
                Stow
              </Button>
            </SpaceBetween>
          }
        >
          Resource search
        </Header>
        <div className={css.layout}>
          <Container header={<Header variant="h2">Facets</Header>}>
            <SpaceBetween size="s">
              <div>
                <Box variant="awsui-key-label">View</Box>
                <Select selectedOption={{ value: "default", label: "default-view" }} options={[{ value: "default", label: "default-view" }]} ariaLabel="View" />
              </div>
              {facets.map(({ key, label }) => (
                <ExpandableSection key={key} defaultExpanded headerText={label}>
                  {[...new Set(rows.map((r) => r[key]))].map((value) => (
                    <Checkbox
                      key={value}
                      checked={query.tokens.some((t) => t.propertyKey === key && t.operator === "=" && t.value === value)}
                      onChange={({ detail }) => toggle(key, value, detail.checked)}
                    >
                      {value} <Box variant="span" color="text-body-secondary">({items.filter((r) => r[key] === value).length})</Box>
                    </Checkbox>
                  ))}
                </ExpandableSection>
              ))}
              <ExpandableSection headerText="Application">
                <Box>No applications</Box>
              </ExpandableSection>
              <ExpandableSection headerText="Tag key">
                <Box>No tags</Box>
              </ExpandableSection>
            </SpaceBetween>
          </Container>
          <Table
            items={items}
            trackBy="id"
            selectionType="single"
            selectedItems={selected}
            onSelectionChange={({ detail }) => setSelected(detail.selectedItems)}
            onRowClick={({ detail }) => setSelected([detail.item])}
            contentDensity="compact"
            resizableColumns
            ariaLabels={{ selectionGroupLabel: "Resource selection", itemSelectionLabel: (_, r) => r.name, tableLabel: "Resources" }}
            header={
              <Header variant="h2" counter={"(" + items.length + ")"}>
                Resources
              </Header>
            }
            filter={
              <PropertyFilter
                query={query}
                onChange={({ detail }) => setQuery(detail)}
                filteringProperties={filteringProperties}
                filteringOptions={facets.flatMap(({ key }) => [...new Set(rows.map((r) => r[key]))].map((value) => ({ propertyKey: key, value })))}
                i18nStrings={i18nStrings}
                countText={items.length + " matches"}
                expandToViewport
              />
            }
            pagination={<Pagination currentPageIndex={1} pagesCount={1} />}
            preferences={<CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" />}
            columnDefinitions={[
              {
                id: "id",
                header: "Identifier",
                width: 160,
                cell: (r) => (
                  <>
                    <Link href={r.kind === "s3:bin" ? "#/bin" : r.kind === "vph:place" ? "#/places" : "#/thing"}>{r.id}</Link>{" "}
                    <CopyToClipboard variant="inline" textToCopy={r.id} textToDisplay="" copyButtonAriaLabel={"Copy " + r.id} copySuccessText="Identifier copied" copyErrorText="Not copied" />
                  </>
                ),
              },
              { id: "name", header: "Name", width: 215, cell: (r) => <Name name={r.name} icon={r.icon} color={r.color} /> },
              { id: "kind", header: "Resource type", width: 155, cell: (r) => r.kind },
              { id: "zone", header: "Region or Zone", width: 145, cell: (r) => r.zone },
              { id: "status", header: "Status", width: 140, cell: (r) => <StatusIndicator type={indicator[r.status]}>{r.status}</StatusIndicator> },
              {
                id: "arn",
                header: "ARN",
                minWidth: 420,
                cell: (r) => <CopyToClipboard variant="inline" textToCopy={arn(r)} textToDisplay={arn(r)} copyButtonAriaLabel="Copy ARN" copySuccessText="ARN copied" copyErrorText="Not copied" />,
              },
            ]}
          />
        </div>
      </SpaceBetween>
    </Shell>
  );
}
