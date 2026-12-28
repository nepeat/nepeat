import Alert from "@cloudscape-design/components/alert";
import Badge from "@cloudscape-design/components/badge";
import Button from "@cloudscape-design/components/button";
import ButtonDropdown from "@cloudscape-design/components/button-dropdown";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import Header from "@cloudscape-design/components/header";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator, { type StatusIndicatorProps } from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import Tabs from "@cloudscape-design/components/tabs";
import TextFilter from "@cloudscape-design/components/text-filter";
import { useState } from "react";
import { Shell } from "../Shell";

interface Event {
  id: number;
  time: string;
  resource: string;
  status: string;
  detail: string;
  reason: string;
  flagged?: boolean;
}

const rows: [string, string, string, string, string, boolean?][] = [
  ["04:52:41", "Sponge", "DELETE_FAILED", "-", 'Resource handler returned message: "Cannot delete sponge. Sponge is in use (wet)." (HandlerErrorCode: ResourceConflict). CloudFormation will retry when the sponge is dry.'],
  ["04:40:12", "Sponge", "DELETE_IN_PROGRESS", "CONFIGURATION_COMPLETE", "Waiting for sponge to stabilize. Do not squeeze."],
  ["04:39:58", "SpongeLidAttachment", "DELETE_COMPLETE", "-", "-"],
  ["04:33:30", "SpongeLidAttachment", "DELETE_IN_PROGRESS", "-", "Lid is detaching. One corner requires a second person."],
  ["04:32:47", "SpongeRole", "DELETE_SKIPPED", "-", "Role is still assumed by a member of the household."],
  ["04:31:14", "put-sponge-in-bin", "ROLLBACK_IN_PROGRESS", "-", "The following resource(s) failed to create: [Sponge, BinPolicy, SpongeWaitCondition]. Rollback requested by nobody in particular."],
  ["04:31:12", "SpongeWaitCondition", "CREATE_FAILED", "-", "Resource creation cancelled"],
  ["04:31:11", "SpongeLidAttachment", "CREATE_FAILED", "-", "Resource creation cancelled"],
  ["04:31:10", "Sponge", "CREATE_FAILED", "-", 'Resource handler returned message: "sponge already exists" (RequestToken: 7c1e0b4a-52d9-4f08-9a3e-d0b6f1c28e57, HandlerErrorCode: AlreadyExists)'],
  ["04:31:09", "BinPolicy", "CREATE_FAILED", "-", "Resource creation cancelled", true],
  ["04:30:55", "SpongeWaitCondition", "CREATE_IN_PROGRESS", "-", "Waiting for 1 signal from the sponge. Received 0."],
  ["04:30:52", "BinPolicy", "CREATE_IN_PROGRESS", "-", "Resource creation Initiated"],
  ["04:12:06", "Sponge", "CREATE_IN_PROGRESS", "-", "Resource creation Initiated"],
  ["04:11:38", "SpongeLidAttachment", "CREATE_IN_PROGRESS", "-", "Locating a lid that fits. 214 lids evaluated."],
  ["03:44:41", "SpongeRole", "CREATE_COMPLETE", "-", "-"],
  ["03:44:09", "SpongeRole", "CREATE_IN_PROGRESS", "-", "Resource creation Initiated"],
  ["03:44:02", "put-sponge-in-bin", "CREATE_IN_PROGRESS", "-", "User Initiated"],
];

const events: Event[] = rows.map(([time, resource, status, detail, reason, flagged], id) => ({
  id,
  time: `Dec 28, ${time}`,
  resource,
  status,
  detail,
  reason,
  flagged,
}));

const statusType = (s: string): StatusIndicatorProps.Type =>
  s.includes("ROLLBACK") || s.includes("FAILED") ? "error" : s.includes("SKIPPED") ? "stopped" : s.includes("PROGRESS") ? "in-progress" : "success";

