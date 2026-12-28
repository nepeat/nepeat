import Badge from "@cloudscape-design/components/badge";
import Button from "@cloudscape-design/components/button";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import SpaceBetween from "@cloudscape-design/components/space-between";
import Table from "@cloudscape-design/components/table";
import TextFilter from "@cloudscape-design/components/text-filter";
import { useState } from "react";
import { Shell } from "../Shell";

const vendors = [
  { name: "All", count: 6 },
  { name: "Example", count: 2 },
  { name: "Example Tools", count: 2 },
  { name: "Sample Storage", count: 2 },
];

const types = [
  { vendor: "Example", name: "Example HDMI cable", model: "HD-2M", parts: "0HD2M1", qty: 0 },
  { vendor: "Example", name: "Example Network card", model: "NC-2", parts: "0ABCDE", qty: 3 },
  { vendor: "Example Tools", name: "Example Tools Cordless drill", model: "ET-771", parts: "ET-771-KIT", qty: 0 },
  { vendor: "Example Tools", name: "Example Tools Multimeter", model: "EM-20", parts: "EM-20-B", qty: 0 },
  { vendor: "Sample Storage", name: "Sample Storage Hard drive 8 TB", model: "SX-8000", parts: "SX8000-A, SX8000-B", qty: 0 },
  { vendor: "Sample Storage", name: "Sample Storage Rack server", model: "RS-2U", parts: "RS2U-04", qty: 0 },
];

export default function Types() {
  const [vendor, setVendor] = useState(vendors[0]!);
  const [filter, setFilter] = useState("");
  const shown = types.filter(
    (t) =>
      (vendor.name === "All" || t.vendor === vendor.name) &&
      `${t.name} ${t.model} ${t.parts}`.toLowerCase().includes(filter.toLowerCase()),
  );
  const title = vendor.name === "All" ? "All types" : vendor.name;

  return (
    <Shell active="#/types">
      <Grid gridDefinition={[{ colspan: 3 }, { colspan: 9 }]}>
        <Table
          variant="container"
          items={vendors}
          trackBy="name"
          selectionType="single"
          selectedItems={[vendor]}
          onSelectionChange={({ detail }) => setVendor(detail.selectedItems[0]!)}
          ariaLabels={{ selectionGroupLabel: "Types", itemSelectionLabel: (_, v) => v.name }}
          header={<Header actions={<Button href="#/types">Add a type</Button>}>Types</Header>}
          columnDefinitions={[
            {
              id: "name",
              header: "Name",
              cell: (v) => (
                <SpaceBetween direction="horizontal" size="xs">
                  {v.name}
                  <Badge>{v.count}</Badge>
                </SpaceBetween>
              ),
            },
          ]}
        />
        <Table
          variant="container"
          items={shown}
          trackBy="name"
          wrapLines
          header={<Header counter={`${shown.length} ${shown.length === 1 ? "type" : "types"}`}>{title}</Header>}
          filter={
            <TextFilter
              filteringPlaceholder="Name, vendor or number"
              filteringAriaLabel="Filter types"
              filteringText={filter}
              onChange={({ detail }) => setFilter(detail.filteringText)}
            />
          }
          pagination={<Pagination currentPageIndex={1} pagesCount={1} />}
          preferences={<CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" preferences={{}} />}
          columnDefinitions={[
            { id: "name", header: "Name", sortingField: "name", cell: (t) => <Link href="#/types">{t.name}</Link> },
            { id: "model", header: "Model", sortingField: "model", cell: (t) => t.model },
            { id: "parts", header: "Part numbers", sortingField: "parts", cell: (t) => t.parts },
            { id: "qty", header: "Qty", sortingField: "qty", cell: (t) => t.qty },
          ]}
        />
      </Grid>
    </Shell>
  );
}
