import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ColumnLayout from "@cloudscape-design/components/column-layout";
import Container from "@cloudscape-design/components/container";
import ExpandableSection from "@cloudscape-design/components/expandable-section";
import FormField from "@cloudscape-design/components/form-field";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import Input from "@cloudscape-design/components/input";
import Link from "@cloudscape-design/components/link";
import Select, { type SelectProps } from "@cloudscape-design/components/select";
import SpaceBetween from "@cloudscape-design/components/space-between";
import Tiles from "@cloudscape-design/components/tiles";
import { useState } from "react";
import { Shell } from "../Shell";

const info = <Link variant="info">Info</Link>;

const types: SelectProps.Option[] = [
  { value: "m7i.tote", label: "m7i.tote", description: "2 vHandles, 45 liters, moderate stacking performance", tags: ["Current generation", "USD 0.0042 per hour"] },
  { value: "t4g.shoebox", label: "t4g.shoebox", description: "0 vHandles, 6 liters, burstable lid", tags: ["Free tier eligible"] },
  { value: "r7a.tote-xlarge", label: "r7a.tote-xlarge", description: "2 vHandles, 110 liters, requires two adults", tags: ["USD 0.0097 per hour"] },
  { value: "x2.garbage-bag-metal", label: "x2.garbage-bag-metal", description: "1 vKnot, variable liters, stacking not supported", tags: ["USD 0.0011 per hour"] },
];

const keys: SelectProps.Option[] = [
  { value: "brass", label: "padlock-key-2019 (brass, small)", description: "Fingerprint: 4 teeth, one bent. Last seen: kitchen drawer" },
  { value: "none", label: "Proceed without a key pair (not recommended)", description: "Anyone in the household can open this bin" },
];

const zones: SelectProps.Option[] = [
  { value: "1b", label: "us-basement-1b (Shelf 2)", description: "Scheduled events: 1" },
  { value: "1a", label: "us-basement-1a (Shelf 3)", description: "Above the sump. No events" },
  { value: "none", label: "No preference (floor)" },
];

const images: Record<string, string> = {
  pp: "Polypropylene 2023",
  cardboard: "Cardboard 2",
  bag: "Garbage Bag Metal",
  wicker: "Wicker",
};

