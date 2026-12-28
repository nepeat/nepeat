import Badge from "@cloudscape-design/components/badge";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import ContentLayout from "@cloudscape-design/components/content-layout";
import Cards from "@cloudscape-design/components/cards";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import Input from "@cloudscape-design/components/input";
import Pagination from "@cloudscape-design/components/pagination";
import SpaceBetween from "@cloudscape-design/components/space-between";
import Table from "@cloudscape-design/components/table";
import TextFilter from "@cloudscape-design/components/text-filter";
import Wizard from "@cloudscape-design/components/wizard";
import { useState } from "react";
import { AppIcon, Name } from "../parts";
import { Shell } from "../Shell";

const activity: string[][] = [
  ["Multimeter", "y8tpy4", "Lent to Robin · Due Jan 10, 2027 · For the thermostat", "just now by demo"],
  ["Picnic blankets", "vp2c4d", "Added stone bin to Metal rack 2, Level 1 #b36rn4", "1 minute ago by demo"],
  ["Camp kitchen", "9uvyah", "Added gray bin to Metal rack 2, Level 2 #87gbmm", "1 minute ago by demo"],
  ["AA batteries", "ghevu5", "Added to Lanterns #gu6q26", "1 minute ago by demo"],
  ["Lanterns", "gu6q26", "Added red bin to Metal rack 2, Level 2 #87gbmm", "1 minute ago by demo"],
  ["Rain poncho, large", "t3exu2", "Added to Rain ponchos #kat2vz", "1 minute ago by demo"],
  ["Rain ponchos", "kat2vz", "Added yellow bin to Metal rack 2, Level 3 #m59dmg", "1 minute ago by demo"],
  ["Cooler", "rc45bp", "Added blue bin to Metal rack 2, Level 3 #m59dmg", "1 minute ago by demo"],
  ["Roadside tote", "hsc85s", "Set bin color to red", "2 minutes ago by demo"],
  ["Model trains", "xm42ut", "Set bin color to brown", "2 minutes ago by demo"],
  ["Kites", "nsyr7u", "Set bin color to red", "2 minutes ago by demo"],
  ["Tent", "qcms6g", "Set bin color to green", "2 minutes ago by demo"],
  ["Sleeping bags", "2ch3bt", "Set bin color to orange", "2 minutes ago by demo"],
  ["Brushes and rollers", "qn6m7y", "Set bin color to yellow", "2 minutes ago by demo"],
  ["Winter gear", "q3rqhd", "Set bin color to green", "2 minutes ago by demo"],
  ["Hardware tote", "cjzk62", "Set bin color to gray", "2 minutes ago by demo"],
  ["Cable tote", "jk6nr5", "Set bin color to blue", "2 minutes ago by demo"],
  ["Lentil soup, can", "n5xasr", "Added to Soup tote #p66mv5", "2 minutes ago by demo"],
  ["Tomato soup, can", "9u95zc", "Added to Soup tote #p66mv5", "2 minutes ago by demo"],
  ["Soup tote", "p66mv5", "Added red bin to Pantry shelf #r58epn", "2 minutes ago by demo"],
  ["Network card", "q2n77x", "Added to Bottom shelf #r8c92k", "4 days ago by demo"],
  ["Network card", "9tsdsj", "Added to Bottom shelf #r8c92k", "4 days ago by demo"],
  ["Network card", "uha6k5", "Added to Bottom shelf #r8c92k", "4 days ago by demo"],
  ["Desk lamp", "9ys29x", "Sold for $15.00", "5 days ago by demo"],
  ["Old monitor", "6b9au4", "Put up for sale", "6 days ago by demo"],
  ["Cordless drill", "snuq3r", "Taken into use", "3 days ago by demo"],
  ["Winter gear", "q3rqhd", "Moved from Top shelf#bm6psg to Garage#r4nv4x", "9 days ago by demo"],
  ["Middle shelf", "kned5c", "Counted: 2 confirmed, 0 found, 0 missing", "10 days ago by demo"],
  ["Workbench drawer", "6c3w98", "Counted: 2 confirmed, 0 found, 1 missing", "last month by demo"],
  ["Duct tape", "h89fs9", "Not seen when counting Workbench drawer#6c3w98, now unverified", "last month by demo"],
  ["Cable tote", "jk6nr5", "Counted: 2 confirmed, 0 found, 1 missing", "20 days ago by demo"],
  ["Ethernet cable, 10 m", "mzs67n", "Not seen when counting Cable tote#jk6nr5, now unverified", "20 days ago by demo"],
  ["Cable tote", "jk6nr5", "Counted: 3 confirmed, 0 found, 0 missing", "last month by demo"],
  ["Road flares", "rx6uge", "Added to Roadside tote #hsc85s", "2 months ago by demo"],
  ["Paper towels", "57m7ru", "Added to Pantry shelf #r58epn", "2 months ago by demo"],
  ["Cat food, salmon", "7k454j", "Added to Pantry shelf #r58epn", "2 months ago by demo"],
  ["Duct tape", "h89fs9", "Added to Workbench drawer #6c3w98", "2 months ago by demo"],
  ["Drywall anchors", "j5kjym", "Added to Hardware tote #cjzk62", "2 months ago by demo"],
  ["Wood screws, #8 x 1-1/4", "gyb9pd", "Added to Hardware tote #cjzk62", "2 months ago by demo"],
  ["Label maker", "ddz5wt", "Added", "2 months ago by demo"],
  ["Tire inflator", "rx96en", "Added to Car #ch9fr9", "2 months ago by demo"],
  ["Jumper cables", "85nf37", "Added to Roadside tote #hsc85s", "2 months ago by demo"],
  ["Snow boots", "xx6rxs", "Added to Winter gear #q3rqhd", "2 months ago by demo"],
  ["Desk lamp", "9ys29x", "Added to Garage #r4nv4x", "2 months ago by demo"],
  ["Old monitor", "6b9au4", "Added to Garage #r4nv4x", "2 months ago by demo"],
  ["Multimeter", "y8tpy4", "Added to Workbench drawer #6c3w98", "2 months ago by demo"],
  ["Cordless drill", "snuq3r", "Added to Workbench drawer #6c3w98", "2 months ago by demo"],
  ["USB-C to HDMI adapter", "ga6pfq", "Added to Adapter pouch #mx5yuk", "2 months ago by demo"],
  ["Ethernet cable, 10 m", "mzs67n", "Added to Cable tote #jk6nr5", "2 months ago by demo"],
  ["HDMI cable, 2 m", "nc8q9w", "Added to Cable tote #jk6nr5", "2 months ago by demo"],
];

