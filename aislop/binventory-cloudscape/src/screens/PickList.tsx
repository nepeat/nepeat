import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ButtonDropdown from "@cloudscape-design/components/button-dropdown";
import CopyToClipboard from "@cloudscape-design/components/copy-to-clipboard";
import Header from "@cloudscape-design/components/header";
import Link from "@cloudscape-design/components/link";
import SpaceBetween from "@cloudscape-design/components/space-between";
import SplitPanel from "@cloudscape-design/components/split-panel";
import StatusIndicator, { type StatusIndicatorProps } from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import Tabs from "@cloudscape-design/components/tabs";
import TextFilter from "@cloudscape-design/components/text-filter";
import { Fragment, useState } from "react";
import { AppIcon, Name } from "../parts";
import { services } from "../nav";
import { Shell } from "../Shell";
import css from "./PickList.module.css";

type State = "Succeeded" | "In progress" | "Failed" | "Didn't run";

const indicator: Record<State, StatusIndicatorProps.Type> = { Succeeded: "success", "In progress": "in-progress", Failed: "error", "Didn't run": "stopped" };

const Status = ({ state }: { state: State }) => <StatusIndicator type={indicator[state]}>{state}</StatusIndicator>;

interface Action {
  name: string;
  thing: string;
  id: string;
  provider: string;
  from: string;
  state: State;
  when: string;
  message?: string;
}

interface Stage {
  name: string;
  state: State;
  execution: string;
  actions: Action[];
}

const action = (name: string, thing: string, id: string, provider: string, from: string, state: State, when: string, message?: string): Action => ({
  name,
  thing,
  id,
  provider,
  from,
  state,
  when,
  message,
});

const stages: Stage[] = [
  {
    name: "Source",
    state: "Succeeded",
    execution: "7c1f4a2e",
    actions: [action("PickList", "Weekend trip", "6 things", "CodeShelf", "Created by demo", "Succeeded", "2 minutes ago")],
  },
  {
    name: "Gather-Basement",
    state: "Failed",
    execution: "7c1f4a2e",
    actions: [
      action("Sleeping_bags", "Sleeping bags", "Gathered", "Hands", "Metal rack 2", "Succeeded", "1 minute ago"),
      action("Camping_stove", "Camping stove", "Gathered", "Hands", "Metal rack 2", "Succeeded", "1 minute ago"),
      action("Tent", "Tent", "bin-qcms6g", "Hands", "Metal rack 2 › Level 1, whole bin", "Failed", "Just now", "BinNotAccessibleException: another bin is on top of this bin."),
    ],
  },
  {
    name: "Gather-Garage",
    state: "In progress",
    execution: "7c1f4a2e",
    actions: [action("Duct_tape", "Duct tape", "itm-h89fs9", "Hands", "Workbench drawer", "In progress", "Just now", "demo is in the Garage, looking.")],
  },
  {
    name: "Gather-Car",
    state: "Didn't run",
    execution: "-",
    actions: [
      action("Road_flares", "Road flares × 2", "itm-rx6uge", "Hands", "Car › Roadside tote", "Didn't run", "-"),
      action("Jumper_cables", "Jumper cables", "itm-85nf37", "Hands", "Car › Roadside tote", "Didn't run", "-"),
    ],
  },
];

const Copy = ({ text }: { text: string }) => <CopyToClipboard variant="inline" textToCopy={text} textToDisplay={text} copyButtonAriaLabel="Copy" copySuccessText="Copied" copyErrorText="Copy failed" />;

