import BarChart from "@cloudscape-design/components/bar-chart";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ButtonDropdown from "@cloudscape-design/components/button-dropdown";
import Container from "@cloudscape-design/components/container";
import Header from "@cloudscape-design/components/header";
import Icon from "@cloudscape-design/components/icon";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import ProgressBar from "@cloudscape-design/components/progress-bar";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table, { type TableProps } from "@cloudscape-design/components/table";
import type { ReactNode } from "react";
import { type Glyph, type ServiceColor, ServiceIcon } from "../console/icons";
import { services } from "../nav";
import { Name } from "../parts";
import { Shell } from "../Shell";
import css from "./Home.module.css";

const Widget = ({ title, counter, footer, href, children }: { title: string; counter?: string; footer: string; href: string; children: ReactNode }) => (
  <Container
    fitHeight
    header={
      <Header
        variant="h2"
        counter={counter}
        info={<Link variant="info">Info</Link>}
        actions={
          <ButtonDropdown
            variant="icon"
            ariaLabel={title + " widget actions"}
            expandToViewport
            items={[
              { id: "move", text: "Move widget" },
              { id: "resize", text: "Resize widget" },
              { id: "remove", text: "Remove widget" },
            ]}
          />
        }
      >
        <span className={css.handle}>
          <Icon name="drag-indicator" />
        </span>
        {title}
      </Header>
    }
    footer={
      <Box textAlign="center">
        <Link href={href}>{footer}</Link>
      </Box>
    }
  >
    {children}
  </Container>
);

function Rows<T>({ items, columns, label }: { items: T[]; columns: TableProps.ColumnDefinition<T>[]; label: string }) {
  return <Table wrapLines variant="embedded" contentDensity="compact" items={items} columnDefinitions={columns} ariaLabels={{ tableLabel: label }} />;
}

const visited: [string, Glyph, ServiceColor, string][] = [
  ["Resource Explorer", "search", "pink", "#/find"],
  ["Elastic Thing Cloud", "chip", "orange", "#/thing"],
  ["S3", "bucket", "green", "#/bin"],
  ["VPH", "network", "purple", "#/places"],
  ["CodePick", "pipeline", "blue", "#/picks"],
  ["AWS Count", "check", "pink", "#/count"],
  ["Label Batch", "printer", "orange", "#/labels"],
  ["Rekollection", "camera", "teal", "#/scan"],
  ["Parcel Family", "truck", "green", "#/orders"],
  ["AWS Households", "people", "red", "#/admin"],
];

const applications = [
  { name: "Metal rack 2", href: "#/shelf", zone: "us-house-1a", things: "8" },
  { name: "Storage rack", href: "#/places", zone: "us-house-1a", things: "3" },
  { name: "Pantry shelf", href: "#/places", zone: "us-house-1c", things: "2" },
  { name: "Roadside tote", href: "#/bin", zone: "us-house-1-car-1", things: "2" },
];

const gather = [
  { name: "Jumper cables", tag: "85nf37", from: "Roadside tote" },
  { name: "Road flares", tag: "rx6uge", from: "Roadside tote" },
  { name: "Tent", tag: "qcms6g", from: "Metal rack 2, Level 1" },
  { name: "Duct tape", tag: "h89fs9", from: "Workbench drawer" },
];

const health = [
  { name: "Ethernet cable, 10 m", tag: "mzs67n", type: "warning", status: "Unverified" },
  { name: "Duct tape", tag: "h89fs9", type: "warning", status: "Unverified" },
  { name: "Paper towels", tag: "57m7ru", type: "error", status: "Out" },
  { name: "Drywall anchors", tag: "j5kjym", type: "warning", status: "Low" },
  { name: "Tomato soup, can", tag: "9u95zc", type: "error", status: "Past best-by Nov 30, 2026" },
] as const;

const stock = [
  { x: "Cat food", y: 18 },
  { x: "Tomato", y: 6 },
  { x: "Lentil", y: 3 },
  { x: "Tape", y: 2 },
  { x: "Towels", y: 0 },
];

const counts = [
  { name: "Garage", tag: "r4nv4x", things: "4" },
  { name: "Car", tag: "ch9fr9", things: "2" },
  { name: "Bottom shelf", tag: "r8c92k", things: "4" },
  { name: "Pantry shelf", tag: "r58epn", things: "2" },
  { name: "Hardware tote", tag: "cjzk62", things: "2" },
  { name: "Winter gear", tag: "q3rqhd", things: "1" },
  { name: "Adapter pouch", tag: "mx5yuk", things: "1" },
];

const trail = [
  { event: "LendThing", name: "Multimeter", time: "Just now" },
  { event: "PutBin", name: "Picnic blankets", time: "1 minute ago" },
  { event: "PutBin", name: "Camp kitchen", time: "1 minute ago" },
  { event: "StowThing", name: "AA batteries", time: "1 minute ago" },
  { event: "PutBin", name: "Lanterns", time: "1 minute ago" },
  { event: "PutBinTagging", name: "Roadside tote", time: "2 minutes ago" },
];

const other = [
  { label: "In use", value: <Link href="#/list/in_use">1</Link> },
  { label: "No location", value: <Link href="#/list/unplaced">1</Link> },
  { label: "To sell", value: <Link href="#/list/for_sale">1</Link> },
  { label: "Gone", value: <Link href="#/list/gone">1</Link> },
];

