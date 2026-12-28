import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import Container from "@cloudscape-design/components/container";
import ContentLayout from "@cloudscape-design/components/content-layout";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import { Shell } from "../Shell";

const open = (name: string, href: string) => <Button variant="icon" iconName="angle-right" ariaLabel={name} href={href} />;

const facts = (items: [string, string, string?][]) => (
  <KeyValuePairs
    columns={3}
    items={items.map(([label, value, href]) => ({
      label,
      value: href ? (
        <Link fontSize="heading-xl" href={href}>
          {value}
        </Link>
      ) : (
        <Box fontSize="heading-xl" fontWeight="bold">
          {value}
        </Box>
      ),
    }))}
  />
);

export default function Admin() {
  return (
    <Shell active="#/admin" admin>
      <ContentLayout
        header={
          <Header variant="h1" actions={<Button iconName="refresh">Reload</Button>}>
            Dashboard
          </Header>
        }
      >
        <Grid gridDefinition={[{ colspan: 6 }, { colspan: 6 }, { colspan: 6 }, { colspan: 6 }]}>
          <Container fitHeight header={<Header variant="h2" actions={open("Households", "#/admin/households")}>Households</Header>}>
            {facts([
              ["Active", "1"],
              ["Paused", "0"],
              ["Closed", "0"],
            ])}
          </Container>
          <Container fitHeight header={<Header variant="h2">Across all households</Header>}>
            {facts([
              ["People", "1", "#/admin/people"],
              ["Things", "85", "#/admin/households"],
              ["Storage", "0 MB", "#/admin/households"],
            ])}
          </Container>
          <Container fitHeight header={<Header variant="h2" actions={open("Claude this month", "#/admin/households")}>Claude this month</Header>}>
            {facts([
              ["Readings", "0"],
              ["Cost", "$0.00"],
              ["Shared", "$0.00 / $10"],
            ])}
          </Container>
          <Container
            fitHeight
            header={
              <Header variant="h2">
                <StatusIndicator type="success">Within limits</StatusIndicator>
              </Header>
            }
            footer={
              <Link href="#/admin/invite-codes" variant="primary">
                0 mistyped codes in 24 hours
              </Link>
            }
          />
        </Grid>
      </ContentLayout>
    </Shell>
  );
}