function Pipeline() {
  const [disabled, setDisabled] = useState([2]);
  return (
    <div className={css.pipeline}>
      {stages.map((stage, i) => (
        <Fragment key={stage.name}>
          {i > 0 && (
            <div className={`${css.transition} ${disabled.includes(i - 1) ? css.off : ""}`}>
              <div className={css.arrow} />
              <Button
                variant="icon"
                iconName={disabled.includes(i - 1) ? "lock-private" : "arrow-right"}
                ariaLabel={disabled.includes(i - 1) ? "Enable transition" : "Disable transition"}
                onClick={() => setDisabled(disabled.includes(i - 1) ? disabled.filter((d) => d !== i - 1) : [...disabled, i - 1])}
              />
              <Box variant="small" textAlign="center">
                {disabled.includes(i - 1) ? "Disabled" : "Disable transition"}
              </Box>
            </div>
          )}
          <div className={`${css.stage} ${css[indicator[stage.state]]}`}>
            <div className={css.head}>
              <Box variant="h3" padding="n">
                {stage.name}
              </Box>
              <Status state={stage.state} />
              <Box variant="small">
                Pipeline execution ID: {stage.execution === "-" ? "-" : <Link href="#/picks">{stage.execution}</Link>}
              </Box>
              {stage.state === "Failed" && <Button iconName="redo">Retry stage</Button>}
              {stage.state === "In progress" && <Button>Stop and roll back</Button>}
            </div>
            {stage.actions.map((a) => (
              <div key={a.name} className={css.action}>
                <Name name={a.thing} />
                <Box variant="small">
                  {a.provider} · {a.from}
                </Box>
                <div className={css.row}>
                  <Status state={a.state} />
                  <Box variant="small">{a.when}</Box>
                </div>
                {a.message && <Box color={a.state === "Failed" ? "text-status-error" : "text-status-info"} fontSize="body-s">{a.message}</Box>}
                {a.state === "In progress" && <Button>Confirm gathered</Button>}
              </div>
            ))}
            {stage.name === "Gather-Car" && <div className={css.note}>Transition disabled: Car (us-house-1-car-1) is not in the driveway.</div>}
          </div>
        </Fragment>
      ))}
    </div>
  );
}

const executions = stages.flatMap((s) => s.actions.map((a) => ({ ...a, stage: s.name }))).filter((a) => a.name !== "PickList");

function History() {
  const [filter, setFilter] = useState("");
  return (
    <SplitPanel header="Weekend trip: 2 of 6 gathered" hidePreferencesButton closeBehavior="collapse">
      <Tabs
        tabs={[
          {
            id: "actions",
            label: "Action executions (6)",
            content: (
              <Table
                items={executions.filter((a) => `${a.thing} ${a.id}`.toLowerCase().includes(filter.toLowerCase()))}
                trackBy="name"
                variant="embedded"
                resizableColumns
                filter={<TextFilter filteringText={filter} filteringPlaceholder="Find actions" filteringAriaLabel="Find actions" onChange={({ detail }) => setFilter(detail.filteringText)} />}
                columnDefinitions={[
                  { id: "thing", header: "Action name", width: 200, cell: (a) => <Name name={a.thing} /> },
                  { id: "id", header: "Resource ID", width: 160, cell: (a) => (a.id === "Gathered" ? "-" : <Copy text={a.id} />) },
                  { id: "stage", header: "Stage", width: 180, cell: (a) => a.stage },
                  { id: "status", header: "Status", width: 140, cell: (a) => <Status state={a.state} /> },
                  { id: "from", header: "Input artifact", width: 300, cell: (a) => <Link href="#/places">{a.from}</Link> },
                  { id: "when", header: "Last status change", minWidth: 160, cell: (a) => a.when },
                ]}
              />
            ),
          },
          { id: "variables", label: "Variables (2)", content: <Box>#{"{variables.Trip}"} = Weekend trip · #{"{variables.Creator}"} = demo</Box> },
        ]}
      />
    </SplitPanel>
  );
}

export default function PickList() {
  return (
    <Shell
      service={services.codepick}
      active="#/picks"
      crumbs={[{ text: "Pick lists", href: "#/picks/all" }, "Weekend-trip"]}
      splitPanel={<History />}
      splitPanelSize={350}
      help={{ header: "Pipelines", body: <p>A pipeline releases when every thing has been gathered. Stages do not move things. A person moves things.</p> }}
    >
      <SpaceBetween size="s">
        <Header
          variant="h1"
          info={<Link variant="info">Info</Link>}
          actions={
            <SpaceBetween direction="horizontal" size="xs">
              <Button iconName="refresh" ariaLabel="Refresh" />
              <ButtonDropdown items={[{ id: "edit", text: "Edit pick list" }, { id: "add", text: "Add action (thing)" }, { id: "clone", text: "Clone pipeline" }]}>Actions</ButtonDropdown>
              <Button iconSvg={<AppIcon name="scan" />}>Scan an item</Button>
              <Button>Stop execution</Button>
              <Button variant="primary">Release change</Button>
            </SpaceBetween>
          }
          description={
            <span className={css.meta}>
              Pipeline type: V2 · Execution mode: QUEUED · 2 of 6 gathered · <Copy text="arn:aws:codepick:us-house-1:123456789012:weekend-trip" />
            </span>
          }
        >
          Weekend-trip
        </Header>
        <Pipeline />
      </SpaceBetween>
    </Shell>
  );
}
