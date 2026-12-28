import { useCollection } from "@cloudscape-design/collection-hooks";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ButtonDropdown from "@cloudscape-design/components/button-dropdown";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import ColumnLayout from "@cloudscape-design/components/column-layout";
import CopyToClipboard from "@cloudscape-design/components/copy-to-clipboard";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import Input from "@cloudscape-design/components/input";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import PropertyFilter from "@cloudscape-design/components/property-filter";
import SpaceBetween from "@cloudscape-design/components/space-between";
import SplitPanel from "@cloudscape-design/components/split-panel";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import Tabs from "@cloudscape-design/components/tabs";
import { useState } from "react";
import { AppIcon, Name } from "../parts";
import type { BinColor, OurIcon } from "../ours/icons";
import { services } from "../nav";
import { Shell } from "../Shell";
import css from "./Count.module.css";

interface Resource {
  name: string;
  id: string;
  type: string;
  icon: OurIcon;
  color?: BinColor;
  where: string;
  qty: number;
  compliance: "NONCOMPLIANT" | "COMPLIANT" | "INSUFFICIENT_DATA";
  evaluated: string;
  note?: string;
}

const resource = (name: string, tag: string, icon: OurIcon, where: string, qty: number, more: Partial<Resource> = {}): Resource => ({
  name,
  id: `${icon === "bin" ? "bin" : "loc"}-${tag}`,
  type: icon === "bin" ? "Household::Storage::Bin" : icon === "level" ? "Household::Storage::Level" : "Household::Storage::Location",
  icon,
  where,
  qty,
  compliance: "INSUFFICIENT_DATA",
  evaluated: "Never",
  ...more,
});

const resources: Resource[] = [
  resource("Cable tote", "jk6nr5", "bin", "U20 Middle shelf", 3, { color: "blue", compliance: "NONCOMPLIANT", evaluated: "December 28, 2026, 05:14", note: "1 resource not found" }),
  resource("Middle shelf", "kned5c", "bin", "Storage rack", 2, { compliance: "COMPLIANT", evaluated: "December 18, 2026, 19:02" }),
  resource("Workbench drawer", "6c3w98", "bin", "House › Garage", 2, { compliance: "COMPLIANT", evaluated: "November 2026" }),
  resource("Garage", "r4nv4x", "location", "House", 4),
  resource("Car", "ch9fr9", "location", "On its own (Local Zone)", 2),
  resource("Bottom shelf", "r8c92k", "bin", "Storage rack", 4),
  resource("Pantry shelf", "r58epn", "bin", "House › Kitchen", 2),
  resource("Hardware tote", "cjzk62", "bin", "U20 Middle shelf", 2, { color: "gray" }),
  resource("Winter gear", "q3rqhd", "bin", "House › Garage", 1, { color: "green" }),
  resource("Adapter pouch", "mx5yuk", "bin", "Cable tote", 1),
  resource("Roadside tote", "hsc85s", "bin", "Car", 2, { color: "red" }),
  resource("Brushes and rollers", "qn6m7y", "bin", "Metal rack 1 › Level 2", 1, { color: "yellow" }),
  resource("Level 4", "c3pswv", "level", "Metal rack 2", 2),
  resource("Level 3", "m59dmg", "level", "Metal rack 2", 2),
  resource("Level 2", "r9rdnd", "level", "Metal rack 1", 2),
  resource("Level 2", "87gbmm", "level", "Metal rack 2", 2),
  resource("Level 1", "b36rn4", "level", "Metal rack 2", 2),
  resource("Level 10", "d7ycy2", "level", "Tower › Level 4", 1),
  resource("Level 5", "bzvxa2", "level", "Tower › Level 4", 1),
  resource("Soup tote", "p66mv5", "bin", "Kitchen › Pantry shelf", 2, { color: "red", note: "1 past date" }),
  resource("Rain ponchos", "kat2vz", "bin", "Level 3", 1, { color: "yellow" }),
  resource("Lanterns", "gu6q26", "bin", "Level 2", 1, { color: "red" }),
];

const compliance = {
  NONCOMPLIANT: <StatusIndicator type="error">Noncompliant</StatusIndicator>,
  COMPLIANT: <StatusIndicator type="success">Compliant</StatusIndicator>,
  INSUFFICIENT_DATA: <StatusIndicator type="pending">Insufficient data</StatusIndicator>,
};

const i18n = {
  filteringAriaLabel: "Find resources",
  filteringPlaceholder: "Find resources by property or value",
  dismissAriaLabel: "Dismiss",
  clearAriaLabel: "Clear",
  groupValuesText: "Values",
  groupPropertiesText: "Properties",
  operatorsText: "Operators",
  operationAndText: "and",
  operationOrText: "or",
  operatorContainsText: "Contains",
  operatorDoesNotContainText: "Does not contain",
  operatorEqualsText: "Equals",
  operatorDoesNotEqualText: "Does not equal",
  editTokenHeader: "Edit filter",
  propertyText: "Property",
  operatorText: "Operator",
  valueText: "Value",
  cancelActionText: "Cancel",
  applyActionText: "Apply",
  allPropertiesLabel: "All properties",
  clearFiltersText: "Clear filters",
  removeTokenButtonAriaLabel: () => "Remove filter",
  enteredTextLabel: (text: string) => `Use: "${text}"`,
};

