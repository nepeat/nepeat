import Badge from "@cloudscape-design/components/badge";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ColumnLayout from "@cloudscape-design/components/column-layout";
import Container from "@cloudscape-design/components/container";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import { Shell } from "../Shell";

const features = [
  {
    title: "Serverless bins",
    lead: "Pay only for the lids you open.",
    body: "There are no shelves to provision or manage. We run your bins on shelves that you own, in your basement, which you continue to maintain.",
    points: ["Scales from zero bins to every bin", "Does not scale back down"],
  },
  {
    title: "Eleven nines of durability",
    lead: "Your items are designed to never leave.",
    body: "Binventory automatically replicates the things you cannot find by having you buy them again, then stores each copy in a separate Availability Zone.",
    points: ["Cross-Region replication to the garage", "Versioning for extension cords"],
  },
  {
    title: "Generative AI labeling",
    lead: "Amazon Q reads your handwriting.",
    body: "Describe a bin in natural language, or let Amazon Q infer its contents from the outside. Every answer is delivered with high confidence.",
    points: ["Supports the label “stuff”", "Supports the label “stuff 2”"],
  },
];

const prices = [
  ["Bin-hours (shared tote, ¼ share)", "8,760 hours × $0.0042 ÷ 4", "$9.20"],
  ["Lid requests [1]", "2 pairs × $0.35", "$0.70"],
  ["Coat storage, Standard [2]", "2.3 kg × 12 months × $0.19", "$5.24"],
  ["Transfer out to hallway [3]", "2.3 kg × $0.90", "$2.07"],
  ["Mothball Insights [4]", "1 coat × $3.00 × 12", "$36.00"],
  ["Early retrieval fee [5]", "1 × $11.49", "$11.49"],
  ["Return of coat to bin [6]", "1 × $4.00", "$4.00"],
];

const footnotes = [
  "A lid request is billed when the lid moves. Looking at the bin and sighing is billed separately under CloudWatch.",
  "Mass is measured when the coat is wet. Contents of pockets are billed as additional objects, including receipts.",
  "Data transfer into the bin is free. It has always been free. Consider why.",
  "Can be disabled by opening a support case from inside the bin. Disabling takes effect the following winter.",
  "Coats have a minimum storage duration of 180 days. A cold day in October is considered a customer-initiated event.",
  "If the coat is not returned, it is billed as if stored, plus chair storage for the chair it is on, until the chair is also binned.",
  "Example assumes the coat still fits. AWS makes no representation that the coat still fits. Estimates exclude the zipper.",
];

export default function WhatsNew() {
  return (
    <Shell service="bins" active="#/whats-new" crumbs={["Introducing Amazon Binventory (Preview)"]} hideNavigation>
      <SpaceBetween size="s">
        <Grid gridDefinition={[{ colspan: 8 }, { colspan: 4 }]}>
          <Container fitHeight>
            <SpaceBetween size="xs">
              <SpaceBetween direction="horizontal" size="xs">
                <Badge color="blue">Preview</Badge>
                <Box color="text-body-secondary">Announced at re:Invent. Posted on December 28, 2026.</Box>
              </SpaceBetween>
              <Box variant="h1" fontSize="heading-xl">Introducing Amazon Binventory (Preview)</Box>
              <Box variant="p">
                A fully managed, highly available home inventory service for the plastic bins in your basement. Stop
                managing undifferentiated heavy totes and focus on what matters to your household.
              </Box>
              <SpaceBetween direction="horizontal" size="xs">
                <Button variant="primary">Create an AWS account</Button>
                <Button>Sign in to the console</Button>
                <Button>Contact sales</Button>
              </SpaceBetween>
              <Box variant="small">Free Tier includes 1 lid for 12 months. Bin not included.</Box>
            </SpaceBetween>
          </Container>
          <Container fitHeight header={<Header variant="h2">Customer story</Header>}>
            <SpaceBetween size="xs">
              <Box variant="p">
                “Before Binventory, finding the scissors was a manual process. We reduced our time-to-scissors by 38%. We
                still do not have the scissors, but we now know it sooner.”
              </Box>
              <div>
                <Box variant="strong">Dolores Quimby</Box>
                <Box variant="small" display="block">
                  Senior Vice President of Household Object Lifecycle, Seasonal Containment Strategy and Junk Drawer
                  Transformation (Interim), Quimby Household
                </Box>
              </div>
            </SpaceBetween>
          </Container>
        </Grid>
        <ColumnLayout columns={3}>
          {features.map((f) => (
            <Container key={f.title} fitHeight header={<Header variant="h2" description={f.lead}>{f.title}</Header>}>
              <SpaceBetween size="xs">
                <Box variant="p">{f.body}</Box>
                {f.points.map((p) => (
                  <div key={p}>
                    <StatusIndicator type="success">{p}</StatusIndicator>
                  </div>
                ))}
              </SpaceBetween>
            </Container>
          ))}
        </ColumnLayout>
        <Grid gridDefinition={[{ colspan: 6 }, { colspan: 4 }, { colspan: 2 }]}>
          <Container fitHeight header={<Header variant="h2" actions={<Button iconName="external" iconAlign="right">Pricing Calculator</Button>}>Pricing: one coat, one year</Header>}>
            <SpaceBetween size="xs">
              <Table
                variant="embedded"
                contentDensity="compact"
                wrapLines
                items={prices}
                columnDefinitions={[
                  { id: "d", header: "Dimension", cell: (r) => r[0] },
                  { id: "c", header: "Calculation", cell: (r) => r[1], minWidth: 250 },
                  { id: "a", header: "Cost", cell: (r) => <Box textAlign="right">{r[2]}</Box>, width: 90, minWidth: 90 },
                ]}
              />
              <Box textAlign="right" variant="h3" tagOverride="div">Total: $68.70 per coat per year [7]</Box>
              <Box variant="small">Replacement cost of the coat: $40.00.</Box>
            </SpaceBetween>
          </Container>
          <Container fitHeight header={<Header variant="h2" counter="(7)">Footnotes</Header>}>
            <SpaceBetween size="xs">
              {footnotes.map((n, i) => (
                <Box key={n} fontSize="body-s">
                  [{i + 1}] {n}
                </Box>
              ))}
            </SpaceBetween>
          </Container>
            <Container fitHeight header={<Header variant="h2">Availability</Header>}>
              <SpaceBetween size="xxs">
                <div><StatusIndicator type="success">Basement: preview</StatusIndicator></div>
                <div><StatusIndicator type="warning">Garage: no lids</StatusIndicator></div>
                <div><StatusIndicator type="stopped">Attic: opt-in</StatusIndicator></div>
                <div><StatusIndicator type="error">Kitchen: at capacity</StatusIndicator></div>
                <Box variant="small">The attic is closed June through September. All other rooms are on the roadmap.</Box>
              </SpaceBetween>
            </Container>
        </Grid>
      </SpaceBetween>
    </Shell>
  );
}
