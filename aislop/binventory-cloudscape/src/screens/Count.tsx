import Badge from "@cloudscape-design/components/badge";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import Grid from "@cloudscape-design/components/grid";
import Input from "@cloudscape-design/components/input";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import SpaceBetween from "@cloudscape-design/components/space-between";
import SplitPanel from "@cloudscape-design/components/split-panel";
import Header from "@cloudscape-design/components/header";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import TextFilter from "@cloudscape-design/components/text-filter";
import Wizard from "@cloudscape-design/components/wizard";
import { useState } from "react";
import { AppIcon, Name } from "../parts";
import type { BinColor, OurIcon } from "../ours/icons";
import { Shell } from "../Shell";

interface Place {
  name: string;
  tag: string;
  icon: OurIcon;
  color?: BinColor;
  elevation?: string;
  where: string[];
  qty: number;
  counted: string;
  past?: boolean;
}

const place = (name: string, tag: string, icon: OurIcon, where: string[], qty: number, more: Partial<Place> = {}): Place => ({
  name,
  tag,
  icon,
  where,
  qty,
  counted: "Never",
  ...more,
});

const house = "House #z6ef3e";
const rack1 = "Metal rack 1 #32a5rv";
const rack2 = "Metal rack 2 #74ub9a";
const tower = ["Level 4 #kk7f55", "Tower #mguk6z"];

const queue: Place[] = [
  place("Garage", "r4nv4x", "location", [house], 4),
  place("Car", "ch9fr9", "location", [], 2),
  place("Bottom shelf", "r8c92k", "bin", ["Storage rack #ta34b8"], 4, { elevation: "U5" }),
  place("Pantry shelf", "r58epn", "bin", [house, "Kitchen #zm96e8"], 2),
  place("Hardware tote", "cjzk62", "bin", ["U20 Middle shelf #kned5c"], 2, { color: "gray" }),
  place("Winter gear", "q3rqhd", "bin", [house, "Garage #r4nv4x"], 1, { color: "green" }),
  place("Adapter pouch", "mx5yuk", "bin", ["Cable tote #jk6nr5"], 1),
  place("Roadside tote", "hsc85s", "bin", ["Car #ch9fr9"], 2, { color: "red" }),
  place("Brushes and rollers", "qn6m7y", "bin", [rack1, "Level 2 #r9rdnd"], 1, { color: "yellow" }),
  place("Level 4", "c3pswv", "level", [rack2], 2),
  place("Level 3", "m59dmg", "level", [rack2], 2),
  place("Level 2", "r9rdnd", "level", [rack1], 2),
  place("Level 2", "87gbmm", "level", [rack2], 2),
  place("Level 1", "b36rn4", "level", [rack2], 2),
  place("Level 10", "d7ycy2", "level", tower, 1),
  place("Level 5", "bzvxa2", "level", tower, 1),
  place("Soup tote", "p66mv5", "bin", ["Kitchen #zm96e8", "Pantry shelf #r58epn"], 2, { color: "red", past: true }),
  place("Rain ponchos", "kat2vz", "bin", ["Level 3 #m59dmg"], 1, { color: "yellow" }),
  place("Lanterns", "gu6q26", "bin", ["Level 2 #87gbmm"], 1, { color: "red" }),
  place("Workbench drawer", "6c3w98", "bin", [house, "Garage #r4nv4x"], 2, { counted: "last month" }),
  place("Cable tote", "jk6nr5", "bin", ["U20 Middle shelf #kned5c"], 3, { color: "blue", counted: "20 days ago" }),
  place("Middle shelf", "kned5c", "bin", ["Storage rack #ta34b8"], 2, { elevation: "U20", counted: "10 days ago" }),
];

interface Thing {
  name: string;
  tag: string;
  icon: OurIcon;
  code: string;
  portable?: boolean;
  unverified?: boolean;
}

const things: Thing[] = [
  { name: "Adapter pouch", tag: "", icon: "bin", code: "bin-mx5yuk", portable: true },
  { name: "Ethernet cable, 10 m", tag: "", icon: "asset", code: "itm-mzs67n", unverified: true },
  { name: "HDMI cable, 2 m", tag: "", icon: "asset", code: "itm-nc8q9w" },
];

const preferences = <CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" preferences={{}} />;