const contents = [
  { id: "itm-nc8q9w", name: "HDMI cable, 2 m", icon: "asset" as OurIcon, expected: 1, actual: 1 },
  { id: "itm-mzs67n", name: "Ethernet cable, 10 m", icon: "asset" as OurIcon, expected: 1, actual: 0 },
  { id: "bin-mx5yuk", name: "Adapter pouch", icon: "bin" as OurIcon, expected: 1, actual: 1 },
];

const expected = ['{', '  "BinId": "bin-jk6nr5",', '  "Contents": [', '    "itm-nc8q9w",', '    "itm-mzs67n",', '    "bin-mx5yuk"', '  ],', '  "ItemCount": 3', '}'];
const actual = ['{', '  "BinId": "bin-jk6nr5",', '  "Contents": [', '    "itm-nc8q9w",', '', '    "bin-mx5yuk"', '  ],', '  "ItemCount": 2', '}'];
const changed: Record<number, "removed" | "edited"> = { 4: "removed", 7: "edited" };

const Code = ({ title, lines, side }: { title: string; lines: string[]; side: "expected" | "actual" }) => (
  <div className={css.pane}>
    <div className={css.paneTitle}>{title}</div>
    {lines.map((line, i) => (
      <div key={i} className={`${css.line} ${changed[i] ? css[side === "expected" ? "removed" : changed[i] === "removed" ? "missing" : "added"] : ""}`}>
        <span>{i + 1}</span>
        <code>{line || " "}</code>
      </div>
    ))}
  </div>
);

function Drift() {
  const [code, setCode] = useState("");
  return (
    <SpaceBetween size="s">
      <ColumnLayout columns={5} variant="text-grid">
        {[
          ["Compliance", compliance.NONCOMPLIANT],
          ["Drift status", <StatusIndicator type="warning">Drifted (1 of 3)</StatusIndicator>],
          ["Rule", <Link href="#/count">bin-contents-match-record</Link>],
          ["Remediation", "Manual. Somebody looks behind the rack."],
          [
            "Resource ARN",
            <CopyToClipboard variant="inline" textToCopy="arn:aws:s3:::cable-tote" textToDisplay="arn:aws:s3:::cable-tote" copyButtonAriaLabel="Copy ARN" copySuccessText="ARN copied" copyErrorText="Copy failed" />,
          ],
        ].map(([label, value], i) => (
          <div key={i}>
            <Box variant="awsui-key-label">{label}</Box>
            <div>{value}</div>
          </div>
        ))}
      </ColumnLayout>
      <Grid gridDefinition={[{ colspan: 7 }, { colspan: 5 }]}>
        <Table
          items={contents}
          trackBy="id"
          variant="embedded"
          resizableColumns
          header={
            <Header
              variant="h3"
              counter="(3)"
              actions={
                <SpaceBetween direction="horizontal" size="xs">
                  <Input ariaLabel="Code or name of what is here" placeholder="Code or name" value={code} onChange={({ detail }) => setCode(detail.value)} />
                  <Button>Record observation</Button>
                  <Button iconSvg={<AppIcon name="scan" />}>Scan</Button>
                </SpaceBetween>
              }
            >
              Resource drift status
            </Header>
          }
          columnDefinitions={[
            { id: "name", header: "Logical ID", width: 210, cell: (c) => <Name name={c.name} icon={c.icon} /> },
            {
              id: "id",
              header: "Physical ID",
              width: 150,
              cell: (c) => <CopyToClipboard variant="inline" textToCopy={c.id} textToDisplay={c.id} copyButtonAriaLabel="Copy ID" copySuccessText="ID copied" copyErrorText="Copy failed" />,
            },
            { id: "expected", header: "Expected", width: 100, cell: (c) => c.expected },
            { id: "actual", header: "Actual", width: 90, cell: (c) => (c.actual ? c.actual : <Box color="text-status-error" fontWeight="bold">0</Box>) },
            {
              id: "drift",
              header: "Drift status",
              minWidth: 130,
              cell: (c) => (c.actual ? <StatusIndicator>In sync</StatusIndicator> : <StatusIndicator type="error">Not found</StatusIndicator>),
            },
          ]}
          footer={<Box variant="small">itm-mzs67n last observed 20 days ago in bin-jk6nr5. Status changed from Verified to Unverified. Nested bin bin-mx5yuk was not opened.</Box>}
        />
        <div className={css.diff}>
          <Code title="Expected" lines={expected} side="expected" />
          <Code title="Actual" lines={actual} side="actual" />
        </div>
      </Grid>
    </SpaceBetween>
  );
}

