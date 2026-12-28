import Badge from "@cloudscape-design/components/badge";
import BarChart from "@cloudscape-design/components/bar-chart";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ColumnLayout from "@cloudscape-design/components/column-layout";
import Container from "@cloudscape-design/components/container";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import { Shell } from "../Shell";

const info = <Link variant="info">Info</Link>;

const footer = (text: string) => (
  <Box textAlign="center">
    <Link href="#/home">{text}</Link>
  </Box>
);

const recent = [
  { name: "Binventory", kind: "Service", when: "Just now" },
  { name: "soup-prod-old-DO-NOT-DELETE", kind: "Bin", when: "6 min ago" },
  { name: "misc-cables", kind: "Bin", when: "22 min ago" },
  { name: "Billing and Cost Management", kind: "Service", when: "1 hour ago" },
  { name: "unknown-legacy", kind: "Bin", when: "Yesterday" },
  { name: "IAM", kind: "Service", when: "Yesterday" },
  { name: "christmas", kind: "Bin", when: "January 6" },
  { name: "test2", kind: "Bin", when: "June 2025" },
  { name: "Binventory Glacier", kind: "Service", when: "March 2024" },
];

const solutions = [
  ["Launch a bin", "Binventory, IAM, VPC", "45"],
  ["Put a thing in a bin", "Binventory, KMS, Step Functions", "20"],
  ["Find a thing", "With 14 services", "190"],
  ["Close a lid", "Elastic Lid Store, CloudTrail", "15"],
  ["Retire a cable", "Requires change approval", "4,320"],
];

