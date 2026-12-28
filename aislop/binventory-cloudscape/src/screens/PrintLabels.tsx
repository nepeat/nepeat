import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import Cards from "@cloudscape-design/components/cards";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import Container from "@cloudscape-design/components/container";
import ContentLayout from "@cloudscape-design/components/content-layout";
import FormField from "@cloudscape-design/components/form-field";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import Input from "@cloudscape-design/components/input";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import Select, { type SelectProps } from "@cloudscape-design/components/select";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import Tiles from "@cloudscape-design/components/tiles";
import { useState } from "react";
import big0 from "../ours/labels-0.png";
import small0 from "../ours/labels-small-0.png";
import small1 from "../ours/labels-small-1.png";
import small2 from "../ours/labels-small-2.png";
import { Name } from "../parts";
import { Shell } from "../Shell";
import type { BinColor, OurIcon } from "../ours/icons";

interface Thing {
  name: string;
  tag: string;
  icon: OurIcon;
  color?: BinColor;
  image: string;
  kinds: string[];
}

const kinds = ["QR code", "Pole · QR + barcode"];
const things: Thing[] = [
  { name: "Cable tote", tag: "jk6nr5", icon: "bin", color: "blue", image: small0, kinds },
  { name: "Tent", tag: "qcms6g", icon: "bin", color: "green", image: small1, kinds },
  { name: "Tomato soup, can", tag: "9u95zc", icon: "food", image: small2, kinds: [...kinds, "Item + Soup tote#p66mv5"] },
];

const printer: SelectProps.Option = { value: "signmaker", label: "SignMaker · WebUSB", iconName: "status-stopped" };

const Kind = ({ thing }: { thing: Thing }) => {
  const [kind, setKind] = useState<SelectProps.Option>({ value: thing.kinds[0], label: thing.kinds[0] });
  return (
    <Select
      ariaLabel="Label kind"
      expandToViewport
      selectedOption={kind}
      options={thing.kinds.map((each) => ({ value: each, label: each }))}
      onChange={({ detail }) => setKind(detail.selectedOption)}
    />
  );
};

export default function PrintLabels() {
  const [size, setSize] = useState("small");
  const [queue, setQueue] = useState(things);
  const [find, setFind] = useState("");
  return (
    <Shell active="#/labels">
      <ContentLayout
        header={
          <Header variant="h1" actions={<Button href="#/printers">Manage printers</Button>}>
            Print labels
          </Header>
        }
      >
        <SpaceBetween size="m">
          <Container>
            <Grid gridDefinition={[{ colspan: 6 }, { colspan: 6 }]}>
              <FormField
                label="Printer"
                stretch
                secondaryControl={<Button iconName="search">Scan or enter IP</Button>}
                constraintText={
                  <>
                    <Link href="#/printers" fontSize="body-s">
                      No computer online.
                    </Link>{" "}
                    Labels will wait.
                  </>
                }
              >
                <SpaceBetween size="xxs">
                  <Select selectedOption={printer} options={[printer]} />
                  <StatusIndicator type="stopped">Offline</StatusIndicator>
                </SpaceBetween>
              </FormField>
              <FormField label="Size" stretch>
                <Tiles
                  columns={2}
                  value={size}
                  onChange={({ detail }) => setSize(detail.value)}
                  items={[
                    { value: "small", label: "Small 30 mm", image: <img src={small0} alt="" height={60} /> },
                    { value: "big", label: "Big 100 mm", image: <img src={big0} alt="" height={60} /> },
                  ]}
                />
              </FormField>
            </Grid>
          </Container>
          <Grid gridDefinition={[{ colspan: 6 }, { colspan: 6 }]}>
            <Table
              items={things}
              trackBy="tag"
              selectionType="multi"
              selectedItems={queue}
              onSelectionChange={({ detail }) => setQueue(things.filter((thing) => detail.selectedItems.some((each) => each.tag === thing.tag)))}
              ariaLabels={{
                selectionGroupLabel: "Print labels",
                allItemsSelectionLabel: () => "All",
                itemSelectionLabel: (_, thing) => thing.name,
              }}
              columnDefinitions={[
                { id: "name", header: "Name", cell: (thing) => <Name name={thing.name} tag={thing.tag} icon={thing.icon} color={thing.color} /> },
                { id: "kind", header: "Label kind", cell: (thing) => <Kind thing={thing} />, minWidth: 220 },
              ]}
              header={
                <Header
                  counter={`(${queue.length}/${things.length})`}
                  actions={
                    <SpaceBetween direction="horizontal" size="xs">
                      <Button onClick={() => setQueue(things)}>All</Button>
                      <Button onClick={() => setQueue([])}>None</Button>
                      <Button onClick={() => setQueue([])}>Clear</Button>
                    </SpaceBetween>
                  }
                />
              }
              filter={
                <SpaceBetween direction="horizontal" size="xs">
                  <Input type="search" ariaLabel="Code or name to label" placeholder="Code or name to label" value={find} onChange={({ detail }) => setFind(detail.value)} />
                  <Button variant="primary">Find</Button>
                </SpaceBetween>
              }
              pagination={<Pagination currentPageIndex={1} pagesCount={1} />}
              preferences={<CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" />}
            />
            <SpaceBetween size="m">
            <Cards
              items={queue}
              trackBy="tag"
              cardsPerRow={[{ cards: 3 }]}
              header={<Header counter={`(${queue.length})`}>Queue</Header>}
              cardDefinition={{
                header: (thing) => <Button variant="inline-icon" iconName="close" ariaLabel={`Remove ${thing.name}`} onClick={() => setQueue(queue.filter((each) => each !== thing))} />,
                sections: [{ id: "label", content: (thing) => <img src={thing.image} alt={thing.name} width="100%" /> }],
              }}
            />
            <Container>
            <SpaceBetween direction="horizontal" size="l" alignItems="center">
              <Box color="text-body-secondary">About 9 cm</Box>
              <Button variant="primary" disabled={!queue.length}>
                Send 3 labels, to print later
              </Button>
            </SpaceBetween>
          </Container>
            </SpaceBetween>
          </Grid>
        </SpaceBetween>
      </ContentLayout>
    </Shell>
  );
}
