import Alert from "@cloudscape-design/components/alert";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator, { type StatusIndicatorProps } from "@cloudscape-design/components/status-indicator";
import Table, { type TableProps } from "@cloudscape-design/components/table";
import TextFilter from "@cloudscape-design/components/text-filter";
import { useState, type ComponentProps } from "react";
import { Name } from "../parts";
import { Shell } from "../Shell";

type Thing = ComponentProps<typeof Name>;
interface Row {
  thing: Thing;
  where?: Thing;
  lead?: string;
  quantity: string;
  status: string;
  type: StatusIndicatorProps.Type;
}

const thing = (name: string, tag: string, icon: Thing["icon"], color?: Thing["color"], elevation?: string): Thing => ({ name, tag, icon, color, elevation });
const plain = (name: string, tag: string): Thing => ({ name, tag });

const missing: Row[] = [
  { thing: thing("Ethernet cable, 10 m", "mzs67n", "asset"), where: plain("Cable tote", "jk6nr5"), quantity: "1", status: "Unverified", type: "warning" },
  { thing: thing("Duct tape", "h89fs9", "consumable"), where: plain("Workbench drawer", "6c3w98"), quantity: "2 left", status: "Unverified", type: "warning" },
];
const low: Row[] = [
  { thing: thing("Paper towels", "57m7ru", "consumable"), lead: "Last in", where: plain("Pantry shelf", "r58epn"), quantity: "", status: "Out", type: "error" },
  { thing: thing("Drywall anchors", "j5kjym", "consumable"), where: plain("Hardware tote", "cjzk62"), quantity: "Low", status: "Stored", type: "success" },
];
const inUse: Row[] = [{ thing: thing("Cordless drill", "snuq3r", "asset"), where: plain("Workbench drawer", "6c3w98"), quantity: "1", status: "In use", type: "info" }];
const unplaced: Row[] = [{ thing: thing("Label maker", "ddz5wt", "asset"), lead: "No location recorded", quantity: "1", status: "Stored", type: "success" }];
const forSale: Row[] = [{ thing: thing("Old monitor", "6b9au4", "asset"), where: plain("Garage", "r4nv4x"), quantity: "1", status: "To sell", type: "pending" }];

const count: { thing: Thing; where?: Thing; items: string }[] = [
  { thing: thing("Garage", "r4nv4x", "location"), where: plain("House", "z6ef3e"), items: "4" },
  { thing: thing("Car", "ch9fr9", "location"), items: "2" },
  { thing: thing("Bottom shelf", "r8c92k", "bin", undefined, "U5"), where: plain("Storage rack", "ta34b8"), items: "4" },
  { thing: thing("Pantry shelf", "r58epn", "bin"), where: plain("Kitchen", "zm96e8"), items: "2" },
  { thing: thing("Hardware tote", "cjzk62", "bin", "gray"), where: plain("U20 Middle shelf", "kned5c"), items: "2" },
  { thing: thing("Winter gear", "q3rqhd", "bin", "green"), where: plain("Garage", "r4nv4x"), items: "1" },
  { thing: thing("Adapter pouch", "mx5yuk", "bin"), where: plain("Cable tote", "jk6nr5"), items: "1" },
  { thing: thing("Roadside tote", "hsc85s", "bin", "red"), where: plain("Car", "ch9fr9"), items: "2" },
  { thing: thing("Brushes and rollers", "qn6m7y", "bin", "yellow"), where: plain("Level 2", "r9rdnd"), items: "1" },
  { thing: thing("Level 4", "c3pswv", "level"), where: plain("Metal rack 2", "74ub9a"), items: "2" },
];

export interface Event {
  name: string;
  tag: string;
  text: string;
  to?: string;
  when: string;
}

const event = (name: string, tag: string, text: string, when: string, to?: string): Event => ({ name, tag, text, when: when + " by demo", to });

