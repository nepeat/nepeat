import Badge from "@cloudscape-design/components/badge";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import Container from "@cloudscape-design/components/container";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import SpaceBetween from "@cloudscape-design/components/space-between";
import Table from "@cloudscape-design/components/table";
import TextFilter from "@cloudscape-design/components/text-filter";
import { AppIcon, Name, ShelfDrawing } from "../parts";
import { Shell } from "../Shell";

const crumbs = [
  { text: "House", href: "#/places" },
  { text: "Basement", href: "#/places" },
  { text: "Metal rack 2", href: "#/shelf" },
];

const levels = [
  { name: "Level 4", tag: "c3pswv" },
  { name: "Level 3", tag: "m59dmg" },
  { name: "Level 2", tag: "87gbmm" },
  { name: "Level 1", tag: "b36rn4" },
];

const preferences = <CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" />;
const pages = <Pagination currentPageIndex={1} pagesCount={1} />;

export default function Shelf() {
  return (
    <Shell active="#/places" crumbs={crumbs} contentType="table">
      <Grid gridDefinition={[{ colspan: 7 }, { colspan: 5 }]}>
        <SpaceBetween size="s">
          <Container header={<Header variant="h1" description="8 things" info={<Box variant="small">#74ub9a</Box>}>Metal rack 2</Header>}>
            <ShelfDrawing />
          </Container>
          <Table
            contentDensity="compact"
            items={levels}
            columnDefinitions={[
              { id: "name", header: "Name", cell: (l) => <Name name={l.name} tag={l.tag} icon="level" /> },
              { id: "qty", header: "Qty", cell: () => <Link href="#/thing">2 inside</Link> },
              { id: "status", header: "Status", cell: () => "" },
            ]}
          />
        </SpaceBetween>
        <SpaceBetween size="l">
          <Container header={<Header variant="h2">Metal rack 2</Header>}>
            <SpaceBetween size="s">
              <Badge color="severity-low">loc-74ub9a</Badge>
              <SpaceBetween direction="horizontal" size="xxs" alignItems="center">
                <AppIcon name="shelf" />
                <Box>Shelf, stationary</Box>
              </SpaceBetween>
              <Box color="text-body-secondary">Last seen here 3 months ago</Box>
              <SpaceBetween direction="horizontal" size="xs">
                <Button variant="primary">Stow here</Button>
                <Button iconSvg={<AppIcon name="camera" />}>Photo of contents</Button>
                <Button>New item</Button>
                <Button>Count</Button>
                <Button>Move</Button>
                <Button>Print</Button>
                <Button>Print inside</Button>
                <Button>Edit</Button>
              </SpaceBetween>
            </SpaceBetween>
          </Container>
          <Table
            header={<Header counter="(1)">History</Header>}
            filter={<TextFilter filteringText="" filteringAriaLabel="History" />}
            pagination={pages}
            preferences={preferences}
            items={[{}]}
            columnDefinitions={[
              {
                id: "entry",
                header: "History",
                cell: () => (
                  <>
                    <Name name="Added to Basement" tag="skf3n4" />
                    <Box variant="small">3 months ago by demo</Box>
                  </>
                ),
              },
            ]}
          />
        </SpaceBetween>
      </Grid>
    </Shell>
  );
}
