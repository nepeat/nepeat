import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ButtonDropdown from "@cloudscape-design/components/button-dropdown";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import Container from "@cloudscape-design/components/container";
import ContentLayout from "@cloudscape-design/components/content-layout";
import CopyToClipboard from "@cloudscape-design/components/copy-to-clipboard";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import PropertyFilter, { type PropertyFilterProps } from "@cloudscape-design/components/property-filter";
import Select, { type SelectProps } from "@cloudscape-design/components/select";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import Tiles from "@cloudscape-design/components/tiles";
import { useState } from "react";
import big0 from "../ours/labels-0.png";
import big1 from "../ours/labels-1.png";
import big2 from "../ours/labels-2.png";
import small0 from "../ours/labels-small-0.png";
import small1 from "../ours/labels-small-1.png";
import small2 from "../ours/labels-small-2.png";
import { Name } from "../parts";
import { services } from "../nav";
import { Shell } from "../Shell";
import type { BinColor, OurIcon } from "../ours/icons";

interface Job {
  name: string;
  id: string;
  icon: OurIcon;
  color?: BinColor;
  small: string;
  big: string;
  kinds: string[];
}

const kinds = ["QR code", "Pole · QR + barcode"];
const jobs: Job[] = [
  { name: "Cable tote", id: "bin-jk6nr5", icon: "bin", color: "blue", small: small0, big: big0, kinds },
  { name: "Tent", id: "bin-qcms6g", icon: "bin", color: "green", small: small1, big: big1, kinds },
  { name: "Tomato soup, can", id: "itm-9u95zc", icon: "food", small: small2, big: big2, kinds: [...kinds, "Item + Soup tote#p66mv5"] },
];

const Id = ({ text }: { text: string }) => (
  <CopyToClipboard variant="inline" textToCopy={text} copyButtonAriaLabel={`Copy ${text}`} copySuccessText="Copied" copyErrorText="Not copied" />
);

const Kind = ({ job }: { job: Job }) => {
  const [kind, setKind] = useState<SelectProps.Option>({ value: job.kinds[0], label: job.kinds[0] });
  return <Select ariaLabel="Label kind" expandToViewport selectedOption={kind} options={job.kinds.map((each) => ({ value: each, label: each }))} onChange={({ detail }) => setKind(detail.selectedOption)} />;
};

const filtering = {
  filteringProperties: ["Job queue", "Job name", "Status"].map((key) => ({ key, propertyLabel: key, groupValuesLabel: `${key} values`, operators: ["=", ":"] as PropertyFilterProps.ComparisonOperator[] })),
  filteringOptions: [{ propertyKey: "Job queue", value: "labels-queue" }],
};

const i18n: PropertyFilterProps.I18nStrings = {
  groupValuesText: "Values",
  groupPropertiesText: "Properties",
  operatorsText: "Operators",
  operationAndText: "and",
  operationOrText: "or",
  operatorEqualsText: "Equals",
  operatorContainsText: "Contains",
  clearFiltersText: "Clear filters",
  applyActionText: "Apply",
  cancelActionText: "Cancel",
  dismissAriaLabel: "Dismiss",
  editTokenHeader: "Edit filter",
  propertyText: "Property",
  operatorText: "Operator",
  valueText: "Value",
  allPropertiesLabel: "All properties",
  enteredTextLabel: (text) => `Use: "${text}"`,
  removeTokenButtonAriaLabel: () => "Remove token",
};

const states = [
  ["SUBMITTED", 0], ["PENDING", 0], ["RUNNABLE", 3], ["STARTING", 0], ["RUNNING", 0], ["SUCCEEDED", 0], ["FAILED", 0],
] as const;

