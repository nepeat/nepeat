import Alert from "@cloudscape-design/components/alert";
import Button from "@cloudscape-design/components/button";
import ButtonDropdown from "@cloudscape-design/components/button-dropdown";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import Container from "@cloudscape-design/components/container";
import CopyToClipboard from "@cloudscape-design/components/copy-to-clipboard";
import Header from "@cloudscape-design/components/header";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import Tabs from "@cloudscape-design/components/tabs";
import TextFilter from "@cloudscape-design/components/text-filter";
import { useState } from "react";
import { binArn } from "../data";
import { Shell } from "../Shell";

const info = <Link variant="info">Info</Link>;

type Status = "success" | "warning" | "error" | "info" | "stopped";

interface Soup {
  id: string;
  name: string;
  status: Status;
  bestBy: string;
  qty: string;
  since: string;
  tier: string;
}

const soup = (id: string, name: string, status: Status, bestBy: string, qty: string, since: string, tier: string): Soup => ({ id, name, status, bestBy, qty, since, tier });

const soups: Soup[] = [
  soup("item-0a1f93c2", "Tomato, condensed", "success", "Within best-by (2027/08)", "1 can", "2025/09/14", "Standard"),
  soup("item-0b7720de", "Lentil, low sodium", "warning", "Expires in 19 days", "1 can", "2024/01/22", "Standard"),
  soup("item-0c44e8a1", "Cream of mushroom", "error", "Expired 2022/11", "1 can", "2019/11/02", "Infrequent access"),
  soup("item-0d09bb57", "Minestrone", "success", "Within best-by (2028/02)", "1 can", "2026/03/30", "Standard"),
  soup("item-0e5a1c94", "Split pea", "error", "Expired 2020/04", "1 can", "2018/10/07", "Glacier Instant Retrieval"),
  soup("item-0f3d6e08", "Broth, unspecified", "info", "Label detached", "1 carton", "Unknown", "Intelligent-Tiering"),
  soup("item-1027af3b", "Chicken noodle", "success", "Within best-by (2027/05)", "1 pouch", "2026/06/11", "Standard"),
  soup("item-11c9d0e6", "French onion", "warning", "Dented, under review", "1 sachet", "2023/12/19", "One Shelf-IA"),
  soup("item-13d5e702", "Soup (homemade, 2021)", "error", "No date, do not open", "1 jar", "2021/10/31", "Deep Archive"),
];

