import CodeView from "@cloudscape-design/code-view/code-view";
import json from "@cloudscape-design/code-view/highlight/json";
import Button from "@cloudscape-design/components/button";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import Container from "@cloudscape-design/components/container";
import CopyToClipboard from "@cloudscape-design/components/copy-to-clipboard";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import TextFilter from "@cloudscape-design/components/text-filter";
import { useState } from "react";
import { Shell } from "../Shell";

interface Message {
  id: string;
  sent: string;
  receives: string;
  size: string;
  label: string;
  reason: string;
}

const rows: [string, string, string, string, string, string][] = [
  ["9f2c41ab", "Dec 14, 03:12", "847", "1.2 KB", "To the occupant of bin misc-cables. We regret to inform you", "LabelAddressedToDeceasedBin"],
  ["1b07e5d3", "Dec 14, 09:40", "612", "0.4 KB", "SOUP (PROD) Best before: see other label", "PrinterOutOfTape"],
  ["c4a98f10", "Dec 15, 11:02", "598", "0.3 KB", "CHRISTMAS - fragile - this side up, probably", "PrinterOnWrongFloor"],
  ["77de02b9", "Dec 15, 18:55", "431", "0.2 KB", "DO NOT DELETE (applies to the label also)", "PrinterOutOfTape"],
  ["3a6bc8e4", "Dec 16, 07:21", "430", "0.6 KB", "Cables, miscellaneous, second series", "ResourceNoLongerExists"],
  ["e50f7a26", "Dec 17, 22:08", "377", "0.2 KB", "test2 (not a test, please keep)", "PrinterOnWrongFloor"],
  ["0d93b1fc", "Dec 18, 04:47", "352", "0.9 KB", "Winter coats. If found in summer, return", "PrinterOutOfTape"],
  ["b8214c6e", "Dec 19, 13:30", "298", "0.3 KB", "Paint, hallway. The other hallway.", "ResourceNoLongerExists"],
  ["6ec5a093", "Dec 20, 16:16", "241", "0.1 KB", "????? (handwriting preserved as received)", "LabelAddressedToDeceasedBin"],
  ["f1470d8a", "Dec 21, 08:03", "187", "0.5 KB", "Manuals: bread machine, fax, unidentified", "PrinterOutOfTape"],
  ["29ab6f57", "Dec 23, 19:44", "96", "0.2 KB", "Batteries. Charged? Date of claim: 2024", "PrinterOnWrongFloor"],
  ["84c0de31", "Dec 24, 23:58", "54", "0.3 KB", "Wrapping paper, do not open until located", "PrinterOutOfTape"],
  ["5d7e93c2", "Dec 26, 10:12", "31", "0.2 KB", "Returns. Deadline: Dec 26", "ResourceNoLongerExists"],
  ["a3f6104b", "Dec 28, 04:31", "3", "0.1 KB", "Sponge (1 of 1)", "PrinterOnWrongFloor"],
];

const messages: Message[] = rows.map(([id, sent, receives, size, label, reason]) => ({ id, sent, receives, size, label, reason }));

const letter = [
  "To the occupant,",
  "We regret to inform you that",
  "you are now miscellaneous.",
  "This label was meant for you.",
  "The printer was upstairs.",
  "Then it was out of tape.",
  "Your bin has since been merged.",
  "If you are a cable, do nothing.",
  "If you are a charger, please",
  "state what you charge.",
  "Nobody here remembers.",
  "We have tried you 847 times.",
  "Yours faithfully,",
  "The Label Service",
];

const body = (m: Message) =>
  JSON.stringify(
    {
      body: m.id === "9f2c41ab" ? letter : [m.label],
      from: "Label Service",
      to: "bin/misc-cables",
      template: "formal-label-62mm",
      adhesive: "expired",
      deliveryAttempts: Number(m.receives),
    },
    null,
    2,
  );