const timeline = [
  { time: "December 28, 2026, 05:14", event: "Rule evaluation", result: compliance.NONCOMPLIANT, detail: "itm-mzs67n expected in bin-jk6nr5. Not observed." },
  { time: "December 28, 2026, 05:12", event: "Count started by demo", result: <StatusIndicator type="info">Recorded</StatusIndicator>, detail: "Lid was on. Lid was removed." },
  { time: "December 28, 2026, 05:12", event: "Configuration item changed", result: <StatusIndicator type="warning">Unverified</StatusIndicator>, detail: "Ethernet cable, 10 m" },
  { time: "December 8, 2026, 18:40", event: "Rule evaluation", result: compliance.COMPLIANT, detail: "3 of 3 observed. Label read without opening the bin." },
];

const Details = () => (
  <SplitPanel header="Cable tote (bin-jk6nr5)" hidePreferencesButton closeBehavior="collapse">
    <Tabs
      tabs={[
        { id: "drift", label: "Drift details", content: <Drift /> },
        {
          id: "timeline",
          label: "Resource timeline (4)",
          content: (
            <Table
              items={timeline}
              variant="embedded"
              columnDefinitions={[
                { id: "time", header: "Time", cell: (e) => e.time },
                { id: "event", header: "Event", cell: (e) => e.event },
                { id: "result", header: "Result", cell: (e) => e.result },
                { id: "detail", header: "Detail", cell: (e) => e.detail },
              ]}
            />
          ),
        },
        {
          id: "rules",
          label: "Rules (1)",
          content: <Box>bin-contents-match-record. Trigger: somebody opens the lid. Frequency: when remembered.</Box>,
        },
      ]}
    />
  </SplitPanel>
);

export default function Count() {
  const { items, collectionProps, propertyFilterProps, paginationProps, filteredItemsCount } = useCollection(resources, {
    propertyFiltering: {
      filteringProperties: [
        { key: "id", propertyLabel: "Resource ID", groupValuesLabel: "Resource IDs", operators: ["=", ":", "!="] },
        { key: "type", propertyLabel: "Resource type", groupValuesLabel: "Resource types", operators: ["=", ":", "!="] },
        { key: "name", propertyLabel: "Name", groupValuesLabel: "Names", operators: [":", "="] },
        { key: "compliance", propertyLabel: "Compliance", groupValuesLabel: "Compliance values", operators: ["=", "!="] },
      ],
      defaultQuery: { operation: "and", tokens: [{ propertyKey: "type", operator: ":", value: "Household::Storage" }] },
    },
    pagination: { pageSize: 20 },
    selection: {},
  });
  return (
    <Shell
      service={services.count}
      active="#/count"
      crumbs={["Bins"]}
      splitPanel={<Details />}
      splitPanelSize={470}
      contentType="table"
      help={{ header: "Bins", body: <p>A bin is compliant when what is in it equals what is recorded in it. Bins that have not been opened report insufficient data.</p> }}
    >
      <Table
        {...collectionProps}
        items={items}
        trackBy="id"
        selectionType="single"
        selectedItems={[resources[0]]}
        ariaLabels={{ selectionGroupLabel: "Bins", itemSelectionLabel: (_, r) => r.name }}
        variant="full-page"
        stickyHeader
        resizableColumns
        header={
          <Header
            variant="awsui-h1-sticky"
            counter={`(${resources.length})`}
            info={<Link variant="info">Info</Link>}
            description="Last updated less than a minute ago · Compliant 2 · Noncompliant 1 · Insufficient data 19"
            actions={
              <SpaceBetween direction="horizontal" size="xs">
                <Button iconName="refresh" ariaLabel="Refresh" />
                <ButtonDropdown items={[{ id: "count", text: "Count this bin" }, { id: "scan", text: "Scan the label (no opening)" }, { id: "history", text: "View history" }]}>Actions</ButtonDropdown>
                <Button>Re-evaluate</Button>
                <Button variant="primary">Remediate</Button>
              </SpaceBetween>
            }
          >
            Bins
          </Header>
        }
        filter={<PropertyFilter {...propertyFilterProps} i18nStrings={i18n} countText={`${filteredItemsCount} matches`} filteringAriaLabel="Find resources" filteringPlaceholder="Find resources by property or value" />}
        pagination={<Pagination {...paginationProps} />}
        preferences={<CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" preferences={{}} />}
        columnDefinitions={[
          { id: "name", header: "Name", width: 210, cell: (r) => <Name name={r.name} icon={r.icon} color={r.color} />, sortingField: "name" },
          {
            id: "id",
            header: "Resource ID",
            width: 160,
            cell: (r) => <CopyToClipboard variant="inline" textToCopy={r.id} textToDisplay={r.id} copyButtonAriaLabel="Copy ID" copySuccessText="ID copied" copyErrorText="Copy failed" />,
          },
          { id: "type", header: "Resource type", width: 250, cell: (r) => r.type },
          { id: "compliance", header: "Compliance", width: 170, cell: (r) => compliance[r.compliance] },
          { id: "evaluated", header: "Last evaluated", width: 210, cell: (r) => r.evaluated },
          { id: "where", header: "Location", width: 200, cell: (r) => <Link href="#/places">{r.where}</Link> },
          { id: "qty", header: "Items", width: 80, minWidth: 80, cell: (r) => r.qty },
          { id: "note", header: "Findings", minWidth: 170, cell: (r) => r.note ?? "-" },
        ]}
      />
    </Shell>
  );
}
