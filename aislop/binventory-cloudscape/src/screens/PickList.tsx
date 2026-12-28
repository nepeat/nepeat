import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import Checkbox from "@cloudscape-design/components/checkbox";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import ContentLayout from "@cloudscape-design/components/content-layout";
import ExpandableSection from "@cloudscape-design/components/expandable-section";
import Header from "@cloudscape-design/components/header";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import ProgressBar from "@cloudscape-design/components/progress-bar";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import TextFilter from "@cloudscape-design/components/text-filter";
import { useState } from "react";
import { AppIcon, Name } from "../parts";
import type { OurIcon } from "../ours/icons";
import { Shell } from "../Shell";

interface Row {
  id: string;
  name: string;
  tag?: string;
  icon?: OurIcon;
  count?: number;
  where?: string;
  children?: Row[];
}

const stops: Row[] = [
  {
    id: "car",
    name: "Car",
    icon: "location",
    children: [
      { id: "85nf37", name: "Jumper cables", tag: "85nf37", where: "Roadside tote" },
      { id: "rx6uge", name: "Road flares", tag: "rx6uge", count: 2, where: "Roadside tote" },
    ],
  },
  {
    id: "level1",
    name: "House › Basement › Metal rack 2 › Level 1",
    icon: "shelf",
    children: [{ id: "qcms6g", name: "Tent", tag: "qcms6g", where: "Whole bin" }],
  },
  {
    id: "garage",
    name: "House › Garage",
    icon: "location",
    children: [{ id: "h89fs9", name: "Duct tape", tag: "h89fs9", where: "Workbench drawer" }],
  },
];

export default function PickList() {
  const [filter, setFilter] = useState("");
  const [ticked, setTicked] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<Row[]>(stops);
  const match = (row: Row) => `${row.name} ${row.tag}`.toLowerCase().includes(filter.toLowerCase());
  const items = stops.filter((stop) => stop.children!.some(match));
  return (
    <Shell active="#/picks">
      <ContentLayout
        maxContentWidth={1000}
        defaultPadding
        header={
          <SpaceBetween size="xs">
            <Button variant="inline-link" iconName="arrow-left" href="#/picks">
              Pick lists
            </Button>
            <Header
              variant="h1"
              counter="2 of 6"
              actions={
                <SpaceBetween direction="horizontal" size="xs">
                  <Button variant="link">Edit list</Button>
                  <Button iconName="add-plus">Add</Button>
                </SpaceBetween>
              }
            >
              Weekend trip
            </Header>
            <ProgressBar value={(2 / 6) * 100} ariaLabel="2 of 6" />
          </SpaceBetween>
        }
      >
        <SpaceBetween size="s">
          <Table
            items={items}
            trackBy="id"
            expandableRows={{
              getItemChildren: (row) => row.children?.filter(match) ?? [],
              isItemExpandable: (row) => !!row.children,
              expandedItems: expanded,
              onExpandableItemToggle: ({ detail }) =>
                setExpanded((rows) => (detail.expanded ? [...rows, detail.item] : rows.filter((r) => r.id !== detail.item.id))),
            }}
            header={<Header counter="(4)">Weekend trip</Header>}
            filter={<TextFilter filteringText={filter} filteringAriaLabel="Name" onChange={({ detail }) => setFilter(detail.filteringText)} />}
            pagination={<Pagination currentPageIndex={1} pagesCount={1} />}
            preferences={<CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" preferences={{}} />}
            columnDefinitions={[
              {
                id: "name",
                header: "Name",
                width: 600,
                cell: (row) =>
                  row.children ? (
                    <SpaceBetween direction="horizontal" size="xxs" alignItems="center">
                      <AppIcon name={row.icon!} />
                      <Link href="#/places">{row.name}</Link>
                    </SpaceBetween>
                  ) : (
                    <SpaceBetween direction="horizontal" size="xs" alignItems="center">
                      <Checkbox
                        ariaLabel={`Gather ${row.name}`}
                        checked={ticked.includes(row.id)}
                        onChange={({ detail }) => setTicked((ids) => (detail.checked ? [...ids, row.id] : ids.filter((id) => id !== row.id)))}
                      />
                      <Name name={row.name} tag={row.tag} />
                      {row.count && <Box fontWeight="bold">× {row.count}</Box>}
                    </SpaceBetween>
                  ),
              },
              { id: "where", header: "Where", cell: (row) => row.where },
            ]}
          />
          <ExpandableSection variant="container" headerText={<StatusIndicator>2 gathered</StatusIndicator>} />
          <SpaceBetween direction="horizontal" size="xs">
            <Button variant="primary" iconSvg={<AppIcon name="scan" />}>
              Scan an item
            </Button>
            <Button>Finish (2)</Button>
          </SpaceBetween>
          <Box color="text-body-secondary">Created by demo · 2 minutes ago</Box>
        </SpaceBetween>
      </ContentLayout>
    </Shell>
  );
}
