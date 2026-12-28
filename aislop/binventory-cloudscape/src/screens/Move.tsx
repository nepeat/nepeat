import { useCollection } from "@cloudscape-design/collection-hooks";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ButtonDropdown from "@cloudscape-design/components/button-dropdown";
import Container from "@cloudscape-design/components/container";
import ContentLayout from "@cloudscape-design/components/content-layout";
import CopyToClipboard from "@cloudscape-design/components/copy-to-clipboard";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import PropertyFilter from "@cloudscape-design/components/property-filter";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator, { type StatusIndicatorProps } from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import { services } from "../nav";
import { Name } from "../parts";
import { Shell } from "../Shell";

interface Check {
  name: string;
  category: string;
  result: "Failed" | "Warning" | "Passed";
  message: string;
}

const checks: Check[] = [
  { name: "replication-instance-free-hands", category: "Capacity", result: "Failed", message: "0 of 2 hands are available on demo. Hand 1: coffee. Hand 2: phone." },
  { name: "contents-last-counted", category: "Data integrity", result: "Warning", message: "Winter gear has never been counted. The row count is as declared." },
  { name: "footwear-required-during-load", category: "Dependencies", result: "Warning", message: "Snow boots are in scope. It is December. Retain access during migration." },
  { name: "lid-state", category: "Data integrity", result: "Warning", message: "Lid state cannot be determined. No sensor is installed." },
  { name: "source-endpoint-reachable", category: "Connectivity", result: "Passed", message: "The Garage door responded." },
  { name: "target-not-inside-source", category: "Topology", result: "Passed", message: "Level 1 is not inside Winter gear." },
  { name: "no-open-loan", category: "Ownership", result: "Passed", message: "Winter gear is not lent to anyone." },
  { name: "bin-is-portable", category: "Compatibility", result: "Passed", message: "Winter gear is marked Portable." },
  { name: "doorway-compatibility", category: "Connectivity", result: "Passed", message: "The bin fits the basement stairs in one orientation." },
  { name: "target-level-capacity", category: "Capacity", result: "Passed", message: "Level 1 has room for one more bin." },
];

const resultType: Record<Check["result"], StatusIndicatorProps.Type> = { Failed: "error", Warning: "warning", Passed: "success" };

const Arn = ({ value }: { value: string }) => (
  <CopyToClipboard variant="inline" textToCopy={value} textToDisplay={value.replace("123456789012", "…")} copyButtonAriaLabel="Copy ARN" copySuccessText="ARN copied" copyErrorText="ARN failed to copy" />
);

const tableStats = [
  { schema: "Garage", name: "Winter gear", tag: "q3rqhd", rows: "1", state: "Before load", validation: "Not enabled", note: "Container. Color: green." },
  { schema: "Winter gear", name: "Snow boots", tag: "xx6rxs", rows: "1", state: "Before load", validation: "Pending records", note: "1 row, 2 boots. Right boot not validated." },
];