export default function DeadLetters() {
  const [selected, setSelected] = useState<Message[]>([messages[0]]);
  const [filter, setFilter] = useState("");
  const shown = messages.filter((m) => `${m.id} ${m.label} ${m.reason}`.toLowerCase().includes(filter.toLowerCase()));
  const current = selected[0] ?? messages[0];
  const code = body(current);

  return (
    <Shell service="sls" active="#/dead-letters" crumbs={["Queues", "label-printer-prod-dlq"]}>
      <SpaceBetween size="s">
        <Header
          variant="h1"
          info={<Link variant="info">Info</Link>}
          description="Dead-letter queue for label-printer-prod. Labels that could not be printed are held here until redriven or forgotten."
          actions={
            <SpaceBetween direction="horizontal" size="xs">
              <Button>Edit</Button>
              <Button>Delete</Button>
              <Button>Purge</Button>
              <Button variant="primary">Start DLQ redrive</Button>
            </SpaceBetween>
          }
        >
          label-printer-prod-dlq
        </Header>
        <Container header={<Header variant="h2">Queue details</Header>}>
          <KeyValuePairs
            columns={4}
            items={[
              { label: "Messages available", value: "1,204" },
              { label: "Message retention period", value: "14 days", info: <Link variant="info">Info</Link> },
              { label: "Retention policy", value: "Labels older than this are considered handwritten" },
              { label: "Age of oldest message", value: <StatusIndicator type="warning">14 days, turning cursive</StatusIndicator> },
              { label: "Source queue", value: <Link href="#/dead-letters">label-printer-prod</Link> },
              { label: "Maximum receives", value: "3 (advisory)" },
              { label: "Last redrive", value: <StatusIndicator type="error">Failed, printer asleep</StatusIndicator> },
              { label: "ARN", value: <CopyToClipboard variant="inline" textToCopy="arn:aws:sls:us-basement-1:123456789012:label-printer-prod-dlq" textToDisplay="…:label-printer-prod-dlq" copySuccessText="ARN copied" copyErrorText="Copy failed" /> },
            ]}
          />
        </Container>
        <Grid gridDefinition={[{ colspan: 8 }, { colspan: 4 }]}>
          <Table
            contentDensity="compact"
            selectionType="single"
            trackBy="id"
            items={shown}
            selectedItems={selected}
            onSelectionChange={({ detail }) => setSelected(detail.selectedItems)}
            header={<Header counter="(1,204)" actions={<Button iconName="refresh">Poll for messages</Button>}>Messages</Header>}
            filter={<TextFilter filteringText={filter} filteringPlaceholder="Search messages" onChange={({ detail }) => setFilter(detail.filteringText)} />}
            pagination={<Pagination currentPageIndex={1} pagesCount={87} />}
            preferences={<CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" preferences={{ pageSize: 14 }} />}
            columnDefinitions={[
              { id: "id", header: "ID", cell: (m) => <Link href="#/dead-letters">{m.id}</Link> },
              { id: "sent", header: "Sent", cell: (m) => m.sent },
              { id: "receives", header: "Receives", cell: (m) => m.receives },
              { id: "size", header: "Size", cell: (m) => m.size },
              { id: "label", header: "Label text", cell: (m) => (m.label.length > 11 ? `${m.label.slice(0, 10).trimEnd()}…` : m.label) },
              { id: "reason", header: "Failure reason", cell: (m) => <StatusIndicator type="error">{m.reason}</StatusIndicator> },
            ]}
          />
          <Container header={<Header variant="h2" description={`Message ${current.id} · received ${current.receives} times`}>Message body</Header>}>
            <CodeView
              content={code}
              highlight={json}
              wrapLines
              actions={<CopyToClipboard variant="icon" textToCopy={code} copyButtonAriaLabel="Copy body" copySuccessText="Body copied" copyErrorText="Copy failed" />}
            />
          </Container>
        </Grid>
      </SpaceBetween>
    </Shell>
  );
}
