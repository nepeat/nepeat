import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import Container from "@cloudscape-design/components/container";
import FormField from "@cloudscape-design/components/form-field";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import Input from "@cloudscape-design/components/input";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import TextFilter from "@cloudscape-design/components/text-filter";
import Tiles from "@cloudscape-design/components/tiles";
import Badge from "@cloudscape-design/components/badge";
import { useState } from "react";
import { AppIcon, Name } from "../parts";
import { Shell } from "../Shell";
import type { OurIcon } from "../ours/icons";

const places = [
  { name: "House", tag: "z6ef3e" },
  { name: "Basement", tag: "skf3n4" },
  { name: "Storage rack", tag: "ta34b8" },
  { name: "Middle shelf", tag: "kned5c", elevation: "U20" },
];

const path = (
  <SpaceBetween direction="horizontal" size="s">
    {places.map((p) => (
      <Name key={p.tag} {...p} icon="location" href="#/places" />
    ))}
  </SpaceBetween>
);

interface Row {
  name: string;
  tag: string;
  icon: OurIcon;
  qty: string;
  status?: "Unverified" | "Stored";
  seen: string;
}

const rows: Row[] = [
  { name: "Adapter pouch", tag: "mx5yuk", icon: "bin", qty: "1 inside", seen: "20 days ago" },
  { name: "Ethernet cable, 10 m", tag: "mzs67n", icon: "asset", qty: "1", status: "Unverified", seen: "last month" },
  { name: "HDMI cable, 2 m", tag: "nc8q9w", icon: "asset", qty: "1", status: "Stored", seen: "20 days ago" },
];

export default function Stow() {
  const [type, setType] = useState("asset");
  const [text, setText] = useState("");
  const [filter, setFilter] = useState("");
  const shown = rows.filter((r) => `${r.name} ${r.tag}`.toLowerCase().includes(filter.toLowerCase()));

  return (
    <Shell active="#/stow">
      <Grid gridDefinition={[{ colspan: 5 }, { colspan: 7 }]}>
        <Container
          header={
            <SpaceBetween size="xxs">
              <Box color="text-body-secondary">Stowing into</Box>
              <Header variant="h1" actions={<Button href="#/stow">Change bin</Button>}>
                Cable tote <Box variant="small" display="inline">#jk6nr5</Box>
              </Header>
            </SpaceBetween>
          }
        >
          <SpaceBetween size="l">
            {path}
            <FormField label="New items are" stretch>
              <Tiles
                columns={2}
                value={type}
                onChange={({ detail }) => setType(detail.value)}
                items={[
                  { value: "asset", label: "Assets", image: <AppIcon name="asset" size="big" /> },
                  { value: "consumable", label: "Consumables", image: <AppIcon name="consumable" size="big" /> },
                ]}
              />
            </FormField>
            <Button iconName="add-plus">New item</Button>
            <SpaceBetween size="xs">
              <Button fullWidth iconSvg={<AppIcon name="scan" />}>Open camera</Button>
              <Grid gridDefinition={[{ colspan: 9 }, { colspan: 3 }]}>
                <Input
                  ariaLabel="What are you putting in?"
                  placeholder="What are you putting in?"
                  value={text}
                  onChange={({ detail }) => setText(detail.value)}
                />
                <Button variant="primary" fullWidth>Find</Button>
              </Grid>
            </SpaceBetween>
          </SpaceBetween>
        </Container>
        <Table
          items={shown}
          variant="container"
          wrapLines
          header={
            <SpaceBetween size="xxs">
              {path}
              <Header counter="(3)" description="3 things, counted 20 days ago">
                Cable tote <Box variant="small" display="inline">#jk6nr5</Box>
              </Header>
            </SpaceBetween>
          }
          filter={
            <TextFilter filteringText={filter} filteringAriaLabel="Name" onChange={({ detail }) => setFilter(detail.filteringText)} />
          }
          pagination={<Pagination currentPageIndex={1} pagesCount={1} />}
          preferences={<CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" />}
          columnDefinitions={[
            { id: "name", header: "Name", sortingField: "name", cell: (r) => <Name name={r.name} tag={r.tag} icon={r.icon} />, width: 270 },
            { id: "qty", header: "Qty", sortingField: "qty", cell: (r) => (r.qty === "1 inside" ? <Link href="#/thing">1 inside</Link> : r.qty) },
            {
              id: "status",
              header: "Status",
              sortingField: "status",
              cell: (r) =>
                r.status === "Unverified" ? <Badge color="severity-medium">Unverified</Badge> : r.status ? <StatusIndicator type="success">Stored</StatusIndicator> : null,
            },
            { id: "seen", header: "Last seen", sortingField: "seen", cell: (r) => r.seen },
          ]}
        />
      </Grid>
    </Shell>
  );
}