export default function Move() {
  const { items, collectionProps, propertyFilterProps, filteredItemsCount } = useCollection(checks, {
    propertyFiltering: {
      filteringProperties: [
        { key: "result", propertyLabel: "Result", groupValuesLabel: "Result values", operators: ["=", "!="] },
        { key: "category", propertyLabel: "Category", groupValuesLabel: "Category values", operators: ["=", "!="] },
      ],
      defaultQuery: { operation: "and", tokens: [{ propertyKey: "result", operator: "!=", value: "Not applicable" }] },
    },
    sorting: {},
  });

  return (
    <Shell service={services.hms} active="#/move" crumbs={["Tasks", "wintergear-garage-to-basement"]} help={{ header: "Migration tasks", body: <p>A task moves one bin or thing, with its contents, from its current place to a new one, or lets it stand on its own.</p> }}>
      <ContentLayout
        header={
          <Header
            variant="h1"
            info={<Link variant="info">Info</Link>}
            actions={
              <SpaceBetween direction="horizontal" size="xs">
                <Button iconName="refresh" ariaLabel="Refresh" />
                <ButtonDropdown
                  items={[
                    { id: "other", text: "Move something else" },
                    { id: "alone", text: "Let it stand on its own" },
                    { id: "camera", text: "Scan destination code with camera" },
                    { id: "undo", text: "Undo last move", disabled: true },
                    { id: "delete", text: "Delete task" },
                  ]}
                >
                  Actions
                </ButtonDropdown>
                <Button variant="primary">Start migration task</Button>
              </SpaceBetween>
            }
            description="Last updated less than a minute ago"
          >
            wintergear-garage-to-basement
          </Header>
        }
      >
        <SpaceBetween size="s">
          <Grid gridDefinition={[{ colspan: 4 }, { colspan: 4 }, { colspan: 4 }]}>
            <Container fitHeight header={<Header variant="h2">Source endpoint</Header>}>
              <KeyValuePairs
                columns={2}
                items={[
                  { label: "Place", value: <Name name="Garage" tag="r4nv4x" icon="location" href="#/places" /> },
                  { label: "Availability Zone", value: "us-house-1b (Garage)" },
                  { label: "Selected object", value: <Name name="Winter gear" tag="q3rqhd" icon="bin" color="green" href="#/bin" /> },
                  { label: "Connection", value: <StatusIndicator>Successful</StatusIndicator> },
                ]}
              />
              <Arn value="arn:aws:etc:us-house-1:123456789012:place/loc-r4nv4x" />
            </Container>
            <Container fitHeight header={<Header variant="h2" actions={<Button iconName="search">Change</Button>}>Target endpoint</Header>}>
              <KeyValuePairs
                columns={2}
                items={[
                  { label: "Place", value: <Name name="Level 1" tag="b36rn4" icon="shelf" href="#/shelf" /> },
                  { label: "Availability Zone", value: "us-house-1a (Basement)" },
                  { label: "Rack", value: <Name name="Metal rack 2" tag="74ub9a" icon="shelf" href="#/shelf" /> },
                  { label: "Connection", value: <StatusIndicator>Successful</StatusIndicator> },
                ]}
              />
              <Arn value="arn:aws:etc:us-house-1:123456789012:place/loc-b36rn4" />
            </Container>
            <Container fitHeight header={<Header variant="h2">Task settings</Header>}>
              <KeyValuePairs
                columns={2}
                items={[
                  { label: "Status", value: <StatusIndicator type="pending">Ready</StatusIndicator> },
                  { label: "Migration type", value: "Full load (carry)" },
                  { label: "Replication instance", value: "demo (2 hands)" },
                  { label: "Ongoing replication", value: "Disabled. One bin exists." },
                  { label: "Target preparation", value: "Do nothing" },
                  { label: "Stop task mode", value: "After full load, then coffee" },
                ]}
              />
            </Container>
          </Grid>
          <Table
            variant="container"
            contentDensity="compact"
            resizableColumns
            items={tableStats}
            header={<Header variant="h2" counter="(2)" description="Everything inside the bin goes with it">Table statistics</Header>}
            columnDefinitions={[
              { id: "schema", header: "Schema name", width: 130, cell: (r) => r.schema },
              { id: "table", header: "Table name", width: 220, cell: (r) => <Name name={r.name} tag={r.tag} icon={r.name === "Winter gear" ? "bin" : "asset"} color={r.name === "Winter gear" ? "green" : undefined} /> },
              { id: "state", header: "Load state", width: 140, cell: (r) => <StatusIndicator type="pending">{r.state}</StatusIndicator> },
              { id: "rows", header: "Full load rows", width: 130, cell: (r) => r.rows },
              { id: "carried", header: "Rows carried", width: 145, cell: () => "0" },
              { id: "validation", header: "Validation state", width: 160, cell: (r) => r.validation },
              { id: "note", header: "Note", width: 310, cell: (r) => r.note },
            ]}
          />
          <Table
            {...collectionProps}
            variant="container"
            contentDensity="compact"
            resizableColumns
            wrapLines
            items={items}
            header={
              <Header
                variant="h2"
                counter="(10)"
                info={<Link variant="info">Info</Link>}
                description={
                  <SpaceBetween direction="horizontal" size="l">
                    <StatusIndicator type="error">1 failed</StatusIndicator>
                    <StatusIndicator type="warning">3 warnings</StatusIndicator>
                    <StatusIndicator>6 passed</StatusIndicator>
                    <Box variant="small">Run 2026-12-28 05:14 by demo</Box>
                  </SpaceBetween>
                }
                actions={<Button>Run assessment again</Button>}
              >
                Premigration assessment results
              </Header>
            }
            filter={
              <PropertyFilter
                {...propertyFilterProps}
                countText={`${filteredItemsCount} matches`}
                filteringPlaceholder="Filter assessments by property or value"
                i18nStrings={{
                  operatorsText: "Operators",
                  operationAndText: "and",
                  operationOrText: "or",
                  clearFiltersText: "Clear filters",
                  applyActionText: "Apply",
                  cancelActionText: "Cancel",
                  propertyText: "Property",
                  operatorText: "Operator",
                  valueText: "Value",
                  allPropertiesLabel: "All properties",
                  groupPropertiesText: "Properties",
                  groupValuesText: "Values",
                  operatorEqualsText: "Equals",
                  operatorDoesNotEqualText: "Does not equal",
                  dismissAriaLabel: "Dismiss",
                  removeTokenButtonAriaLabel: (t) => `Remove ${t.propertyLabel} ${t.value}`,
                  enteredTextLabel: (t) => `Use: "${t}"`,
                }}
              />
            }
            columnDefinitions={[
              { id: "name", header: "Individual assessment", width: 340, sortingField: "name", cell: (c) => <Link>{c.name}</Link> },
              { id: "result", header: "Result", width: 130, sortingField: "result", cell: (c) => <StatusIndicator type={resultType[c.result]}>{c.result}</StatusIndicator> },
              { id: "category", header: "Category", width: 170, sortingField: "category", cell: (c) => c.category },
              { id: "message", header: "Result message", width: 620, cell: (c) => c.message },
            ]}
          />
        </SpaceBetween>
      </ContentLayout>
    </Shell>
  );
}