export default function PrintLabels() {
  const [size, setSize] = useState("small");
  const [queue, setQueue] = useState(jobs);
  const [selected, setSelected] = useState(jobs);
  const [query, setQuery] = useState<PropertyFilterProps.Query>({ operation: "and", tokens: [{ propertyKey: "Job queue", operator: "=", value: "labels-queue" }] });
  const count = selected.length;
  return (
    <Shell
      service={services.batch}
      active="#/labels"
      crumbs={["Jobs"]}
      contentType="table"
      flash={[{
        type: "warning",
        header: "Compute environment SignMaker is offline",
        content: "No computer online. Jobs remain in RUNNABLE until one is. Labels will wait.",
        action: <Button href="#/printers">Manage printers</Button>,
      }]}
    >
      <ContentLayout
        header={
          <Header
            variant="h1"
            counter={`(${queue.length})`}
            info={<Link variant="info">Info</Link>}
            actions={
              <SpaceBetween direction="horizontal" size="xs" alignItems="center">
                <Box variant="small">Last updated less than a minute ago</Box>
                <Button iconName="refresh" ariaLabel="Refresh" />
                <ButtonDropdown
                  items={[{ id: "all", text: "Select all" }, { id: "none", text: "Select none" }, { id: "cancel", text: "Cancel jobs" }, { id: "clear", text: "Clear queue" }]}
                  onItemClick={({ detail }) => {
                    if (detail.id === "all") setSelected(queue);
                    if (detail.id === "none") setSelected([]);
                    if (detail.id === "cancel") { setQueue(queue.filter((job) => !selected.includes(job))); setSelected([]); }
                    if (detail.id === "clear") { setQueue([]); setSelected([]); }
                  }}
                >
                  Actions
                </ButtonDropdown>
                <Button variant="primary" disabled={!count}>Send {count} labels</Button>
              </SpaceBetween>
            }
          >
            Jobs
          </Header>
        }
      >
        <SpaceBetween size="s">
          <Grid gridDefinition={[{ colspan: { default: 12, m: 8 } }, { colspan: { default: 12, m: 4 } }]}>
          <Container fitHeight header={<Header variant="h2" description="Job queue labels-queue, past 24 hours">Jobs overview</Header>}>
            <KeyValuePairs
              columns={7}
              minColumnWidth={90}
              items={states.map(([label, value]) => ({ label, value: <Box fontSize="heading-xl" fontWeight="light">{label === "RUNNABLE" ? <Link fontSize="heading-xl" variant="primary">{queue.length}</Link> : value}</Box> }))}
            />
          </Container>
          <Container fitHeight header={<Header variant="h2" actions={<Button iconName="search">Scan or enter IP</Button>}>Compute environment</Header>}>
            <KeyValuePairs
              columns={3}
              minColumnWidth={100}
              items={[
                { label: "Name", value: <Link href="#/printers">SignMaker</Link> },
                { label: "State", value: <StatusIndicator type="stopped">Offline</StatusIndicator> },
                { label: "Type", value: "WebUSB" },
              ]}
            />
          </Container>
          </Grid>
          <Table
            variant="container"
            contentDensity="compact"
            resizableColumns
            trackBy="id"
            selectionType="multi"
            items={queue}
            selectedItems={selected}
            onSelectionChange={({ detail }) => setSelected(detail.selectedItems)}
            ariaLabels={{ selectionGroupLabel: "Jobs", allItemsSelectionLabel: () => "All", itemSelectionLabel: (_, job) => job.name }}
            filter={
              <PropertyFilter
                {...filtering}
                query={query}
                onChange={({ detail }) => setQuery(detail)}
                i18nStrings={i18n}
                filteringPlaceholder="Code or name to label"
                filteringAriaLabel="Code or name to label"
                countText={`${queue.length} matches`}
              />
            }
            pagination={<Pagination currentPageIndex={1} pagesCount={1} />}
            preferences={<CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" />}
            empty={<Box textAlign="center">No jobs</Box>}
            columnDefinitions={[
              { id: "name", header: "Job name", width: 210, cell: (job) => <Name name={job.name} icon={job.icon} color={job.color} href="#/labels" /> },
              { id: "id", header: "Job ID", width: 140, cell: (job) => <Id text={job.id} /> },
              { id: "status", header: "Status", width: 130, cell: () => <StatusIndicator type="pending">RUNNABLE</StatusIndicator> },
              { id: "definition", header: "Label kind", width: 250, cell: (job) => <Kind job={job} /> },
              { id: "reason", header: "Status reason", width: 340, cell: () => "MISCONFIGURATION:NO_COMPUTER_ONLINE" },
              { id: "attempts", header: "Attempts", cell: () => "0 of 1" },
            ]}
          />
          <Grid gridDefinition={[{ colspan: { default: 12, m: 8 } }, { colspan: { default: 12, m: 4 } }]}>
            <SpaceBetween size="s">
              <Container header={<Header variant="h2" counter={`(${queue.length})`} description={`Estimated tape: about ${size === "small" ? "9 cm" : "30 cm"}`}>Job previews</Header>}>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 16 }}>
                  {queue.map((job) => (
                    <SpaceBetween size="xxs" key={job.id}>
                      <img src={size === "small" ? job.small : job.big} alt={job.name} style={{ width: "100%", display: "block", border: "1px solid #424650" }} />
                      <Box variant="small">{job.id} · {size === "small" ? "30 mm" : "100 mm"} · attempt 0</Box>
                    </SpaceBetween>
                  ))}
                </div>
              </Container>
              <Table
                variant="container"
                contentDensity="compact"
                resizableColumns
                header={<Header variant="h2">Log events</Header>}
                items={[
                  { time: "2026-12-28T13:14:02Z", message: "Job queue labels-queue: 3 jobs RUNNABLE, 0 printers to run them" },
                  { time: "2026-12-28T13:14:03Z", message: "SignMaker: no computer online. Retaining jobs." },
                  { time: "2026-12-28T13:14:37Z", message: "Scaling desired printers from 0 to 1 requires a person to plug one in" },
                ]}
                columnDefinitions={[
                  { id: "time", header: "Timestamp", width: 210, cell: (e) => e.time },
                  { id: "message", header: "Message", cell: (e) => e.message },
                ]}
              />
            </SpaceBetween>
            <Container header={<Header variant="h2" counter="(2)">Job definitions</Header>}>
              <Tiles
                columns={1}
                value={size}
                onChange={({ detail }) => setSize(detail.value)}
                items={[
                  { value: "small", label: "Small 30 mm", description: "small-30mm:1 · Active", image: <img src={small0} alt="" style={{ width: 130, display: "block" }} /> },
                  { value: "big", label: "Big 100 mm", description: "big-100mm:1 · Active", image: <img src={big0} alt="" style={{ width: 130, display: "block" }} /> },
                ]}
              />
            </Container>
          </Grid>
        </SpaceBetween>
      </ContentLayout>
    </Shell>
  );
}