export default function CloudFormation() {
  const [tab, setTab] = useState("events");
  const [filter, setFilter] = useState("");
  const shown = events.filter((e) => `${e.resource} ${e.status} ${e.reason}`.toLowerCase().includes(filter.toLowerCase()));

  const table = (
    <SpaceBetween size="xs">
      <Alert type="info" action={<Button>View event</Button>}>
        <b>Likely root cause:</b> the <Link href="#/cloudformation">BinPolicy</Link> event at 04:31:09 UTC-0800 initiated this rollback. Creation ran for 47 minutes before it. Was this helpful?
      </Alert>
      <Table
        contentDensity="compact"
        variant="container"
        wrapLines
        resizableColumns
        trackBy="id"
        items={shown}
        header={
          <Header counter={`(${events.length})`} info={<Link variant="info">Info</Link>} actions={<SpaceBetween direction="horizontal" size="xs"><Button iconName="refresh" ariaLabel="Refresh" /><Button>Detect root cause</Button></SpaceBetween>}>
            Events
          </Header>
        }
        filter={<TextFilter filteringText={filter} filteringPlaceholder="Search events" onChange={({ detail }) => setFilter(detail.filteringText)} />}
        pagination={<Pagination currentPageIndex={1} pagesCount={1} />}
        preferences={<CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" preferences={{ pageSize: 50 }} />}
        columnDefinitions={[
          { id: "time", header: "Timestamp", width: 145, cell: (e) => e.time },
          { id: "resource", header: "Logical ID", width: 180, cell: (e) => <Link href="#/cloudformation">{e.resource}</Link> },
          { id: "status", header: "Status", width: 225, cell: (e) => <StatusIndicator type={statusType(e.status)}>{e.status}</StatusIndicator> },
          { id: "detail", header: "Detailed status", width: 240, cell: (e) => e.detail },
          { id: "reason", header: "Status reason", minWidth: 420, cell: (e) => <>{e.flagged && <><Badge color="blue">Likely root cause</Badge> </>}{e.reason}</> },
        ]}
      />
    </SpaceBetween>
  );

  const info = (
    <KeyValuePairs
      columns={3}
      items={[
        { label: "Stack ID", value: "arn:aws:cloudformation:us-basement-1:123456789012:stack/put-sponge-in-bin/5e0c9a10" },
        { label: "Description", value: "Places one (1) sponge in one (1) bin" },
        { label: "Termination protection", value: "Activated" },
      ]}
    />
  );

  return (
    <Shell service="cloudformation" active="#/cloudformation" crumbs={["Stacks", "put-sponge-in-bin"]}>
      <SpaceBetween size="xs">
        <Header
          variant="h1"
          description={<><StatusIndicator type="error">ROLLBACK_IN_PROGRESS</StatusIndicator> · Drift status: DRIFTED (sponge has moved)</>}
          actions={
            <SpaceBetween direction="horizontal" size="xs">
              <Button>Delete</Button>
              <Button disabled>Update</Button>
              <ButtonDropdown items={[{ id: "protect", text: "Edit termination protection" }, { id: "drift", text: "Detect drift" }, { id: "continue", text: "Continue update rollback" }]}>Stack actions</ButtonDropdown>
              <ButtonDropdown variant="primary" items={[{ id: "new", text: "With new resources (standard)" }, { id: "import", text: "With existing sponges (import)" }]}>Create stack</ButtonDropdown>
            </SpaceBetween>
          }
        >
          put-sponge-in-bin
        </Header>
        <Tabs
          activeTabId={tab}
          onChange={({ detail }) => setTab(detail.activeTabId)}
          tabs={["Stack info", "Events - updated", "Resources", "Outputs", "Parameters", "Template", "Changesets", "Git sync"].map((label) => {
            const id = label.split(" ")[0].toLowerCase();
            return { id, label, content: id === "events" ? table : info };
          })}
        />
      </SpaceBetween>
    </Shell>
  );
}