function Counting() {
  const [ticked, setTicked] = useState([things[0], things[2]]);
  const [filter, setFilter] = useState("");
  const [code, setCode] = useState("");
  return (
    <SplitPanel header="Counting" hidePreferencesButton closeBehavior="hide">
      <Wizard
        activeStepIndex={0}
        onNavigate={() => {}}
        i18nStrings={{
          stepNumberLabel: (n) => `Step ${n}`,
          collapsedStepsLabel: (n, total) => `Step ${n} of ${total}`,
          cancelButton: "Cancel",
          nextButton: `Compare (${ticked.length} ticked)`,
        }}
        secondaryActions={<Button iconSvg={<AppIcon name="scan" />} ariaLabel="Open camera" />}
        steps={[
          {
            title: "Cable tote",
            description: "Tick or scan what is really in here. Check a bin by its label, without opening it.",
            content: (
              <SpaceBetween size="s">
                <SpaceBetween direction="horizontal" size="xs" alignItems="center">
                  <Badge color="severity-low">bin-jk6nr5</Badge>
                  <Box color="text-body-secondary">Counted 20 days ago</Box>
                </SpaceBetween>
                <Table
                  items={things.filter((t) => t.name.toLowerCase().includes(filter.toLowerCase()))}
                  trackBy="code"
                  variant="embedded"
                  resizableColumns
                  wrapLines
                  selectionType="multi"
                  selectedItems={ticked}
                  onSelectionChange={({ detail }) => setTicked(detail.selectedItems)}
                  ariaLabels={{ selectionGroupLabel: "Cable tote", itemSelectionLabel: (_, t) => t.name, allItemsSelectionLabel: () => "Cable tote" }}
                  header={<Header counter={`(${ticked.length}/${things.length})`}>Cable tote</Header>}
                  filter={<TextFilter filteringText={filter} filteringAriaLabel="Name" onChange={({ detail }) => setFilter(detail.filteringText)} />}
                  pagination={<Pagination currentPageIndex={1} pagesCount={1} />}
                  preferences={preferences}
                  columnDefinitions={[
                    { id: "name", header: "Name", width: 170, cell: (t) => <Name name={t.name} icon={t.icon} /> },
                    { id: "code", header: "Code", width: 125, cell: (t) => <Badge color={t.icon === "bin" ? "severity-low" : "grey"}>{t.code}</Badge> },
                    {
                      id: "status",
                      header: "Status",
                      width: 140,
                      cell: (t) =>
                        t.unverified ? <StatusIndicator type="warning">Unverified</StatusIndicator> : t.portable ? <StatusIndicator type="info">Portable</StatusIndicator> : null,
                    },
                  ]}
                />
                <Grid disableGutters={false} gridDefinition={[{ colspan: 9 }, { colspan: 3 }]}>
                  <Input ariaLabel="Code or name of what is here" placeholder="Code or name of what is here" value={code} onChange={({ detail }) => setCode(detail.value)} />
                  <Button>Find</Button>
                </Grid>
              </SpaceBetween>
            ),
          },
          { title: "Check the difference", content: null },
        ]}
      />
    </SplitPanel>
  );
}

export default function Count() {
  const [filter, setFilter] = useState("");
  const items = queue.filter((p) => `${p.name} ${p.tag}`.toLowerCase().includes(filter.toLowerCase()));
  return (
    <Shell active="#/count" splitPanel={<Counting />} splitPanelSize={530} contentType="table">
      <Table
        items={items}
        trackBy="tag"
        selectionType="single"
        selectedItems={[queue[20]]}
        ariaLabels={{ selectionGroupLabel: "Count a bin", itemSelectionLabel: (_, p) => p.name }}
        variant="full-page"
        stickyHeader
        resizableColumns
        wrapLines
        header={
          <Header variant="awsui-h1-sticky" counter={`(${queue.length})`} description="Waited longest first">
            Count a bin
          </Header>
        }
        filter={<TextFilter filteringText={filter} filteringAriaLabel="Name" onChange={({ detail }) => setFilter(detail.filteringText)} />}
        pagination={<Pagination currentPageIndex={1} pagesCount={1} />}
        preferences={preferences}
        columnDefinitions={[
          { id: "name", header: "Name", width: 210, cell: (p) => <Name name={p.name} tag={p.tag} icon={p.icon} color={p.color} elevation={p.elevation} /> },
          { id: "where", header: "Where", width: 220, cell: (p) => (p.where.length ? p.where.map((text, i) => <Box key={text} display="inline">{i > 0 && " › "}<Link href="#/places">{text}</Link></Box>) : "On its own") },
          { id: "qty", header: "Qty", width: 70, minWidth: 70, cell: (p) => p.qty },
          { id: "status", header: "Status", width: 100, minWidth: 90, cell: (p) => p.past && <StatusIndicator type="warning">1 past date</StatusIndicator> },
          { id: "counted", header: "Last counted", width: 100, cell: (p) => p.counted },
        ]}
      />
    </Shell>
  );
}
