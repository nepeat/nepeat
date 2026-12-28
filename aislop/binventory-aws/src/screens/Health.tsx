import Alert from "@cloudscape-design/components/alert";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import Header from "@cloudscape-design/components/header";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import Tabs from "@cloudscape-design/components/tabs";
import TextFilter from "@cloudscape-design/components/text-filter";
import { useCollection } from "@cloudscape-design/collection-hooks";
import { Shell } from "../Shell";

const updates = [
  ["Dec 27 9:14 PM PST", "We are investigating increased lid error rates in the US-BASEMENT-1 Region."],
  ["Dec 27 10:02 PM PST", "We have identified elevated moisture affecting a subset of bins on the lowest shelves in a single Availability Zone."],
  ["Dec 27 11:47 PM PST", "Some customers may observe that their bins are now in a different part of the Region. Floating point errors are expected."],
  ["Dec 28 1:30 AM PST", "We continue to work toward mitigation. The sump pump, a dependency of this service, is itself submerged."],
  ["Dec 28 4:05 AM PST", "Water has reached us-basement-1b. We recommend customers who are able to do so fail over to the Attic, or to stairs."],
];

const names = [
  "Amazon Binventory",
  "Amazon Binventory Glacier",
  "Amazon Q for Bins",
  "AWS Lid Lambda",
  "Elastic Lid Store",
  "Simple Label Service",
  "Shelf Load Balancer",
  "Flashlight Gateway",
  "Stairs Direct Connect",
  "Amazon Sump Pump Service",
  "AWS Dehumidifier",
  "Amazon Extension Cord Route 53",
  "Cardboard Box Container Registry",
  "AWS Junk Drawer Manager",
];

const regions = ["Basement", "Garage", "Attic", "Kitchen"];

export default function Health() {
  const { items, filterProps, paginationProps, collectionProps, filteredItemsCount } = useCollection(
    names.map((name) => ({ name })),
    { filtering: {}, sorting: {}, pagination: { pageSize: 14 } },
  );

  return (
    <Shell service="health" active="#/health" crumbs={["Service health"]} contentType="table">
      <SpaceBetween size="s">
        <Header variant="h1" info={<Link variant="info">Info</Link>} description="View the current and past status of all AWS services for bins." actions={<Button iconName="external">Open your account health</Button>}>
          Service health
        </Header>
        <Tabs
          disableContentPaddings
          tabs={[
            {
              id: "open",
              label: "Open and recent issues (0)",
              content: (
                <Box padding={{ top: "s" }}>
                  <Alert type="info" header="Informational message: Amazon Binventory (Basement)">
                    <Box fontSize="body-s">
                      {updates.map(([time, text]) => (
                        <div key={time}>
                          <b>{time}</b> {text}
                        </div>
                      ))}
                    </Box>
                  </Alert>
                </Box>
              ),
            },
            { id: "history", label: "Service history", content: <Box padding="s">No events. Events older than the water line are not retained.</Box> },
          ]}
        />
        <Table
          {...collectionProps}
          contentDensity="compact"
          trackBy="name"
          items={items}
          header={
            <Header counter={`(${names.length})`} description="All services are operating normally. Last updated Dec 28, 2026 4:43 AM PST.">
              Service status
            </Header>
          }
          filter={<TextFilter {...filterProps} filteringPlaceholder="Find a service" countText={`${filteredItemsCount} matches`} />}
          pagination={<Pagination {...paginationProps} />}
          columnDefinitions={[
            { id: "name", header: "Service", sortingField: "name", width: 260, cell: (s) => <Link href="#/health">{s.name}</Link> },
            ...regions.map((r) => ({ id: r, header: r, width: 233, cell: () => <StatusIndicator>Service is operating normally</StatusIndicator> })),
          ]}
          footer={<Box fontSize="body-s" color="text-body-secondary">Status reflects the ability of the service to report its status. A service that cannot be reached is presumed to be operating normally.</Box>}
        />
      </SpaceBetween>
    </Shell>
  );
}