export default function ConsoleHome() {
  return (
    <Shell
      service="bins"
      active="#/home"
      crumbs={["Console Home"]}
      hideNavigation
      flash={[
        {
          type: "info",
          header: "Try the new Console Home",
          content: "We redesigned Console Home based on your feedback. The new experience does not yet support bins.",
          action: <Button>Switch to the new Console Home</Button>,
        },
      ]}
    >
      <SpaceBetween size="s">
        <Header
          variant="h1"
          info={info}
          actions={
            <SpaceBetween direction="horizontal" size="xs">
              <Button>Reset to default layout</Button>
              <Button variant="primary">+ Add widgets</Button>
            </SpaceBetween>
          }
        >
          Console Home
        </Header>
        <Grid gridDefinition={[{ colspan: 4 }, { colspan: 4 }, { colspan: 4 }]}>
          <SpaceBetween size="s">
            <Container header={<Header variant="h2" info={info} counter="(9)">Recently visited</Header>} footer={footer("View all services and bins")}>
              <Table
                variant="embedded"
                contentDensity="compact"
                items={recent}
                columnDefinitions={[
                  { id: "n", header: "Name", cell: (r) => <Link href="#/bins">{r.name}</Link> },
                  { id: "k", header: "Type", cell: (r) => r.kind },
                  { id: "w", header: "Last visited", cell: (r) => r.when },
                ]}
                wrapLines
              />
            </Container>
            <Container header={<Header variant="h2" info={info} counter="(0)" actions={<Button>Create application</Button>}>Applications</Header>}>
              <Box textAlign="center" color="text-body-secondary">
                <Box variant="strong">No applications</Box>
                <Box variant="p">An application is a group of bins with a shared purpose. None of your bins have one.</Box>
              </Box>
            </Container>
          </SpaceBetween>
          <SpaceBetween size="s">
            <Container header={<Header variant="h2" info={info}>AWS Health</Header>} footer={footer("Go to AWS Health Dashboard")}>
              <SpaceBetween size="xs">
                <KeyValuePairs
                  columns={3}
                  items={[
                    { label: "Open issues", value: <StatusIndicator type="warning">1</StatusIndicator> },
                    { label: "Scheduled", value: <StatusIndicator type="pending">3</StatusIndicator> },
                    { label: "Other", value: <StatusIndicator type="info">212</StatusIndicator> },
                  ]}
                />
                <div>
                  <Link href="#/health">Increased humidity in us-basement-1d</Link>
                  <Box variant="small" display="block">Open since August 2023. We are continuing to investigate. A towel has been deployed.</Box>
                </div>
                <div>
                  <Link href="#/health">Scheduled: furnace filter maintenance</Link>
                  <Box variant="small" display="block">Rescheduled 11 times. No action is required, or expected.</Box>
                </div>
              </SpaceBetween>
            </Container>
            <Container header={<Header variant="h2" info={info}>Cost and usage</Header>} footer={footer("Go to Billing and Cost Management")}>
              <SpaceBetween size="xxs">
                <KeyValuePairs
                  columns={2}
                  items={[
                    { label: "Current month costs", value: <Box variant="h1" tagOverride="span">$4,312.07</Box> },
                    { label: "Forecasted month end", value: <SpaceBetween size="xxxs"><Box variant="h1" tagOverride="span">$4,774.08</Box><StatusIndicator type="warning">Up 20%</StatusIndicator></SpaceBetween> },
                  ]}
                />
                <BarChart
                  height={44}
                  hideFilter
                  hideLegend
                  xScaleType="categorical"
                  yTitle="USD"
                  ariaLabel="Monthly cost"
                  series={[{ title: "Cost", type: "bar", data: [["Jul", 3050], ["Aug", 3150], ["Sep", 3270], ["Oct", 3740], ["Nov", 3981], ["Dec", 4312]].map(([x, y]) => ({ x: x as string, y: y as number })) }]}
                />
                <ColumnLayout columns={1} borders="horizontal">
                  {[
                    ["Data transfer, shelf to shelf", "$1,273.60"],
                    ["Idle bins (christmas)", "$693.50"],
                    ["NAT gateway", "$431.64"],
                  ].map(([name, cost]) => (
                    <Grid key={name} disableGutters gridDefinition={[{ colspan: 9 }, { colspan: 3 }]}>
                      <span>{name}</span>
                      <Box textAlign="right">{cost}</Box>
                    </Grid>
                  ))}
                </ColumnLayout>
              </SpaceBetween>
            </Container>
          </SpaceBetween>
          <SpaceBetween size="s">
            <Container header={<Header variant="h2" info={info}>Build a solution</Header>}>
              <Table
                variant="embedded"
                contentDensity="compact"
                wrapLines
                items={solutions}
                columnDefinitions={[
                  { id: "s", header: "Solution", cell: (r) => <Link href="#/launch">{r[0]}</Link> },
                  { id: "u", header: "Uses", cell: (r) => r[1] },
                  { id: "m", header: "Minutes", cell: (r) => r[2], width: 90 },
                ]}
              />
            </Container>
            <Container header={<Header variant="h2" info={info} counter="(47)">Security findings</Header>} footer={footer("Go to Security Hub")}>
              <SpaceBetween size="xxs">
                <KeyValuePairs
                  columns={4}
                  items={[
                    { label: "Critical", value: <Badge color="severity-critical">2</Badge> },
                    { label: "High", value: <Badge color="severity-high">9</Badge> },
                    { label: "Medium", value: <Badge color="severity-medium">14</Badge> },
                    { label: "Low", value: <Badge color="severity-low">22</Badge> },
                  ]}
                />
                <StatusIndicator type="error">Bin soup-prod is publicly accessible to the cat</StatusIndicator>
                <StatusIndicator type="error">Root user has not labeled anything since 2019</StatusIndicator>
              </SpaceBetween>
            </Container>
            <Container header={<Header variant="h2" info={info}>Explore AWS</Header>}>
              <SpaceBetween size="xxs">
                <div>
                  <Link href="#/savings-plans">Save up to 34% with a 3-year Savings Plan</Link>
                  <Box variant="small" display="block">Commit now to owning these items until December 2029.</Box>
                </div>
                <div>
                  <Link href="#/glacier">Move cold data to Glacier Deep Archive</Link>
                  <Box variant="small" display="block">The crawl space. Retrieval within 12 hours, or spring.</Box>
                </div>
              </SpaceBetween>
            </Container>
          </SpaceBetween>
        </Grid>
      </SpaceBetween>
    </Shell>
  );
}
