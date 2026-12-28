import { useCollection } from "@cloudscape-design/collection-hooks";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ButtonDropdown from "@cloudscape-design/components/button-dropdown";
import Checkbox from "@cloudscape-design/components/checkbox";
import Container from "@cloudscape-design/components/container";
import ContentLayout from "@cloudscape-design/components/content-layout";
import CopyToClipboard from "@cloudscape-design/components/copy-to-clipboard";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import Input from "@cloudscape-design/components/input";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import ProgressBar from "@cloudscape-design/components/progress-bar";
import PropertyFilter from "@cloudscape-design/components/property-filter";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Steps from "@cloudscape-design/components/steps";
import Table from "@cloudscape-design/components/table";
import { useState } from "react";
import { services } from "../nav";
import { Name } from "../parts";
import { Shell } from "../Shell";

interface Unit {
  no: number;
  tag?: string;
  serial?: string;
  status: "Received" | "Awaiting";
}

const tags = ["uha6k5", "9tsdsj", "q2n77x"];
const units: Unit[] = Array.from({ length: 15 }, (_, i) =>
  i < 3 ? { no: i + 1, tag: tags[i], serial: `NC2-000${i + 1}`, status: "Received" } : { no: i + 1, status: "Awaiting" },
);

const Copy = ({ value, what }: { value: string; what: string }) => (
  <CopyToClipboard variant="inline" textToCopy={value} textToDisplay={value} copyButtonAriaLabel={`Copy ${what}`} copySuccessText="Copied" copyErrorText="Failed to copy" />
);

const step = (header: string, details: string, status: "success" | "in-progress" | "pending") => ({ header, details, status, statusIconAriaLabel: status });