const PAGE = 25;

export default function Move() {
  const [step, setStep] = useState(1);
  const [code, setCode] = useState("");
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(1);
  const found = activity.filter((row) => row.join(" ").toLowerCase().includes(filter.toLowerCase()));

  const chosen = (
    <Cards
      items={[{ name: "Winter gear" }]}
      cardsPerRow={[{ cards: 1 }]}
      cardDefinition={{
        header: () => <Name name="Winter gear" tag="q3rqhd" icon="bin" color="green" />,
        sections: [
          {
            id: "path",
            content: () => (
              <SpaceBetween direction="horizontal" size="xs" alignItems="center">
                <Name name="House" tag="z6ef3e" icon="location" href="#/places" />
                <Box>›</Box>
                <Name name="Garage" tag="r4nv4x" icon="location" href="#/places" />
              </SpaceBetween>
            ),
          },
          {
            id: "portable",
            content: () => (
              <Badge>
                <AppIcon name="portable" /> Portable
              </Badge>
            ),
          },
        ],
      }}
    />
  );

  return (
    <Shell active="#/move">
      <ContentLayout header={<Header variant="h1">Move</Header>}>
        <Grid gridDefinition={[{ colspan: { default: 12, m: 6 } }, { colspan: { default: 12, m: 6 } }]}>
          <Wizard
            activeStepIndex={step}
            onNavigate={({ detail }) => setStep(detail.requestedStepIndex)}
            i18nStrings={{
              stepNumberLabel: (n) => `Step ${n}`,
              collapsedStepsLabel: (n, total) => `Step ${n} of ${total}`,
              cancelButton: "Cancel",
              previousButton: "Previous",
              nextButton: "Next",
              submitButton: "Move",
              navigationAriaLabel: "Steps",
            }}
            steps={[
              { title: "What is moving?", content: chosen },
              {
                title: "Where to?",
                content: (
                  <SpaceBetween size="l">
                    {chosen}
                    <Button variant="inline-link" onClick={() => setStep(0)}>
                      Move something else
                    </Button>
                    <Button fullWidth iconSvg={<AppIcon name="camera" />}>
                      Open camera
                    </Button>
                    <Grid disableGutters gridDefinition={[{ colspan: 9 }, { colspan: 3 }]}>
                      <Input
                        ariaLabel="Code or name of the new place"
                        placeholder="Code or name of the new place"
                        value={code}
                        onChange={({ detail }) => setCode(detail.value)}
                      />
                      <Button variant="primary" fullWidth>
                        Find
                      </Button>
                    </Grid>
                    <Button fullWidth>Let it stand on its own</Button>
                  </SpaceBetween>
                ),
              },
            ]}
          />
          <Table
            variant="container"
            contentDensity="compact"
            items={found.slice((page - 1) * PAGE, page * PAGE)}
            header={<Header counter={`(${activity.length})`}>Recent activity</Header>}
            filter={
              <TextFilter
                filteringText={filter}
                filteringAriaLabel="Recent activity"
                onChange={({ detail }) => {
                  setFilter(detail.filteringText);
                  setPage(1);
                }}
              />
            }
            pagination={
              <Pagination
                currentPageIndex={page}
                pagesCount={Math.max(1, Math.ceil(found.length / PAGE))}
                onChange={({ detail }) => setPage(detail.currentPageIndex)}
              />
            }
            preferences={<CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" />}
            footer={<Box textAlign="center"><Button>Show older</Button></Box>}
            wrapLines
            columnDefinitions={[
              { id: "name", header: "", cell: ([name, tag]) => <Name name={name} tag={tag} /> },
              { id: "text", header: "", cell: (row) => row[2] },
              { id: "when", header: "", cell: (row) => row[3] },
            ]}
          />
        </Grid>
      </ContentLayout>
    </Shell>
  );
}
