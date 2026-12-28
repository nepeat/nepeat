import Alert from "@cloudscape-design/components/alert";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import Checkbox from "@cloudscape-design/components/checkbox";
import Container from "@cloudscape-design/components/container";
import ContentLayout from "@cloudscape-design/components/content-layout";
import FormField from "@cloudscape-design/components/form-field";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import Input from "@cloudscape-design/components/input";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import Tiles from "@cloudscape-design/components/tiles";
import { useState } from "react";
import { Shell } from "../Shell";

const money = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export default function Glacier() {
  const [tier, setTier] = useState("bulk");
  const [days, setDays] = useState("7");
  const [ack, setAck] = useState(false);
  const n = Math.max(0, Math.floor(Number(days) || 0));
  const perKg = tier === "bulk" ? 250 : 600;
  const lines = [
    { item: "Retrieval request", basis: "1 request (1 sweater)", cents: 5 },
    { item: `Data retrieval, ${tier === "bulk" ? "Bulk" : "Standard"}`, basis: `1.1 kg × ${money(perKg)} per kg`, cents: Math.round(1.1 * perKg) },
    { item: "Stairs data transfer out", basis: "1.1 kg × 3 flights × $4.00 per kg-flight", cents: 1320 },
    { item: "Temporary wearing in Standard-IA", basis: `1.1 kg × ${n} days × $0.90 per kg-day`, cents: 99 * n },
    { item: "Early removal fee (pro rata)", basis: "1.1 kg × 105 days × $0.12 per kg-day", cents: 1386 },
  ];
  const total = lines.reduce((sum, l) => sum + l.cents, 0);

  return (
    <Shell service="glacier" active="#/glacier" crumbs={["Deep Archive", "sweater-green-wool", "Initiate restore"]}>
      <ContentLayout
        header={
          <Header
            variant="h1"
            info={<Link variant="info">Info</Link>}
            description="Restoring creates a temporary, wearable copy of an archived object. The archived original is not affected and does not know."
          >
            Initiate restore: sweater-green-wool
          </Header>
        }
      >
        <Grid gridDefinition={[{ colspan: 8 }, { colspan: 4 }]}>
          <SpaceBetween size="s">
            <Alert type="warning" header="This object has not met its minimum storage duration of 180 days">
              It has been stored for 75 days. Removing it early is charged pro rata for the remaining 105 days, including days on which you are cold.
            </Alert>
            <Container header={<Header variant="h2" counter="(1)">Object details</Header>}>
              <KeyValuePairs
                columns={4}
                items={[
                  { label: "Object key", value: "winter/sweater-green-wool" },
                  { label: "Stored since", value: "October 14, 2026 (75 days)" },
                  { label: "Size", value: "1.1 kg (dry)" },
                  { label: "Storage class", value: "Deep Archive" },
                  { label: "Location", value: "Attic (us-attic-1b), behind the fan" },
                  { label: "Vacuum seal status", value: <StatusIndicator type="warning">Partially inflated</StatusIndicator> },
                  { label: "Moth Object Lock", value: <StatusIndicator type="info">Not enabled</StatusIndicator> },
                  { label: "Last accessed", value: "November 2, 2026 (by moth)" },
                ]}
              />
            </Container>
            <Container header={<Header variant="h2" info={<Link variant="info">Info</Link>}>Restore settings</Header>}>
              <SpaceBetween size="m">
                <FormField label="Retrieval tier" stretch>
                  <Tiles
                    value={tier}
                    onChange={({ detail }) => setTier(detail.value)}
                    columns={3}
                    items={[
                      { value: "bulk", label: "Bulk", description: "Typically within 48 hours. Lowest cost. Retrieved when someone is going up anyway." },
                      { value: "standard", label: "Standard", description: "Within 12 hours. Requires the ladder and one adult who has agreed to the ladder." },
                      { value: "expedited", label: "Expedited", description: "Not available for sweaters.", disabled: true },
                    ]}
                  />
                </FormField>
                <Grid gridDefinition={[{ colspan: 5 }, { colspan: 7 }]}>
                  <FormField label="Days the restored copy stays available" description="After this period the copy expires." constraintText="1 to 90 days. Winter is 89.">
                    <Input type="number" value={days} onChange={({ detail }) => setDays(detail.value)} />
                  </FormField>
                  <Alert type="info" header="The restored item is a temporary copy">
                    The original stays in the archive and continues to be billed while you wear the copy. Do not wash, gift or become attached to the copy.
                  </Alert>
                </Grid>
                <Checkbox checked={ack} onChange={({ detail }) => setAck(detail.checked)}>
                  I acknowledge that the restored copy may smell of the attic, and that this is not a defect.
                </Checkbox>
              </SpaceBetween>
            </Container>
          </SpaceBetween>
          <SpaceBetween size="s">
            <Container
              header={<Header variant="h2" description="US Attic (Hot). Prices exclude tax and mothballs.">Cost estimate</Header>}
            >
              <SpaceBetween size="s">
                <Table
                  variant="embedded"
                  wrapLines
                  items={lines}
                  columnDefinitions={[
                    { id: "item", header: "Item", cell: (l) => (<><Box>{l.item}</Box><Box variant="small">{l.basis}</Box></>) },
                    { id: "cost", header: "Amount", width: 100, cell: (l) => money(l.cents) },
                  ]}
                />
                <Box float="right" fontSize="heading-l" fontWeight="bold">Total: {money(total)}</Box>
                <Alert type="warning">
                  A new sweater of comparable warmth costs $34.00. A new sweater is a different object and does not satisfy this request.
                </Alert>
                <Box float="right">
                  <SpaceBetween direction="horizontal" size="xs">
                    <Button variant="link">Cancel</Button>
                    <Button variant="primary">Initiate restore</Button>
                  </SpaceBetween>
                </Box>
              </SpaceBetween>
            </Container>
            <Container header={<Header variant="h3">Previous restore jobs (2)</Header>}>
              <KeyValuePairs
                items={[
                  { label: "January 9, 2025", value: <StatusIndicator type="error">Failed: retrieved the other green one</StatusIndicator> },
                  { label: "November 30, 2024", value: <StatusIndicator type="success">Completed in April 2025</StatusIndicator> },
                ]}
              />
            </Container>
          </SpaceBetween>
        </Grid>
      </ContentLayout>
    </Shell>
  );
}