export const events: Event[] = [
  event("Multimeter", "y8tpy4", "Lent to Robin · Due Jan 10, 2027 · For the thermostat", "just now"),
  event("Picnic blankets", "vp2c4d", "Added stone bin to Metal rack 2, Level 1", "1 minute ago", "b36rn4"),
  event("Camp kitchen", "9uvyah", "Added gray bin to Metal rack 2, Level 2", "1 minute ago", "87gbmm"),
  event("AA batteries", "ghevu5", "Added to Lanterns", "1 minute ago", "gu6q26"),
  event("Lanterns", "gu6q26", "Added red bin to Metal rack 2, Level 2", "1 minute ago", "87gbmm"),
  event("Rain poncho, large", "t3exu2", "Added to Rain ponchos", "1 minute ago", "kat2vz"),
  event("Rain ponchos", "kat2vz", "Added yellow bin to Metal rack 2, Level 3", "1 minute ago", "m59dmg"),
  event("Cooler", "rc45bp", "Added blue bin to Metal rack 2, Level 3", "1 minute ago", "m59dmg"),
  event("Roadside tote", "hsc85s", "Set bin color to red", "2 minutes ago"),
  event("Model trains", "xm42ut", "Set bin color to brown", "2 minutes ago"),
  event("Kites", "nsyr7u", "Set bin color to red", "2 minutes ago"),
  event("Tent", "qcms6g", "Set bin color to green", "2 minutes ago"),
  event("Sleeping bags", "2ch3bt", "Set bin color to orange", "2 minutes ago"),
  event("Brushes and rollers", "qn6m7y", "Set bin color to yellow", "2 minutes ago"),
  event("Winter gear", "q3rqhd", "Set bin color to green", "2 minutes ago"),
  event("Hardware tote", "cjzk62", "Set bin color to gray", "2 minutes ago"),
  event("Cable tote", "jk6nr5", "Set bin color to blue", "2 minutes ago"),
  event("Lentil soup, can", "n5xasr", "Added to Soup tote", "2 minutes ago", "p66mv5"),
  event("Tomato soup, can", "9u95zc", "Added to Soup tote", "2 minutes ago", "p66mv5"),
  event("Soup tote", "p66mv5", "Added red bin to Pantry shelf", "2 minutes ago", "r58epn"),
];