export default function BinDetails() {
  const [tab, setTab] = useState("contents");
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(1);
  const items = soups.filter((s) => `${s.id} ${s.name}`.toLowerCase().includes(filter.toLowerCase()));

  const placeholder = (text: string) => <Container>{text}</Container>;

  const contents = (
    <Table
      variant="container"
      contentDensity="compact"
      selectionType="multi"
      trackBy="id"
      items={items}
      header={
        <Header
          variant="h2"
          counter="(9)"
          info={info}
          description="5 of 5 cans used in this Region. Pouches, jars and cartons do not count toward the quota."
          actions={
            <SpaceBetween direction="horizontal" size="xs">
              <Button iconName="refresh" ariaLabel="Refresh" />
              <Button>Retrieve</Button>
              <Button>Put soup</Button>
            </SpaceBetween>
          }
        >
          Objects in bin
        </Header>
      }
      filter={<TextFilter filteringText={filter} filteringPlaceholder="Find soup by ID or flavor" onChange={({ detail }) => setFilter(detail.filteringText)} />}
      pagination={<Pagination currentPageIndex={page} pagesCount={1} onChange={({ detail }) => setPage(detail.currentPageIndex)} />}
      preferences={<CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" preferences={{ pageSize: 10 }} />}
      columnDefinitions={[
        { id: "id", header: "Item ID", cell: (s) => <Link href="#/bins">{s.id}</Link> },
        { id: "name", header: "Object", cell: (s) => s.name },
        { id: "best", header: "Best-by status", cell: (s) => <StatusIndicator type={s.status}>{s.bestBy}</StatusIndicator> },
        { id: "qty", header: "Quantity", cell: (s) => s.qty },
        { id: "since", header: "Stored since", cell: (s) => s.since },
        { id: "enc", header: "Encryption at rest", cell: () => <StatusIndicator type="success">Lid closed</StatusIndicator> },
        { id: "tier", header: "Access tier", cell: (s) => s.tier },
      ]}
    />
  );

  return (
    <Shell service="bins" active="#/bins" crumbs={["Bins", "bin-04d82be91f7c3a650 (soup-prod)"]}>
      <SpaceBetween size="s">
        <Header
          variant="h1"
          info={info}
          actions={
            <SpaceBetween direction="horizontal" size="xs">
              <Button iconName="refresh" ariaLabel="Refresh" />
              <Button>Connect</Button>
              <ButtonDropdown items={[{ id: "stop", text: "Stop bin" }, { id: "close", text: "Close lid" }, { id: "term", text: "Terminate (donate) bin" }]}>
                Bin state
              </ButtonDropdown>
              <ButtonDropdown items={[{ id: "image", text: "Create image" }, { id: "tags", text: "Manage tags" }, { id: "protect", text: "Change lid protection" }]}>
                Actions
              </ButtonDropdown>
              <Button variant="primary">Launch more like this</Button>
            </SpaceBetween>
          }
        >
          Bin summary for bin-04d82be91f7c3a650 (soup-prod)
        </Header>
        <Alert type="warning" header="This bin is scheduled for retirement on January 19, 2027" action={<Button>Schedule migration</Button>}>
          AWS has detected degradation of the underlying shelf hosting your bin (shelf-2, visible sag of 14 mm). On the retirement date the bin will be stopped by gravity. To avoid data loss, stop and start the
          bin to move it to a healthy shelf. There are no healthy shelves with capacity in us-basement-1.
        </Alert>
        <Container>
          <KeyValuePairs
            columns={4}
            items={[
              { label: "Bin ID", value: <CopyToClipboard variant="inline" textToCopy="bin-04d82be91f7c3a650" copyButtonAriaLabel="Copy bin ID" copySuccessText="Copied" copyErrorText="Failed" /> },
              { label: "Bin state", value: <StatusIndicator type="success">Running</StatusIndicator> },
              { label: "Bin type", value: <Link href="#/bin-types">m7i.tote</Link> },
              { label: "Owner", value: "basement-admin (disputed)" },
              { label: "ARN", value: <CopyToClipboard variant="inline" textToCopy={binArn("soup-prod")} copyButtonAriaLabel="Copy ARN" copySuccessText="Copied" copyErrorText="Failed" /> },
              { label: "Lid protection", value: <StatusIndicator type="success">Enabled (by a book)</StatusIndicator> },
              { label: "Elastic shelf address", value: "shelf-2-07.basement-1.compute.bins" },
              { label: "IMDSv2", value: "Required (masking tape label, version 2)" },
              { label: "IAM role", value: <Link href="#/iam-roles">LadleReadOnlyAccess</Link> },
              { label: "Availability Zone", value: "us-basement-1b" },
              { label: "Auto-recovery", value: <StatusIndicator type="stopped">Disabled (nobody goes down there)</StatusIndicator> },
              { label: "Launch time", value: "2023/11/18 09:02 GMT-8 (3 years)" },
            ]}
          />
        </Container>
        <Tabs
          activeTabId={tab}
          onChange={({ detail }) => setTab(detail.activeTabId)}
          tabs={[
            { id: "contents", label: "Contents", content: contents },
            { id: "status", label: "Status and alarms", content: placeholder("2 alarms in alarm: ShelfSagCritical, SoupAgeHigh.") },
            { id: "monitoring", label: "Monitoring", content: placeholder("Detailed monitoring is off. Basic monitoring checks the bin once a year.") },
            { id: "shelving", label: "Shelving", content: placeholder("shelf-2, position 07. Shared tenancy with soup-prod-old.") },
            { id: "lids", label: "Lids", content: placeholder("vol-0e9914ab7dd02c3f5, attached as /dev/top.") },
            { id: "tags", label: "Tags (50)", content: placeholder("Tag limit reached. Remove a tag to add another.") },
          ]}
        />
      </SpaceBetween>
    </Shell>
  );
}