export default function Home() {
  const phone = window.innerWidth <= 688;
  const actions = (
    <SpaceBetween direction="horizontal" size="xs">
      {!phone && <Box color="text-body-secondary" padding={{ top: "xxs" }}>Last updated less than a minute ago</Box>}
      {!phone && <Button iconName="refresh" ariaLabel="Refresh" />}
      {!phone && <Button iconName="add-plus">Add widgets</Button>}
      <Button href="#/move">Move</Button>
      <Button href="#/stow">Stow</Button>
      <Button variant="primary" href="#/add">
        Add thing
      </Button>
    </SpaceBetween>
  );
  return (
    <Shell service={services.console} active="#/home" hideNavigation>
      <SpaceBetween size="s">
        <Header variant="h1" info={<Link variant="info">Info</Link>} actions={actions}>
          Console Home
        </Header>
        <div className={css.widgets}>
          <div className={css.column}>
            <Widget title="Recently visited" footer="View all services" href="#/find">
              <div className={css.services}>
                {visited.map(([name, glyph, color, href]) => (
                  <a key={name} href={href}>
                    <ServiceIcon glyph={glyph} color={color} size={20} />
                    {name}
                  </a>
                ))}
              </div>
            </Widget>
            <Widget title="Applications" counter="(4)" footer="Go to myApplications" href="#/places">
              <Rows
                label="Applications"
                items={applications}
                columns={[
                  { id: "name", header: "Name", cell: (r) => <Link href={r.href}>{r.name}</Link> },
                  { id: "zone", header: "Zone", cell: (r) => r.zone },
                  { id: "things", header: "Things", cell: (r) => r.things, width: 90 },
                ]}
              />
            </Widget>
            <Widget title="Weekend trip" counter="(4 to gather)" footer="Go to CodePick" href="#/picks">
              <Rows
                label="Weekend trip"
                items={gather}
                columns={[
                  { id: "name", header: "Thing", cell: (r) => <Name name={r.name} tag={r.tag} /> },
                  { id: "from", header: "Gather from", cell: (r) => r.from },
                ]}
              />
            </Widget>
          </div>
          <div className={css.column}>
            <Widget title="Health" footer="Go to Health Dashboard" href="#/list/missing">
              <div className={css.stats}>
                {[
                  ["Unverified or lost", "2", "#/list/missing"],
                  ["Running low or out", "2", "#/list/low"],
                  ["Lot dates past", "1", "#/list/dates"],
                ].map(([label, value, href]) => (
                  <div key={label}>
                    <Box variant="awsui-key-label">{label}</Box>
                    <a href={href} style={{ textDecoration: "none" }}>
                      <span className={css.big}>{value}</span>
                    </a>
                  </div>
                ))}
              </div>
              <SpaceBetween size="xxs">
                <Rows
                  label="Health events"
                  items={[...health]}
                  columns={[
                    { id: "name", header: "Affected resource", cell: (r) => <Name name={r.name} tag={r.tag} /> },
                    { id: "status", header: "Event", cell: (r) => <StatusIndicator type={r.type}>{r.status}</StatusIndicator> },
                  ]}
                />
                <SpaceBetween direction="horizontal" size="m">
                  {other.map(({ label, value }) => (
                    <span key={label}>
                      {label} {value}
                    </span>
                  ))}
                </SpaceBetween>
              </SpaceBetween>
            </Widget>
            <Widget title="Cost and usage: pantry units" footer="Go to Pantry Cost Management" href="#/list/low">
              <SpaceBetween size="s">
              <KeyValuePairs
                columns={2}
                items={[
                  { label: "Month-to-date cost", value: "$0.00" },
                  { label: "Forecast for December 31", value: "Paper towels remain out" },
                ]}
              />
              <BarChart
                series={[{ title: "Left in the pantry", type: "bar", data: stock }]}
                xDomain={stock.map((s) => s.x)}
                yDomain={[0, 20]}
                xScaleType="categorical"
                height={60}
                hideFilter
                hideLegend
                ariaLabel="Units left in the pantry"
              />
              </SpaceBetween>
            </Widget>
            <Widget title="Lent out" counter="(1)" footer="View all Spot requests" href="#/list/loans">
              <Rows
                label="Lent out"
                items={[{}]}
                columns={[
                  { id: "name", header: "Thing", cell: () => <Name name="Multimeter" tag="y8tpy4" /> },
                  { id: "who", header: "Principal", cell: () => "Robin" },
                  { id: "due", header: "Due", cell: () => "Jan 10, 2027" },
                  { id: "for", header: "Purpose", cell: () => "Thermostat" },
                ]}
              />
            </Widget>
          </div>
          <div className={css.column}>
            <Widget title="Count next" counter="(22)" footer="Go to AWS Count" href="#/count">
              <SpaceBetween size="xs">
                <ProgressBar value={8} label="Compliance score" additionalInfo="2 of 24 places counted. Required: counted-at-least-once." />
                <Rows
                  label="Count next"
                  items={counts}
                  columns={[
                    { id: "name", header: "Place", cell: (r) => <Name name={r.name} tag={r.tag} href="#/count" /> },
                    { id: "things", header: "Things", cell: (r) => r.things, width: 75 },
                    { id: "status", header: "Status", cell: () => <StatusIndicator type="error">Never counted</StatusIndicator>, minWidth: 165 },
                  ]}
                />
              </SpaceBetween>
            </Widget>
            <Widget title="Recent activity" footer="View CloudTrail event history" href="#/history">
              <Rows
                label="Recent activity"
                items={trail}
                columns={[
                  { id: "event", header: "Event name", cell: (r) => <Link href="#/history">{r.event}</Link> },
                  { id: "name", header: "Resource name", cell: (r) => r.name },
                  { id: "time", header: "Event time", cell: (r) => r.time },
                ]}
              />
            </Widget>
          </div>
        </div>
      </SpaceBetween>
    </Shell>
  );
}
