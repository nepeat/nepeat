import Box from "@cloudscape-design/components/box";
import BreadcrumbGroup from "@cloudscape-design/components/breadcrumb-group";
import Button from "@cloudscape-design/components/button";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import Header from "@cloudscape-design/components/header";
import Pagination from "@cloudscape-design/components/pagination";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import TextFilter from "@cloudscape-design/components/text-filter";
import { useState } from "react";
import type { BinColor, OurIcon } from "../ours/icons";
import { Name } from "../parts";
import { Shell } from "../Shell";

interface Row {
  name: string;
  tag: string;
  icon: OurIcon;
  color?: BinColor;
  type?: string;
  serial?: string;
  where: string[];
  qty?: string;
  inside?: boolean;
  stock?: boolean;
  pick?: boolean;
  status?: "Stored" | "Unverified" | "Past best-by: Nov 30, 2026";
  seen: string;
}

const shelf = ["U5 Bottom shelf #r8c92k"];
const soup = ["Pantry shelf #r58epn", "Soup tote #p66mv5"];
const card = (tag: string, n: number): Row => ({ name: "Network card", tag, icon: "asset", serial: `NC2-000${n}`, where: shelf, qty: "1", pick: true, status: "Stored", seen: "4 days ago" });

const rows: Row[] = [
  { name: "Cable tote", tag: "jk6nr5", icon: "bin", color: "blue", where: ["U20 Middle shelf #kned5c"], qty: "3 inside", inside: true, pick: true, seen: "10 days ago" },
  { name: "Camp kitchen", tag: "9uvyah", icon: "bin", color: "gray", where: ["Metal rack 2 #74ub9a", "Level 2 #87gbmm"], pick: true, seen: "1 minute ago" },
  { name: "Camping stove", tag: "39gfe4", icon: "asset", where: ["Metal rack 2 #74ub9a", "Level 4 #c3pswv"], qty: "1", pick: true, status: "Stored", seen: "2 months ago" },
  { name: "Car", tag: "ch9fr9", icon: "location", where: [], qty: "2 inside", inside: true, seen: "4 months ago" },
  { name: "Cat food, salmon", tag: "7k454j", icon: "consumable", where: ["Kitchen #zm96e8", "Pantry shelf #r58epn"], qty: "18 left", stock: true, pick: true, status: "Stored", seen: "2 months ago" },
  { name: "Ethernet cable, 10 m", tag: "mzs67n", icon: "asset", where: ["Cable tote #jk6nr5"], qty: "1", pick: true, status: "Unverified", seen: "last month" },
  { name: "HDMI cable, 2 m", tag: "nc8q9w", icon: "asset", where: ["Cable tote #jk6nr5"], qty: "1", pick: true, status: "Stored", seen: "20 days ago" },
  { name: "Jumper cables", tag: "85nf37", icon: "asset", where: ["Car #ch9fr9", "Roadside tote #hsc85s"], qty: "1", pick: true, status: "Stored", seen: "2 months ago" },
  { name: "Lentil soup, can", tag: "n5xasr", icon: "food", type: "Food", where: soup, qty: "3 left", stock: true, pick: true, status: "Stored", seen: "2 minutes ago" },
  card("uha6k5", 1),
  card("9tsdsj", 2),
  card("q2n77x", 3),
  { name: "Paint cans", tag: "tumq9y", icon: "bin", where: ["Metal rack 1 #32a5rv", "Level 1 #jbgk49"], pick: true, seen: "4 months ago" },
  { name: "Tomato soup, can", tag: "9u95zc", icon: "food", type: "Food", where: soup, qty: "6 left", stock: true, pick: true, status: "Past best-by: Nov 30, 2026", seen: "2 minutes ago" },
  { name: "Level 4", tag: "cax9sn", icon: "level", where: ["Level 4 #kk7f55", "Tower #mguk6z"], seen: "3 months ago" },
];

const indicator = { Stored: "success", Unverified: "warning", "Past best-by: Nov 30, 2026": "error" } as const;

export default function Find() {
  const [filter, setFilter] = useState("ca");
  return (
    <Shell active="" query="ca" contentType="table">
      <Table
        variant="full-page"
        items={rows}
        trackBy="tag"
        contentDensity="compact"
        header={
          <Header variant="awsui-h1-sticky" counter="15 found" actions={<Button>Select items</Button>}>
            “ca”
          </Header>
        }
        filter={
          <TextFilter
            filteringText={filter}
            filteringPlaceholder="Name, serial, tag or bin code"
            filteringAriaLabel="Search"
            onChange={({ detail }) => setFilter(detail.filteringText)}
          />
        }
        pagination={<Pagination currentPageIndex={1} pagesCount={1} />}
        preferences={<CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" preferences={{}} />}
        columnDefinitions={[
          {
            id: "name",
            header: "Name",
            sortingField: "name",
            minWidth: 210,
            cell: (row) => (
              <SpaceBetween direction="horizontal" size="xs" alignItems="center">
                <Name name={row.name} tag={row.tag} icon={row.icon} color={row.color} />
                {row.type && <Box color="text-body-secondary">{row.type}</Box>}
              </SpaceBetween>
            ),
          },
          { id: "serial", header: "Serial", sortingField: "serial", cell: (row) => row.serial },
          {
            id: "where",
            header: "Where",
            sortingField: "where",
            minWidth: 280,
            cell: (row) =>
              row.where.length ? <BreadcrumbGroup items={row.where.map((text) => ({ text, href: "#/places" }))} /> : "On its own",
          },
          {
            id: "qty",
            header: "Qty",
            minWidth: 90,
            sortingField: "qty",
            cell: (row) => (row.inside ? <Button variant="inline-link" iconName="angle-right" iconAlign="right">{row.qty}</Button> : row.qty),
          },
          {
            id: "actions",
            header: "",
            minWidth: 145,
            cell: (row) => (
              <SpaceBetween direction="horizontal" size="xs" alignItems="center">
                {row.stock && <Button variant="inline-link">Take</Button>}
                {row.stock && <Button variant="inline-link">Stow</Button>}
                {row.pick && <Button variant="inline-icon" iconName="add-plus" ariaLabel="Add to pick list" />}
              </SpaceBetween>
            ),
          },
          {
            id: "status",
            header: "Status",
            sortingField: "status",
            cell: (row) => row.status && <StatusIndicator type={indicator[row.status]}>{row.status}</StatusIndicator>,
          },
          { id: "seen", header: "Last seen", sortingField: "seen", cell: (row) => row.seen },
        ]}
      />
    </Shell>
  );
}
