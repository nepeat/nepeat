import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ButtonDropdown from "@cloudscape-design/components/button-dropdown";
import Container from "@cloudscape-design/components/container";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import LineChart from "@cloudscape-design/components/line-chart";
import Link from "@cloudscape-design/components/link";
import MixedLineBarChart from "@cloudscape-design/components/mixed-line-bar-chart";
import Pagination from "@cloudscape-design/components/pagination";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator, { type StatusIndicatorProps } from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import TextFilter from "@cloudscape-design/components/text-filter";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import { useCollection } from "@cloudscape-design/collection-hooks";
import { Shell } from "../Shell";

type State = "In alarm" | "OK" | "Insufficient data";

interface Alarm {
  name: string;
  state: State;
  updated: string;
  conditions: string;
  actions: string;
}

const alarm = (name: string, state: State, updated: string, conditions: string, actions: string): Alarm => ({ name, state, updated, conditions, actions });

const alarms: Alarm[] = [
  alarm("ChiliMacBestBy-Critical", "In alarm", "2026-10-03 06:00:12", "BestByDaysRemaining < 0 for 1 datapoints within 1 day", "Notification sent to a phone in a drawer"),
  alarm("BasementHumidity-High", "In alarm", "2026-12-27 22:41:09", "RelativeHumidity > 60 for 3 datapoints within 15 minutes", "Notification sent to a phone in a drawer"),
  alarm("soup-prod-LidOpen-TooLong", "In alarm", "2026-12-28 04:12:55", "LidState >= 1 for 45 datapoints within 45 minutes", "Auto Scaling: request a second person to close it"),
  alarm("soup-prod-old-DO-NOT-DELETE-Touched", "In alarm", "2026-11-26 17:03:30", "HandProximity > 0 for 1 datapoints within 1 minute", "Email to an address nobody checks"),
  alarm("winter-coats-Retrieval-Latency", "In alarm", "2026-12-21 07:55:01", "SecondsToFindTheOtherGlove > 600 for 1 datapoints within 1 day", "Shout up the stairs"),
  alarm("unknown-legacy-Heartbeat", "Insufficient data", "2021-04-17 00:00:00", "AnyoneKnowsWhatIsInIt < 1 for 1 datapoints within 5 years", "No actions"),
  alarm("christmas-StatusCheckFailed", "Insufficient data", "2026-01-06 09:30:44", "StatusCheckFailed >= 1 for 2 datapoints within 10 minutes", "Recover this bin (next November)"),
  alarm("flashlight-BatteryLevel-Low", "Insufficient data", "2026-09-14 19:22:18", "BatteryPercent < 20 for 1 datapoints within 1 hour", "Notification sent to the flashlight"),
  alarm("sump-pump-Invocations-Zero", "Insufficient data", "2026-12-27 23:58:02", "Invocations < 1 for 1 datapoints within 1 hour", "Notification sent to a phone in a drawer"),
  alarm("misc-cables-Entanglement", "OK", "2019-03-02 21:14:00", "KnotCount > 400 for 1 datapoints within 1 day", "Notification sent to a phone in a drawer"),
  alarm("test2-CPUUtilization", "OK", "2022-06-30 23:58:40", "CPUUtilization > 80 for 1 datapoints within 5 minutes", "Page on-call (basement-admin)"),
  alarm("BillingEstimatedCharges-Totes", "OK", "2026-12-01 00:00:05", "EstimatedCharges > 40 USD for 1 datapoints within 6 hours", "Notification sent to the other adult"),
];

const indicator: Record<State, StatusIndicatorProps.Type> = { "In alarm": "error", OK: "success", "Insufficient data": "pending" };

const day = (d: number) => new Date(2026, 11, d);
const dayLabel = (d: Date) => `12/${d.getDate()}`;
const humidity = [48, 51, 50, 54, 57, 59, 63, 66, 71, 78, 86, 94, 100].map((y, i) => ({ x: day(16 + i), y }));
const lid = [0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 1, 1].flatMap((y, i) => [
  { x: new Date(2026, 11, 28, i), y },
  { x: new Date(2026, 11, 28, i, 59), y },
]);
const walked = [14, 22, 9, 31, 47, 26, 63].map((y, i) => ({ x: `12/${22 + i}`, y }));

const chart = { height: 130, hideFilter: true, statusType: "finished" as const };

