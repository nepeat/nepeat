import { useCollection } from "@cloudscape-design/collection-hooks";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ButtonDropdown from "@cloudscape-design/components/button-dropdown";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import PropertyFilter from "@cloudscape-design/components/property-filter";
import SpaceBetween from "@cloudscape-design/components/space-between";
import SplitPanel from "@cloudscape-design/components/split-panel";
import StatusIndicator, { type StatusIndicatorProps } from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import Tabs from "@cloudscape-design/components/tabs";
import Header from "@cloudscape-design/components/header";
import { type Bin, binArn, bins } from "../data";
import { Shell } from "../Shell";

const stateType: Record<Bin["state"], StatusIndicatorProps.Type> = {
  Running: "success",
  Stopped: "stopped",
  Pending: "pending",
  "Lid closing": "in-progress",
};

const checkType = (v: string): StatusIndicatorProps.Type =>
  v.startsWith("3/3") ? "success" : v.startsWith("0/") ? "error" : v.includes("/") ? "warning" : v === "-" ? "stopped" : "pending";

const alarmType = (v: string): StatusIndicatorProps.Type =>
  v.includes("in alarm") ? "error" : v === "No alarms" ? "success" : "info";

const columns: { id: string; header: string; width: number; cell: (b: Bin) => React.ReactNode }[] = [
  { id: "name", header: "Name", width: 225, cell: (b) => b.name },
  { id: "id", header: "Bin ID", width: 198, cell: (b) => <Link href="#/bins">{b.id}</Link> },
  { id: "state", header: "Bin state", width: 125, cell: (b) => <StatusIndicator type={stateType[b.state]}>{b.state}</StatusIndicator> },
  { id: "type", header: "Bin type", width: 155, cell: (b) => b.type },
  { id: "checks", header: "Status check", width: 176, cell: (b) => <StatusIndicator type={checkType(b.checks)}>{b.checks}</StatusIndicator> },
  { id: "alarms", header: "Alarm status", width: 165, cell: (b) => <StatusIndicator type={alarmType(b.alarms)}>{b.alarms}</StatusIndicator> },
  { id: "zone", header: "Zone", width: 140, cell: (b) => b.zone },
  { id: "address", header: "Public shelf address", width: 180, cell: (b) => b.address.replace(".compute.bins", "") },
  { id: "launched", header: "Launch time", width: 150, cell: (b) => b.launched.replace(/ GMT.*/, "") },
  { id: "lid", header: "Lid", width: 190, cell: (b) => (b.lid === "-" ? "-" : <Link href="#/lids">{b.lid}</Link>) },
];

const selected = bins[1];

const kv = (label: string, value: React.ReactNode) => ({ label, value });

const details = (
  <KeyValuePairs
    columns={4}
    items={[
      {
        type: "group",
        items: [
          kv("Bin ID", selected.id),
          kv("Bin state", <StatusIndicator>Running</StatusIndicator>),
          kv("Bin ARN", binArn(selected.name)),
        ],
      },
      {
        type: "group",
        items: [
          kv("Bin type", "m7i.tote (45 L, translucent)"),
          kv("Contents", "Unverified. Last opened 2024/02/11"),
          kv("Public shelf address", selected.address),
        ],
      },
      {
        type: "group",
        items: [
          kv("Termination protection", "Disabled"),
          kv("Stop-hibernate behavior", "Contents continue to age"),
          kv("Owner", "basement-admin (by default)"),
        ],
      },
      {
        type: "group",
        items: [
          kv("Launched from template", "lt-soup (version 1 of 1)"),
          kv("Related bins", <Link href="#/bins">soup-prod-old and 1 more</Link>),
          kv("Reason for existence", "Not recorded"),
        ],
      },
    ]}
  />
);

const pairs = (items: [string, React.ReactNode][]) => (
  <KeyValuePairs columns={3} items={items.map(([l, v]) => kv(l, v))} />
);

