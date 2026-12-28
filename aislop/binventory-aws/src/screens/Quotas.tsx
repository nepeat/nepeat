import Alert from "@cloudscape-design/components/alert";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ColumnLayout from "@cloudscape-design/components/column-layout";
import Container from "@cloudscape-design/components/container";
import ContentLayout from "@cloudscape-design/components/content-layout";
import CopyToClipboard from "@cloudscape-design/components/copy-to-clipboard";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import ProgressBar from "@cloudscape-design/components/progress-bar";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator, { type StatusIndicatorProps } from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import { Shell } from "../Shell";

const requests: { id: string; value: number; date: string; type: StatusIndicatorProps.Type; status: string; note: string }[] = [
  { id: "7f3a91c4", value: 6, date: "Dec 5, 2026", type: "pending", status: "Case opened", note: "Awaiting architecture diagram" },
  { id: "c20b5e18", value: 12, date: "Oct 2, 2026", type: "error", status: "Denied", note: "No history of 12-can workloads" },
  { id: "91d4a7f0", value: 6, date: "Aug 19, 2026", type: "stopped", status: "Case closed", note: "Requester ate a can. Utilization 80%" },
  { id: "4ae8c3b2", value: 8, date: "Feb 11, 2026", type: "stopped", status: "Case closed", note: "No response in 48 hours (weekend)" },
  { id: "0b6f2d95", value: 6, date: "Nov 30, 2025", type: "error", status: "Not approved", note: "Try us-garage-1 (freezes)" },
];

const related = [
  { name: "Labels per bin", value: "50", used: "50 of 50", adjustable: "No" },
  { name: "Roommates per account", value: "2", used: "1 of 2", adjustable: "Account level" },
  { name: "Lids attached per bin", value: "1", used: "0 of 1 (unknown-legacy)", adjustable: "No" },
  { name: "Bins named soup-prod-old* per shelf", value: "3", used: "2 of 3", adjustable: "Yes" },
];

const messages = [
  {
    from: "Amazon Web Services (Support, bin limits team)",
    date: "Dec 6, 2026, 03:14 GMT-8",
    body: "Hello. To evaluate an increase from 5 to 6 soup cans, please provide: (1) the business justification, (2) expected soup growth over the next 12 months, by flavor, and (3) an architecture diagram showing where the sixth can will reside, including failover.",
  },
  { from: "basement-admin", date: "Dec 6, 2026, 08:02 GMT-8", body: "I bought a six-pack." },
  {
    from: "Amazon Web Services (Support, bin limits team)",
    date: "Dec 9, 2026, 02:47 GMT-8",
    body: "I understand that you have purchased a six-pack. The sixth can may be throttled. Please also confirm peak soups per second.",
  },
  { from: "basement-admin", date: "Dec 9, 2026, 07:30 GMT-8", body: "It is on the floor." },
  {
    from: "Amazon Web Services (Support, bin limits team)",
    date: "Dec 21, 2026, 04:05 GMT-8",
    body: "The floor is not a supported storage class.",
  },
];

export default function Quotas() {
  return (
    <Shell service="quotas" active="#/quotas" crumbs={["AWS services", "Amazon Binventory", "Soup cans per Region"]}>
      <ContentLayout
        header={
          <Header
            variant="h1"
            info={<Link variant="info">Info</Link>}
            description="The maximum number of soup cans that you can store in this account in the current Region."
            actions={
              <SpaceBetween direction="horizontal" size="xs">
                <Button iconName="refresh" ariaLabel="Refresh" />
                <Button>Create alarm</Button>
                <Button variant="primary" disabled>Request increase at account level</Button>
              </SpaceBetween>
            }
          >
            Soup cans per Region
          </Header>
        }
      >
        <SpaceBetween size="s">
          <Alert type="info" header="A request to increase this quota to 6 has been pending for 23 days" action={<Button>View support case</Button>}>
            You cannot submit another request until this one is resolved. Most requests are resolved within 2 business days.
          </Alert>
          <Container header={<Header variant="h2">Quota details</Header>}>
            <ColumnLayout columns={4} variant="text-grid">
              <KeyValuePairs items={[{ label: "Applied account-level quota value", value: "5" }, { label: "AWS default quota value", value: "5" }]} />
              <KeyValuePairs
                items={[
                  { label: "Utilization", value: <ProgressBar value={100} additionalInfo="5 of 5 cans (100%)" ariaLabel="Utilization" /> },
                  { label: "Adjustability", value: "Yes (adjustable)" },
                ]}
              />
              <KeyValuePairs items={[{ label: "Quota code", value: "L-50UPCAN5" }, { label: "Region", value: "US Basement (us-basement-1)" }]} />
              <KeyValuePairs
                items={[
                  {
                    label: "Quota ARN",
                    value: (
                      <CopyToClipboard
                        variant="inline"
                        textToCopy="arn:aws:servicequotas:us-basement-1:123456789012:bin/L-50UPCAN5"
                        copyButtonAriaLabel="Copy ARN"
                        copySuccessText="Copied"
                        copyErrorText="Failed to copy"
                      />
                    ),
                  },
                  { label: "CloudWatch alarms", value: <StatusIndicator type="error">1 in alarm (soup)</StatusIndicator> },
                ]}
              />
            </ColumnLayout>
          </Container>
          <Grid gridDefinition={[{ colspan: 7 }, { colspan: 5 }]}>
            <SpaceBetween size="s">
              <Table
                variant="container"
                contentDensity="compact"
                wrapLines
                items={requests}
                header={<Header variant="h2" counter="(5)">Request history</Header>}
                columnDefinitions={[
                  { id: "id", header: "Request ID", cell: (r) => <Link>{r.id}</Link>, width: 110 },
                  { id: "value", header: "Value", cell: (r) => r.value, width: 70 },
                  { id: "date", header: "Requested", cell: (r) => r.date, width: 125 },
                  { id: "status", header: "Status", cell: (r) => <StatusIndicator type={r.type}>{r.status}</StatusIndicator>, width: 150 },
                  { id: "note", header: "Status reason", cell: (r) => r.note },
                ]}
              />
              <Table
                variant="container"
                contentDensity="compact"
                items={related}
                header={<Header variant="h2" counter="(4)">Related quotas</Header>}
                columnDefinitions={[
                  { id: "name", header: "Quota name", cell: (r) => <Link>{r.name}</Link>, width: 280 },
                  { id: "value", header: "Applied value", cell: (r) => r.value },
                  { id: "used", header: "Utilization", cell: (r) => r.used },
                  { id: "adjustable", header: "Adjustable", cell: (r) => r.adjustable },
                ]}
              />
            </SpaceBetween>
            <Container
              header={
                <Header variant="h2" description="Case 17283940561 · Severity: General guidance" actions={<Button>Reply</Button>}>
                  Correspondence
                </Header>
              }
            >
              <SpaceBetween size="s">
                {messages.map((m) => (
                  <div key={m.date}>
                    <Box fontWeight="bold">{m.from}</Box>
                    <Box variant="small" display="inline">{m.date}</Box>
                    <Box>{m.body}</Box>
                  </div>
                ))}
              </SpaceBetween>
            </Container>
          </Grid>
        </SpaceBetween>
      </ContentLayout>
    </Shell>
  );
}