export default function CloudWatch() {
  const { items, collectionProps, filterProps, paginationProps, filteredItemsCount } = useCollection(alarms, {
    filtering: {},
    sorting: {},
    pagination: { pageSize: 12 },
    selection: {},
  });
  const count = (s: State) => alarms.filter((a) => a.state === s).length;

  return (
    <Shell
      service="cloudwatch"
      active="#/cloudwatch"
      crumbs={["Alarms"]}
      contentType="table"
      hideNavigation
      flash={[{ type: "info", content: "You are using the new alarms experience. Some features, including turning alarms off, are only available in the old experience.", action: <Button>Switch to old experience</Button> }]}
    >
      <SpaceBetween size="s">
        <Grid gridDefinition={[{ colspan: 4 }, { colspan: 4 }, { colspan: 4 }]}>
          <Container header={<Header variant="h3" description="us-basement-1a, average, 1 day">Relative humidity (%)</Header>}>
            <LineChart
              {...chart}
              ariaLabel="Humidity"
              xScaleType="time"
              yDomain={[0, 100]}
              series={[
                { title: "Basement", type: "line", data: humidity },
                { title: "Alarm threshold (60%)", type: "threshold", y: 60 },
              ]}
              i18nStrings={{ xTickFormatter: dayLabel }}
            />
          </Container>
          <Container header={<Header variant="h3" description="soup-prod, maximum, 1 minute. 1 = open">Lid state</Header>}>
            <LineChart
              {...chart}
              ariaLabel="Lid state"
              xScaleType="time"
              yDomain={[0, 1.2]}
              series={[{ title: "soup-prod lid (no one has been downstairs)", type: "line", data: lid }]}
              i18nStrings={{ xTickFormatter: (d) => `${(d as Date).getHours()}:00`, yTickFormatter: (v) => (v === 0 || v === 1 ? String(v) : "") }}
            />
          </Container>
          <Container header={<Header variant="h3" description="Average per successful lookup, in meters">Distance walked per scissors lookup</Header>}>
            <MixedLineBarChart
              {...chart}
              ariaLabel="Distance walked"
              xScaleType="categorical"
              yDomain={[0, 70]}
              series={[
                { title: "Meters walked", type: "bar", data: walked },
                { title: "Distance to kitchen drawer", type: "threshold", y: 4 },
              ]}
            />
          </Container>
        </Grid>
        <Table
          {...collectionProps}
          contentDensity="compact"
          variant="container"
          selectionType="multi"
          trackBy="name"
          items={items}
          header={
            <Header
              counter={`(${alarms.length})`}
              info={<Link variant="info">Info</Link>}
              description={
                <>
                  <StatusIndicator type="error">{count("In alarm")} In alarm</StatusIndicator>{"\u2003"}
                  <StatusIndicator type="success">{count("OK")} OK</StatusIndicator>{"\u2003"}
                  <StatusIndicator type="pending">{count("Insufficient data")} Insufficient data</StatusIndicator>
                </>
              }
              actions={
                <SpaceBetween direction="horizontal" size="xs">
                  <Button iconName="refresh" ariaLabel="Refresh" />
                  <ButtonDropdown items={[{ id: "snooze", text: "Snooze until spring" }, { id: "delete", text: "Delete", disabled: true, disabledReason: "Requires approval from the household" }]}>Actions</ButtonDropdown>
                  <Button variant="primary">Create alarm</Button>
                </SpaceBetween>
              }
            >
              Alarms
            </Header>
          }
          filter={<TextFilter {...filterProps} filteringPlaceholder="Search alarms by name or regret" countText={`${filteredItemsCount} matches`} />}
          pagination={<Pagination {...paginationProps} />}
          preferences={<CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" preferences={{ pageSize: 12 }} />}
          columnDefinitions={[
            { id: "name", header: "Name", sortingField: "name", cell: (a) => <Link href="#/cloudwatch">{a.name}</Link> },
            { id: "state", header: "State", sortingField: "state", cell: (a) => <StatusIndicator type={indicator[a.state]}>{a.state}</StatusIndicator> },
            { id: "updated", header: "Last state update", sortingField: "updated", cell: (a) => a.updated },
            { id: "conditions", header: "Conditions", cell: (a) => a.conditions },
            { id: "actions", header: "Actions", cell: (a) => a.actions },
          ]}
        />
      </SpaceBetween>
    </Shell>
  );
}
