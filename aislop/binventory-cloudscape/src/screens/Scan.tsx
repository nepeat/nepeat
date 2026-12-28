import Badge from "@cloudscape-design/components/badge";
import Box from "@cloudscape-design/components/box";
import BreadcrumbGroup from "@cloudscape-design/components/breadcrumb-group";
import Button from "@cloudscape-design/components/button";
import Cards from "@cloudscape-design/components/cards";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import Container from "@cloudscape-design/components/container";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import Input from "@cloudscape-design/components/input";
import Pagination from "@cloudscape-design/components/pagination";
import SpaceBetween from "@cloudscape-design/components/space-between";
import Table from "@cloudscape-design/components/table";
import TextFilter from "@cloudscape-design/components/text-filter";
import { useState } from "react";
import { AppIcon, Name } from "../parts";
import { Shell } from "../Shell";
import type { BinColor, OurIcon } from "../ours/icons";

interface Place {
  text: string;
}

interface Match {
  name: string;
  tag: string;
  icon: OurIcon;
  color?: BinColor;
  type: string;
  unverified?: boolean;
  path: Place[];
}

const shelf = { text: "U20 Middle shelf #kned5c" };
const tote = { text: "Cable tote #jk6nr5" };

const matches: Match[] = [
  { name: "Cable tote", tag: "jk6nr5", icon: "bin", color: "blue", type: "Bin, portable, blue", path: [shelf] },
  { name: "Ethernet cable, 10 m", tag: "mzs67n", icon: "asset", type: "Asset", unverified: true, path: [shelf, tote] },
  { name: "HDMI cable, 2 m", tag: "nc8q9w", icon: "asset", type: "Asset", path: [shelf, tote] },
  { name: "Jumper cables", tag: "85nf37", icon: "asset", type: "Asset", path: [{ text: "Car #ch9fr9" }, { text: "Roadside tote #hsc85s" }] },
];

type Activity = [name: string, tag: string, what: string, whatTag: string, when: string];

const activity: Activity[] = [
  ["Multimeter", "y8tpy4", "Lent to Robin · Due Jan 10, 2027 · For the thermostat", "", "just now by demo"],
  ["Picnic blankets", "vp2c4d", "Added stone bin to Metal rack 2, Level 1", "b36rn4", "1 minute ago by demo"],
  ["Camp kitchen", "9uvyah", "Added gray bin to Metal rack 2, Level 2", "87gbmm", "1 minute ago by demo"],
  ["AA batteries", "ghevu5", "Added to Lanterns", "gu6q26", "1 minute ago by demo"],
  ["Lanterns", "gu6q26", "Added red bin to Metal rack 2, Level 2", "87gbmm", "1 minute ago by demo"],
  ["Rain poncho, large", "t3exu2", "Added to Rain ponchos", "kat2vz", "1 minute ago by demo"],
  ["Rain ponchos", "kat2vz", "Added yellow bin to Metal rack 2, Level 3", "m59dmg", "1 minute ago by demo"],
  ["Cooler", "rc45bp", "Added blue bin to Metal rack 2, Level 3", "m59dmg", "1 minute ago by demo"],
  ["Roadside tote", "hsc85s", "Set bin color to red", "", "2 minutes ago by demo"],
  ["Model trains", "xm42ut", "Set bin color to brown", "", "2 minutes ago by demo"],
  ["Kites", "nsyr7u", "Set bin color to red", "", "2 minutes ago by demo"],
  ["Tent", "qcms6g", "Set bin color to green", "", "2 minutes ago by demo"],
  ["Sleeping bags", "2ch3bt", "Set bin color to orange", "", "2 minutes ago by demo"],
  ["Brushes and rollers", "qn6m7y", "Set bin color to yellow", "", "2 minutes ago by demo"],
  ["Winter gear", "q3rqhd", "Set bin color to green", "", "2 minutes ago by demo"],
  ["Hardware tote", "cjzk62", "Set bin color to gray", "", "2 minutes ago by demo"],
  ["Cable tote", "jk6nr5", "Set bin color to blue", "", "2 minutes ago by demo"],
  ["Lentil soup, can", "n5xasr", "Added to Soup tote", "p66mv5", "2 minutes ago by demo"],
  ["Tomato soup, can", "9u95zc", "Added to Soup tote", "p66mv5", "2 minutes ago by demo"],
  ["Soup tote", "p66mv5", "Added red bin to Pantry shelf", "r58epn", "2 minutes ago by demo"],
];

export default function Scan() {
  const [text, setText] = useState("cable");
  const [filter, setFilter] = useState("");
  const shown = matches.filter((m) => `${m.name} ${m.tag}`.toLowerCase().includes(filter.toLowerCase()));

  return (
    <Shell active="#/scan">
      <Grid gridDefinition={[{ colspan: 5 }, { colspan: 7 }]}>
        <SpaceBetween size="l">
          <Container header={<Header variant="h1">Scan</Header>}>
            <SpaceBetween size="xs">
              <Button fullWidth iconSvg={<AppIcon name="scan" />}>Open camera</Button>
              <Grid gridDefinition={[{ colspan: 9 }, { colspan: 3 }]}>
                <Input
                  type="search"
                  ariaLabel="Code, name or serial"
                  placeholder="Code, name or serial"
                  value={text}
                  onChange={({ detail }) => setText(detail.value)}
                />
                <Button variant="primary" fullWidth>Find</Button>
              </Grid>
            </SpaceBetween>
          </Container>
          <Cards
            items={shown}
            cardsPerRow={[{ cards: 1 }]}
            header={<Header counter="(4)">4 things match “cable”. Choose one.</Header>}
            filter={
              <TextFilter filteringText={filter} filteringAriaLabel="Name" onChange={({ detail }) => setFilter(detail.filteringText)} />
            }
            pagination={<Pagination currentPageIndex={1} pagesCount={1} />}
            preferences={<CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" />}
            cardDefinition={{
              header: (m) => (
                <SpaceBetween direction="horizontal" size="xs" alignItems="center">
                  <Name name={m.name} tag={m.tag} icon={m.icon} color={m.color} />
                  <Badge>{m.type}</Badge>
                  {m.unverified && <Badge color="severity-medium">Unverified</Badge>}
                </SpaceBetween>
              ),
              sections: [{ id: "path", content: (m) => <BreadcrumbGroup items={m.path.map((p) => ({ ...p, href: "#/places" }))} /> }],
            }}
          />
        </SpaceBetween>
        <Table
          items={activity}
          variant="container"
          contentDensity="compact"
          wrapLines
          header={<Header>Recent activity</Header>}
          footer={<Button variant="link">Show older</Button>}
          columnDefinitions={[
            { id: "name", header: "Name", width: 250, cell: ([name, tag]) => <Name name={name} tag={tag} /> },
            {
              id: "what",
              header: "",
              cell: ([, , what, tag]) => (
                <>
                  {what} {tag && <Box variant="small" display="inline">#{tag}</Box>}
                </>
              ),
            },
            { id: "when", header: "", width: 180, cell: ([, , , , when]) => when },
          ]}
        />
      </Grid>
    </Shell>
  );
}