export default function Order() {
  const [code, setCode] = useState("");
  const [print, setPrint] = useState(false);
  const { items, collectionProps, propertyFilterProps, filteredItemsCount } = useCollection(units, {
    propertyFiltering: {
      filteringProperties: [{ key: "status", propertyLabel: "Status", groupValuesLabel: "Status values", operators: ["=", "!="] }],
      defaultQuery: { operation: "and", tokens: [{ propertyKey: "status", operator: "!=", value: "Returned" }] },
    },
    sorting: {},
  });

  return (
    <Shell service={services.parcel} active="#/orders" crumbs={["Jobs", "00-12345-67890"]} help={{ header: "Receiving", body: <p>Scan a serial number or enter it to turn an expected unit into a thing in the house. You can stop at any time and continue later.</p> }}>
      <ContentLayout
        header={
          <Header
            variant="h1"
            info={<Link variant="info">Info</Link>}
            description="Last updated less than a minute ago"
            actions={
              <SpaceBetween direction="horizontal" size="xs">
                <Button iconName="refresh" ariaLabel="Refresh" />
                <ButtonDropdown items={[{ id: "bin", text: "Change receiving bin" }, { id: "photos", text: "Add photos" }, { id: "binlabel", text: "Print bin label", disabled: !print }, { id: "finish", text: "Finish receiving" }]}>Actions</ButtonDropdown>
                <Button variant="primary" onClick={() => setCode("")}>Receive unit</Button>
              </SpaceBetween>
            }
          >
            Job: example-surplus · 00-12345-67890
          </Header>
        }
      >
        <SpaceBetween size="s">
          <Container header={<Header variant="h2" info={<Link variant="info">Info</Link>}>Job status</Header>}>
            <Steps
              orientation="horizontal"
              steps={[
                step("Job created", "May 6, 2025", "success"),
                step("Preparing shipment", "May 7, 2025", "success"),
                step("In transit to you", "May 8, 2025", "success"),
                step("Delivered to you", "May 12, 2025", "success"),
                step("Importing", "3 of 15. Started 4 days ago", "in-progress"),
                step("Completed", "No estimate", "pending"),
              ]}
            />
          </Container>
          <Grid gridDefinition={[{ colspan: 8 }, { colspan: 4 }]}>
            <Table
              {...collectionProps}
              variant="container"
              contentDensity="compact"
              resizableColumns
              items={items}
              trackBy="no"
              header={
                <SpaceBetween size="xs">
                  <Header variant="h2" counter="(3/15)" info={<Link variant="info">Info</Link>} actions={<SpaceBetween direction="horizontal" size="xs"><Button iconName="video-on">Scan with camera</Button><Button iconName="upload">Photos</Button></SpaceBetween>}>
                    Units on this job
                  </Header>
                  <ProgressBar value={20} label="Example NC-2 network card, receiving into U5 Bottom shelf" additionalInfo="3 of 15 received · 12 remaining" />
                  <Grid gridDefinition={[{ colspan: 7 }, { colspan: 5 }]}>
                    <Input ariaLabel="Serial number or bin code" placeholder="Serial number or bin code, then Receive unit" value={code} onChange={({ detail }) => setCode(detail.value)} />
                    <Checkbox checked={print} onChange={({ detail }) => setPrint(detail.checked)}>Print a label for each unit received</Checkbox>
                  </Grid>
                </SpaceBetween>
              }
              filter={
                <PropertyFilter
                  {...propertyFilterProps}
                  countText={`${filteredItemsCount} matches`}
                  filteringPlaceholder="Filter units"
                  i18nStrings={{
                    operationAndText: "and",
                    operationOrText: "or",
                    clearFiltersText: "Clear filters",
                    groupPropertiesText: "Properties",
                    groupValuesText: "Values",
                    operatorsText: "Operators",
                    applyActionText: "Apply",
                    cancelActionText: "Cancel",
                    removeTokenButtonAriaLabel: (t) => `Remove ${t.propertyLabel} ${t.value}`,
                    enteredTextLabel: (t) => `Use: "${t}"`,
                  }}
                />
              }
              columnDefinitions={[
                { id: "no", header: "Unit", width: 70, sortingField: "no", cell: (u) => u.no },
                { id: "thing", header: "Thing", width: 200, cell: (u) => (u.tag ? <Name icon="asset" name="Network card" tag={u.tag} /> : <Box color="text-status-inactive">Not yet a thing</Box>) },
                { id: "status", header: "Status", width: 140, sortingField: "status", cell: (u) => (u.status === "Received" ? <StatusIndicator>Received</StatusIndicator> : <StatusIndicator type="pending">Awaiting unit</StatusIndicator>) },
                { id: "serial", header: "Serial number", width: 135, cell: (u) => (u.serial ? <Copy value={u.serial} what="serial number" /> : "–") },
                { id: "bin", header: "Bin", width: 165, cell: (u) => (u.tag ? <Link href="#/bin">U5 Bottom shelf</Link> : "–") },
                { id: "seen", header: "Last seen", width: 110, cell: (u) => (u.tag ? "4 days ago" : "Never") },
              ]}
            />
            <SpaceBetween size="s">
              <Container header={<Header variant="h2">Job details</Header>}>
                <KeyValuePairs
                  columns={2}
                  items={[
                    { label: "Job type", value: "Import into house" },
                    { label: "Device", value: "1 cardboard box" },
                    { label: "Seller", value: "example-surplus" },
                    { label: "Ordered", value: "May 6, 2025" },
                    { label: "Job ARN", value: <Copy value="arn:aws:parcel:us-house-1:123456789012:job/00-12345-67890" what="ARN" /> },
                    { label: "Receiving into", value: <Name icon="bin" name="Bottom shelf" tag="r8c92k" href="#/bin" /> },
                  ]}
                />
              </Container>
              <Container header={<Header variant="h2">Shipping address</Header>}>
                <Box>Sam Sample</Box>
                <Box>1 Invented Street</Box>
                <Box>Sampletown</Box>
              </Container>
              <Container header={<Header variant="h2" info={<Link variant="info">Info</Link>}>Credentials and manifest</Header>}>
                <SpaceBetween size="s">
                  <KeyValuePairs
                    columns={2}
                    items={[
                      { label: "Unlock code (order number)", value: <Copy value="00-12345-67890" what="order number" /> },
                      { label: "Manifest (receipt)", value: <StatusIndicator>Available</StatusIndicator> },
                    ]}
                  />
                  <Button iconName="download">Get manifest</Button>
                </SpaceBetween>
              </Container>
            </SpaceBetween>
          </Grid>
        </SpaceBetween>
      </ContentLayout>
    </Shell>
  );
}
