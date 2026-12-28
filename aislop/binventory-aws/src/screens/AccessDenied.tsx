import Alert from "@cloudscape-design/components/alert";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ColumnLayout from "@cloudscape-design/components/column-layout";
import Container from "@cloudscape-design/components/container";
import CopyToClipboard from "@cloudscape-design/components/copy-to-clipboard";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import { Shell } from "../Shell";

const arn = "arn:aws:bin:us-basement-1:123456789012:bin/misc-cables";
const message = `User: arn:aws:iam::123456789012:user/basement-admin is not authorized to perform: bin:OpenLid on resource: ${arn} because no identity-based policy allows the bin:OpenLid action.`;
const encoded = [
  "AQICAHhL7pQnV3xkR9mTzB2cWf0yJd8sUaE1oNqXvG5iHrKjPwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDLm",
  "c2FtZSB1c2VyIGNhYmxlcyBtaXNjIHVzYiBtaW5pIGIgcHJpbnRlciBwb3dlciBicmljayB1bmtub3duIHZvbHRhZ2UgZG8gbm90IHRocm93IG91dCB4Q9fT2kLr",
  "Zt6Hn0bVwYc3SgJxE4uMdK1qOaPiR8lF5yNhT2jCeXzU7vBsAmD9rGfL0pQkIoWnH6tYxV3cSbE1aZgJ4dMuKq8PiOlR5FyNwT2hCjXeUz7BvAsDm9GrLf0QpkI",
].join("\n");

function Failed({ what, children }: { what: string; children: string }) {
  return (
    <SpaceBetween size="xxs">
      <StatusIndicator type="error">Failed to load {what}</StatusIndicator>
      <Box variant="small">{children}</Box>
      <Button iconName="refresh">Retry</Button>
    </SpaceBetween>
  );
}

export default function AccessDenied() {
  return (
    <Shell service="bins" active="#/bins" crumbs={["Bins", "misc-cables", "Open lid"]}>
      <SpaceBetween size="s">
        <Header
          variant="h1"
          info={<Link variant="info">Info</Link>}
          description="bin-0f3a9c17e2b48d6a1 | r7a.tote-xlarge | us-basement-1a"
          actions={
            <SpaceBetween direction="horizontal" size="xs">
              <Button iconName="refresh" ariaLabel="Refresh" />
              <Button>Close lid</Button>
              <Button variant="primary" disabled>Open lid</Button>
            </SpaceBetween>
          }
        >
          Open lid: misc-cables
        </Header>
        <Alert
          type="error"
          header="You don't have permission to open this lid"
          action={
            <SpaceBetween direction="horizontal" size="xs">
              <CopyToClipboard textToCopy={message + "\n" + encoded} copyButtonText="Copy" copySuccessText="Error copied" copyErrorText="Copy failed" />
              <Button iconName="gen-ai">Diagnose with Amazon Q</Button>
            </SpaceBetween>
          }
        >
          <SpaceBetween size="xxs">
            <div>{message}</div>
            <Box fontWeight="bold">Encoded authorization failure message:</Box>
            <Box variant="code"><span style={{ whiteSpace: "pre-wrap", wordBreak: "break-all" }}>{encoded}</span></Box>
            <Box variant="small">To decode this message you need sts:DecodeAuthorizationMessage. Request ID: 7c1e4b0a-93d2-4f68-a5c7-0e2b9d41f8aa</Box>
          </SpaceBetween>
        </Alert>
        <Grid gridDefinition={[{ colspan: 4 }, { colspan: 4 }, { colspan: 4 }]}>
          <Container header={<Header variant="h2">Lid details</Header>} fitHeight>
            <Failed what="lid">You need bin:DescribeLids to view vol-0b71d2e4c9a35f860. The lid is visible from where you are standing.</Failed>
          </Container>
          <Container header={<Header variant="h2">Contents (-)</Header>} fitHeight>
            <Failed what="contents">You need bin:ListContents. An estimated 40 to 4,000 cables cannot be displayed.</Failed>
          </Container>
          <Container header={<Header variant="h2">Bin status</Header>} fitHeight>
            <KeyValuePairs
              columns={2}
              items={[
                { label: "State", value: <StatusIndicator type="success">Running</StatusIndicator> },
                { label: "Lid", value: <StatusIndicator type="stopped">Closed</StatusIndicator> },
                { label: "Status checks", value: <StatusIndicator type="warning">2/3 passed</StatusIndicator> },
                { label: "Last opened", value: <StatusIndicator type="error">AccessDenied</StatusIndicator> },
              ]}
            />
          </Container>
        </Grid>
        <Grid gridDefinition={[{ colspan: 7 }, { colspan: 5 }]}>
          <Table
            variant="container"
            wrapLines
            contentDensity="compact"
            header={
              <Header counter="(6)" description="All permissions are required. Requests are reviewed in the order the requester remembers them." actions={<Button>Request access</Button>}>
                Required permissions
              </Header>
            }
            columnDefinitions={[
              { id: "action", header: "Action", cell: (r) => <Box variant="code">{r[0]}</Box>, width: 225 },
              { id: "status", header: "Status", cell: (r) => <StatusIndicator type={r[1] === "Pending" ? "pending" : "error"}>{r[1]}</StatusIndicator>, width: 120 },
              { id: "who", header: "Who can grant", cell: (r) => <Link href="#/iam-users">{r[2]}</Link>, width: 150 },
              { id: "note", header: "Note", cell: (r) => r[3] },
            ]}
            items={[
              ["bin:OpenLid", "Denied", "basement-admin", "This is you."],
              ["bin:DescribeLids", "Denied", "basement-admin", "You declined it on Dec 26."],
              ["bin:ListContents", "Pending", "basement-admin", "Awaiting you for 1,032 days."],
              ["iam:AttachUserPolicy", "Denied", "basement-admin", "Needed to grant itself."],
              ["sts:DecodeAuthorizationMessage", "Denied", "basement-admin", "MFA is in misc-cables."],
              ["bin:LiftOtherBin", "Denied", "basement-admin", "soup-prod is on top."],
            ]}
          />
          <Container header={<Header variant="h2" info={<Link variant="info">Info</Link>}>Troubleshooting</Header>} fitHeight>
            <ColumnLayout columns={1}>
              <ol>
                <li>Verify that your identity-based policy allows bin:OpenLid. To view it, complete step 2.</li>
                <li>Sign in with MFA. Your MFA device is in misc-cables. To retrieve it, complete step 3.</li>
                <li>Open the lid. If you receive AccessDenied, complete step 4.</li>
                <li>Ask your administrator. Your administrator is basement-admin. If basement-admin cannot help, complete step 5.</li>
                <li>Contact AWS Support. Support will ask for the label on the lid. To read the label, complete step 1.</li>
              </ol>
              <SpaceBetween size="xxs">
                <Box variant="small">Was this page helpful?</Box>
                <SpaceBetween direction="horizontal" size="xs">
                  <Button>Yes</Button>
                  <Button>No</Button>
                  <Button disabled>Open the bin and check</Button>
                </SpaceBetween>
              </SpaceBetween>
            </ColumnLayout>
          </Container>
        </Grid>
      </SpaceBetween>
    </Shell>
  );
}
