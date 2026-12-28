import Alert from "@cloudscape-design/components/alert";
import BarChart from "@cloudscape-design/components/bar-chart";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import ColumnLayout from "@cloudscape-design/components/column-layout";
import Container from "@cloudscape-design/components/container";
import ContentLayout from "@cloudscape-design/components/content-layout";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import TextFilter from "@cloudscape-design/components/text-filter";
import { Shell } from "../Shell";

const money = (n: number) => "$" + n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const months = ["Jul", "Aug", "Sep", "Oct", "Nov", "Dec*"];

const series = [
  { title: "Data transfer", values: [1122.4, 1180.15, 1240.9, 1388.02, 1531.77, 1705.24] },
  { title: "Bin compute", values: [820.1, 833.4, 812.66, 868.2, 849.31, 851.55] },
  { title: "Lid Store", values: [241.0, 252.5, 266.0, 281.5, 294.0, 307.0] },
  { title: "Requests", values: [188.3, 176.02, 204.11, 322.9, 291.4, 307.06] },
  { title: "Other", values: [702.15, 731.6, 766.4, 910.33, 1014.96, 1141.22] },
];

const items = [
  { service: "Data Transfer", item: "Cross-shelf, us-basement-1a to 1c", usage: "31,840 GB", price: "$0.04 per GB", amount: 1273.6 },
  { service: "Binventory", item: "Idle r7a.tote-xlarge (christmas)", usage: "672 bin-hrs", price: "$1.032 per hr", amount: 693.5 },
  { service: "VPC", item: "NAT gateway, data processed", usage: "8,920 GB", price: "$0.045 per GB", amount: 401.4 },
  { service: "CloudWatch", item: "Custom metrics (humidity)", usage: "1,140 metrics", price: "$0.30 each", amount: 342.0 },
  { service: "Binventory", item: "LidOpen requests (first 0 free)", usage: "61,412,000", price: "$0.005 per 1,000", amount: 307.06 },
  { service: "Lid Store", item: "Lid snapshots, owner not found", usage: "6,140 GB-Mo", price: "$0.05 per GB-Mo", amount: 307.0 },
  { service: "Tax", item: "Estimated sales tax", usage: "-", price: "-", amount: 259.82 },
  { service: "Binventory", item: "Extended Support, Cardboard 2", usage: "2,016 box-hrs", price: "$0.10 per hr", amount: 201.6 },
  { service: "Glacier", item: "Early retrieval of winter coats", usage: "1 retrieval", price: "$180.00 each", amount: 180.0 },
  { service: "Binventory", item: "Sponge Auto Scaling group", usage: "9,408 bin-hrs", price: "$0.0168 per hr", amount: 158.05 },
  { service: "Support", item: "Business Support (no reply yet)", usage: "1 month", price: "$100.00", amount: 100.0 },
  { service: "KMS", item: "Lid keys, 40 of them lost", usage: "41 keys", price: "$1.00 per key", amount: 41.0 },
  { service: "VPC", item: "NAT gateway, hours", usage: "672 hrs", price: "$0.045 per hr", amount: 30.24 },
  { service: "VPC", item: "Public shelf addresses, unused", usage: "3,360 hrs", price: "$0.005 per hr", amount: 16.8 },
];

export default function Billing() {
  const total = items.reduce((sum, i) => sum + i.amount, 0);
  return (
    <Shell service="billing" active="#/billing" crumbs={["Home"]}>
      <ContentLayout
        header={
          <Header
            variant="h1"
            info={<Link variant="info">Info</Link>}
            description="Account 1234-5678-9012 · December 1 – 28, 2026 · Charges are estimated until the lids are reconciled."
            actions={
              <SpaceBetween direction="horizontal" size="xs">
                <Button>Try the new home experience</Button>
                <Button>Download all to CSV</Button>
                <Button variant="primary">Pay now</Button>
              </SpaceBetween>
            }
          >
            Billing and Cost Management home
          </Header>
        }
      >
        <SpaceBetween size="s">
          <Alert type="info" header="Save up to 34% by buying a three-year Compute Savings Plan" action={<Button>View recommendation</Button>} dismissible>
            Based on consistent usage of christmas, idle since January. Commit to $1.03 per hour until 2029.
          </Alert>
          <Container>
            <ColumnLayout columns={4} variant="text-grid">
              <div>
                <Box variant="awsui-key-label">Month-to-date cost</Box>
                <Box variant="awsui-value-large">{money(total)}</Box>
                <StatusIndicator type="warning">Up 19.8% on last month</StatusIndicator>
              </div>
              <div>
                <Box variant="awsui-key-label">Forecasted cost for December</Box>
                <Box variant="awsui-value-large">$4,774.08</Box>
                <StatusIndicator type="error">Exceeds budget "bins" ($40.00)</StatusIndicator>
              </div>
              <div>
                <Box variant="awsui-key-label">Last month's total cost</Box>
                <Box variant="awsui-value-large">$3,981.44</Box>
                <Box color="text-body-secondary">Same period: $3,598.19</Box>
              </div>
              <div>
                <Box variant="awsui-key-label">Value of bin contents (self-assessed)</Box>
                <Box variant="awsui-value-large">$212.00</Box>
                <Box color="text-body-secondary">Last assessed March 2021</Box>
              </div>
            </ColumnLayout>
          </Container>
          <Grid gridDefinition={[{ colspan: 4 }, { colspan: 8 }]}>
            <SpaceBetween size="s">
              <Container header={<Header variant="h2" description="*December is month to date">Cost trend by service</Header>}>
                <BarChart
                  height={220}
                  hideFilter
                  stackedBars
                  xScaleType="categorical"
                  xDomain={months}
                  yTitle="Cost ($)"
                  ariaLabel="Cost by month"
                  series={series.map((s) => ({ type: "bar" as const, title: s.title, data: months.map((x, i) => ({ x, y: s.values[i] })) }))}
                />
              </Container>
              <Container header={<Header variant="h2" counter="(2)">Cost anomalies</Header>}>
                <SpaceBetween size="xxs">
                  <StatusIndicator type="warning">Cross-shelf transfer: socks moved 4,112 times</StatusIndicator>
                  <StatusIndicator type="info">LidOpen spike Dec 1. Root cause: Dec 1</StatusIndicator>
                </SpaceBetween>
              </Container>
            </SpaceBetween>
            <Table
              variant="container"
              contentDensity="compact"
              items={items}
              header={
                <Header variant="h2" counter="(14)" info={<Link variant="info">Info</Link>}>
                  Month-to-date cost breakdown
                </Header>
              }
              filter={<TextFilter filteringText="" filteringPlaceholder="Find line items" onChange={() => {}} />}
              pagination={<Pagination currentPageIndex={1} pagesCount={1} />}
              preferences={<CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" preferences={{}} />}
              columnDefinitions={[
                { id: "service", header: "Service", cell: (i) => i.service, width: 115 },
                { id: "item", header: "Line item", cell: (i) => <Link>{i.item}</Link> },
                { id: "usage", header: "Usage quantity", cell: (i) => i.usage },
                { id: "price", header: "Unit price", cell: (i) => i.price },
                { id: "amount", header: "Amount", cell: (i) => <Box textAlign="right">{money(i.amount)}</Box>, width: 100 },
              ]}
              footer={
                <Box textAlign="right" fontWeight="bold">
                  Total: {money(total)} USD
                </Box>
              }
            />
          </Grid>
        </SpaceBetween>
      </ContentLayout>
    </Shell>
  );
}