export default function LaunchBin() {
  const [name, setName] = useState("soup-prod-2");
  const [image, setImage] = useState("pp");
  const [type, setType] = useState(types[0]);
  const [key, setKey] = useState(keys[0]);
  const [zone, setZone] = useState(zones[0]);
  const [count, setCount] = useState("1");

  const summary: [string, string, string][] = [
    ["Material Image (AMI)", images[image], "ami-0b5e7d21c94a3f806"],
    ["Bin type", type.value!, type.description ?? ""],
    ["Key pair", key.label!, key.value === "brass" ? "Last seen: kitchen drawer" : "No key"],
    ["Shelf placement", zone.label!, "1 shelf unit, default security group"],
    ["Lid volumes", "1 lid (gp3, snap-fit)", "Delete on termination: No. Lids are never deleted."],
  ];

  return (
    <Shell service="bins" active="#/launch" crumbs={["Bins", "Launch a bin"]}>
      <SpaceBetween size="s">
        <Header variant="h1" info={info} description="Binventory allows you to create physical bins that sit in your basement. Quickly get started by following the simple steps below.">
          Launch a bin
        </Header>
        <Grid gridDefinition={[{ colspan: 8 }, { colspan: 4 }]}>
          <SpaceBetween size="s">
            <Container header={<Header variant="h2" info={info}>Name and tags</Header>}>
              <Grid gridDefinition={[{ colspan: 9 }, { colspan: 3 }]}>
                <FormField label="Name" constraintText="Names are written in permanent marker and cannot be changed after launch.">
                  <Input value={name} onChange={({ detail }) => setName(detail.value)} />
                </FormField>
                <FormField label={"\u00a0"}>
                  <Button>Add additional tags</Button>
                </FormField>
              </Grid>
            </Container>
            <Container
              header={
                <Header variant="h2" info={info} description="A Material Image contains the walls, floor and structural opinions required to launch your bin.">
                  Application and Material Images (Amazon Material Image)
                </Header>
              }
            >
              <Tiles
                columns={4}
                value={image}
                onChange={({ detail }) => setImage(detail.value)}
                items={[
                  { value: "pp", label: "Polypropylene 2023", description: "ami-0b5e7d21c94a3f806. Free tier eligible. Clear walls." },
                  { value: "cardboard", label: "Cardboard 2", description: "Previous generation. End of support when wet." },
                  { value: "bag", label: "Garbage Bag Metal", description: "Bare metal, no hypervisor. Contents are not listable." },
                  { value: "wicker", label: "Wicker", description: "AWS Marketplace. Third-party terms apply. Sheds." },
                ]}
              />
            </Container>
            <Container header={<Header variant="h2" info={info}>Bin type</Header>}>
              <FormField stretch constraintText="Bin type cannot be changed while the bin is full. Additional costs apply for bins with pre-installed soup.">
                <Select
                  selectedOption={type}
                  options={types}
                  triggerVariant="option"
                  onChange={({ detail }) => setType(detail.selectedOption)}
                />
              </FormField>
            </Container>
            <Container header={<Header variant="h2" info={info}>Key pair (login)</Header>}>
              <Grid gridDefinition={[{ colspan: 9 }, { colspan: 3 }]}>
                <FormField
                  stretch
                  label="Key pair name - required"
                  constraintText="Ensure you have access to the selected key before you launch. AWS cannot look in the drawer for you."
                >
                  <Select selectedOption={key} options={keys} triggerVariant="option" onChange={({ detail }) => setKey(detail.selectedOption)} />
                </FormField>
                <FormField label={"\u00a0"}>
                  <Button iconName="external" iconAlign="right">Cut new key pair</Button>
                </FormField>
              </Grid>
            </Container>
            <Container header={<Header variant="h2" info={info}>Shelf placement</Header>}>
              <ColumnLayout columns={2}>
                <FormField label="Availability Zone (shelf)">
                  <Select selectedOption={zone} options={zones} onChange={({ detail }) => setZone(detail.selectedOption)} />
                </FormField>
                <FormField label="Auto-assign public address" description="Lets guests find the bin without asking.">
                  <Select selectedOption={{ label: "Disable" }} options={[{ label: "Disable" }]} />
                </FormField>
              </ColumnLayout>
            </Container>
            <ExpandableSection variant="container" headerText="Advanced details">
              <FormField label="User data" description="Read aloud to the bin at first launch.">
                <Input value="" onChange={() => {}} />
              </FormField>
            </ExpandableSection>
          </SpaceBetween>
          <div style={{ position: "sticky", top: 60 }}>
            <Container
              header={<Header variant="h2">Summary</Header>}
              footer={
                <SpaceBetween size="xs">
                  <SpaceBetween direction="horizontal" size="xs">
                    <Button variant="link">Cancel</Button>
                    <Button variant="primary">Launch bin</Button>
                  </SpaceBetween>
                  <Button iconName="script">Review commands</Button>
                </SpaceBetween>
              }
            >
              <SpaceBetween size="s">
                <FormField label="Number of bins" constraintText="Account limit: 40 bins. In use: 40.">
                  <Input type="number" value={count} onChange={({ detail }) => setCount(detail.value)} />
                </FormField>
                {summary.map(([label, value, note]) => (
                  <div key={label}>
                    <Box variant="awsui-key-label">{label}</Box>
                    <Box>{value}</Box>
                    <Box variant="small">{note}</Box>
                  </div>
                ))}
                <div>
                  <Box variant="awsui-key-label">Estimated price</Box>
                  <Box variant="h3">USD 0.0042 per bin-hour</Box>
                  <Box variant="small">Excludes lid transfer, shelf egress and carrying up the stairs.</Box>
                </div>
                <Box variant="small">
                  Free tier: In your first year you get 750 lid-hours per month. An open lid consumes lid-hours at twice the rate. Unused lid-hours do not roll over.
                </Box>
              </SpaceBetween>
            </Container>
          </div>
        </Grid>
      </SpaceBetween>
    </Shell>
  );
}