export const Activity = ({ rows }: { rows: Event[] }) => (
  <List
    title="Recent activity"
    link="All"
    items={rows}
    columns={[
      { id: "name", header: "Name", cell: (e: Event) => <Name name={e.name} tag={e.tag} />, width: 190 },
      { id: "activity", header: "Activity", cell: (e) => <>{e.text} {e.to && <Box variant="small" display="inline">#{e.to}</Box>}</> },
      { id: "when", header: "When", cell: (e) => <Box color="text-body-secondary">{e.when}</Box>, width: 180 },
    ]}
  />
);

function List<T>({ title, items, columns, counter, link, small }: { title: string; items: T[]; columns: TableProps.ColumnDefinition<T>[]; counter?: string; link?: string; small?: boolean }) {
  const [filter, setFilter] = useState("");
  return (
    <Table
      items={items}
      columnDefinitions={columns}
      wrapLines
      contentDensity="compact"
      header={
        <Header variant="h2" counter={counter && "(" + counter + ")"} actions={
            <SpaceBetween direction="horizontal" size="xs">
              {link && <Button href="#/history">{link}</Button>}
              {small && <CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" />}
            </SpaceBetween>
          }>
          {title}
        </Header>
      }
      filter={!small && <TextFilter filteringText={filter} filteringPlaceholder="Name, serial, tag or bin code" filteringAriaLabel="Search" onChange={({ detail }) => setFilter(detail.filteringText)} />}
      pagination={!small && <Pagination currentPageIndex={1} pagesCount={1} />}
      preferences={!small && <CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" />}
    />
  );
}

const rowColumns: TableProps.ColumnDefinition<Row>[] = [
  { id: "name", header: "Name", cell: (r) => <Name {...r.thing} />, width: 215 },
  { id: "where", header: "Where", cell: (r) => <>{r.lead} {r.where && <Name {...r.where} />}</> },
  { id: "quantity", header: "Qty", cell: (r) => (r.quantity === "Low" ? <StatusIndicator type="warning">Low</StatusIndicator> : r.quantity), width: 80 },
  { id: "status", header: "Status", cell: (r) => <StatusIndicator type={r.type}>{r.status}</StatusIndicator>, width: 125 },
];

const Things = ({ title, rows }: { title: string; rows: Row[] }) => <List title={title} counter={String(rows.length)} items={rows} columns={rowColumns} small />;

const reminders = [
  { title: "Weekend trip", text: ["4 to gather"], type: "info", href: "#/picks" },
  { title: "Lot dates", text: ["1 past", "0 soon"], type: "warning", href: "#/list/dates" },
  { title: "Lent out", text: ["1 loan"], type: "info", href: "#/loans" },
] as const;

const Reminder = ({ title, text, type, href }: (typeof reminders)[number]) => (
  <Alert type={type} action={<Button iconName="angle-right" variant="icon" href={href} ariaLabel={title} />}>
    <SpaceBetween direction="horizontal" size="s">
      <Box fontWeight="bold">{title}</Box>
      {text.map((t) => (
        <span key={t}>{t}</span>
      ))}
    </SpaceBetween>
  </Alert>
);

const lists = [
  ["Unverified or lost", "2"],
  ["Running low or out", "2"],
  ["In use", "1"],
  ["No location recorded", "1"],
  ["To sell", "1"],
  ["Sold, given away or thrown out", "1"],
];

function PhoneHome() {
  return (
    <SpaceBetween size="s">
      <Grid gridDefinition={[{ colspan: 4 }, { colspan: 4 }, { colspan: 4 }]}>
        <Button variant="primary" fullWidth href="#/move">Move</Button>
        <Button fullWidth href="#/stow">Stow</Button>
        <Button fullWidth iconName="add-plus" href="#/add">Add</Button>
      </Grid>
      <SpaceBetween size="xxs">
        {reminders.map((r) => (
          <Reminder key={r.title} {...r} />
        ))}
      </SpaceBetween>
      <Alert type="info" action={<Button iconName="angle-right" variant="icon" href="#/count" ariaLabel="Count" />}>
        <Box fontWeight="bold">
          Count Garage <Box variant="small" display="inline">#r4nv4x</Box> next
        </Box>
        <Box color="text-body-secondary">Never counted</Box>
      </Alert>
      <Table
        items={lists}
        columnDefinitions={[
          { id: "name", header: "Name", cell: ([name]) => <Link href="#/places">{name}</Link> },
          { id: "count", header: "Quantity", cell: ([, n]) => <Box fontWeight="bold">{n}</Box>, width: 100 },
        ]}
      />
    </SpaceBetween>
  );
}

export default function Home() {
  if (window.innerWidth <= 688)
    return (
      <Shell active="#/home">
        <PhoneHome />
      </Shell>
    );
  return (
    <Shell active="#/home">
      <SpaceBetween size="s">
        <Grid gridDefinition={[{ colspan: 4 }, { colspan: 4 }, { colspan: 4 }]}>
          {reminders.map((r) => (
            <Reminder key={r.title} {...r} />
          ))}
        </Grid>
        <Grid gridDefinition={[{ colspan: { default: 12, s: 6 } }, { colspan: { default: 12, s: 6 } }]}>
          <SpaceBetween size="s">
            <Things title="Unverified or lost" rows={missing} />
            <Things title="Running low or out" rows={low} />
            <List
              title="Count next"
              counter="22"
              link="All 22"
              items={count}
              columns={[
                { id: "name", header: "Name", cell: (r) => <Name {...r.thing} />, width: 215 },
                { id: "where", header: "Where", cell: (r) => (r.where ? <Name {...r.where} /> : "On its own") },
                { id: "quantity", header: "Qty", cell: (r) => r.items, width: 70 },
                { id: "counted", header: "Last counted", cell: () => <StatusIndicator type="pending">Never</StatusIndicator>, width: 130 },
              ]}
            />
          </SpaceBetween>
          <SpaceBetween size="s">
            <Activity rows={events.slice(0, 10)} />
            <Things title="In use" rows={inUse} />
            <Things title="No location recorded" rows={unplaced} />
            <Things title="To sell" rows={forSale} />
          </SpaceBetween>
        </Grid>
      </SpaceBetween>
    </Shell>
  );
}