const tabs = [
  { id: "details", label: "Details", content: details },
  {
    id: "status",
    label: "Status and alarms",
    content: pairs([
      ["Shelf status check", <StatusIndicator>Passed</StatusIndicator>],
      ["Bin status check", <StatusIndicator>Passed</StatusIndicator>],
      ["Alarms", <StatusIndicator type="error">soup-prod-expiry, soup-prod-dent</StatusIndicator>],
    ]),
  },
  { id: "monitoring", label: "Monitoring", content: pairs([["Lid openings (90 days)", "0"], ["Humidity", "61%"], ["Detailed monitoring", "Someone looks at it monthly"]]) },
  { id: "security", label: "Security", content: pairs([["Security group", "sg-mice (inbound: all)"], ["IAM role", "anyone-with-stairs"], ["Key pair", "-"]]) },
  { id: "shelving", label: "Shelving", content: pairs([["Availability Zone", selected.zone], ["Shelf load", "112% of rating"], ["Placement group", "cans-together"]]) },
  { id: "lids", label: "Lids", content: pairs([["Lid ID", selected.lid], ["Attachment status", <StatusIndicator type="warning">Attached at one corner</StatusIndicator>], ["Delete on termination", "No"]]) },
  { id: "tags", label: "Tags", content: pairs([["Name", "soup-prod"], ["environment", "production"], ["do-we-still-eat-this", "unknown"]]) },
];

export default function Bins() {
  const { items, collectionProps, paginationProps, propertyFilterProps } = useCollection(bins, {
    propertyFiltering: {
      filteringProperties: [
        { key: "state", propertyLabel: "Bin state", groupValuesLabel: "Bin states", operators: ["=", "!="] },
      ],
      defaultQuery: { operation: "and", tokens: [] },
    },
    pagination: { pageSize: 50 },
    selection: { defaultSelectedItems: [selected], trackBy: "id" },
    sorting: {},
  });
  const count = collectionProps.selectedItems?.length ?? 0;

  return (
    <Shell
      service="bins"
      hideNavigation
      active="#/bins"
      crumbs={["Bins"]}
      contentType="table"
      flash={[
        {
          type: "info",
          header: "Introducing the new Bins experience",
          content:
            "We've redesigned the Bins list to help you focus on what matters. The new experience removes the ability to see bins. You can use the old experience until January 4, 2027.",
          action: <Button>Try the new experience</Button>,
        },
      ]}
      splitPanelSize={330}
      splitPanel={
        <SplitPanel header={`Bin: ${selected.id} (${selected.name})`}>
          <Tabs tabs={tabs} />
        </SplitPanel>
      }
    >
      <Table
        {...collectionProps}
        items={items}
        trackBy="id"
        selectionType="multi"
        variant="full-page"
        contentDensity="compact"
        wrapLines={false}
        stickyHeader
        resizableColumns
        columnDefinitions={columns.map((c) => ({ ...c, sortingField: c.id }))}
        ariaLabels={{ selectionGroupLabel: "Bins", allItemsSelectionLabel: () => "Select all", itemSelectionLabel: (_, b) => b.name }}
        header={
          <Header
            variant="awsui-h1-sticky"
            counter={`(${count}/${bins.length})`}
            info={<Link variant="info">Info</Link>}
            description="Last updated less than a minute ago. Bins in other Regions are not shown, including the ones you are thinking of."
            actions={
              <SpaceBetween direction="horizontal" size="xs">
                <Button iconName="refresh" ariaLabel="Refresh" />
                <Button disabled={count !== 1}>Connect</Button>
                <ButtonDropdown
                  items={[
                    { id: "stop", text: "Stop bin" },
                    { id: "start", text: "Start bin" },
                    { id: "reboot", text: "Shake bin" },
                    { id: "hibernate", text: "Hibernate bin (move to attic)" },
                    { id: "terminate", text: "Terminate (delete) bin" },
                  ]}
                >
                  Bin state
                </ButtonDropdown>
                <ButtonDropdown items={[{ id: "a", text: "Change bin type" }, { id: "b", text: "Manage tags" }, { id: "c", text: "Ask who packed this" }]}>
                  Actions
                </ButtonDropdown>
                <Button variant="primary">Launch bins</Button>
              </SpaceBetween>
            }
          >
            Bins
          </Header>
        }
        filter={
          <PropertyFilter
            {...propertyFilterProps}
            query={{ operation: "and", tokens: propertyFilterProps.query.tokens }}
            filteringPlaceholder="Find bins by attribute or tag (case-sensitive)"
            countText="14 matches"
            customControl={
              <Box padding={{ top: "xxs" }}>
                <Button iconName="close" iconAlign="right">Bin state = any</Button>
              </Box>
            }
          />
        }
        pagination={<Pagination {...paginationProps} />}
        preferences={
          <CollectionPreferences
            title="Preferences"
            confirmLabel="Confirm"
            cancelLabel="Cancel"
            preferences={{ pageSize: 50 }}
            pageSizePreference={{ title: "Page size", options: [{ value: 50, label: "50 bins" }] }}
          />
        }
        empty={<Box textAlign="center">No bins</Box>}
      />
    </Shell>
  );
}
