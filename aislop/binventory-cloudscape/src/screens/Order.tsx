import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import Checkbox from "@cloudscape-design/components/checkbox";
import CollectionPreferences from "@cloudscape-design/components/collection-preferences";
import Container from "@cloudscape-design/components/container";
import ExpandableSection from "@cloudscape-design/components/expandable-section";
import FileUpload from "@cloudscape-design/components/file-upload";
import Form from "@cloudscape-design/components/form";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import Input from "@cloudscape-design/components/input";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import ProgressBar from "@cloudscape-design/components/progress-bar";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import { useState } from "react";
import { AppIcon, Name } from "../parts";
import { Shell } from "../Shell";

interface Row {
  name: string;
  tag: string;
  elevation?: string;
  serial: string;
  asset?: string;
  inside?: number;
  seen: string;
}

const rows: Row[] = [
  { name: "Network card", tag: "uha6k5", serial: "NC2-0001", seen: "4 days ago" },
  { name: "Network card", tag: "9tsdsj", serial: "NC2-0002", seen: "4 days ago" },
  { name: "Network card", tag: "q2n77x", serial: "NC2-0003", seen: "4 days ago" },
  { name: "Rack server", tag: "zcttw3", elevation: "U5", serial: "SRV-123456789", asset: "HOME-0001", inside: 2, seen: "2 months ago" },
];

export default function Order() {
  const [code, setCode] = useState("");
  const [print, setPrint] = useState(false);
  const [files, setFiles] = useState<File[]>([]);

  return (
    <Shell
      active="#/orders"
      crumbs={[
        { text: "House", href: "#/places" },
        { text: "Basement", href: "#/places" },
        { text: "Storage rack", href: "#/places" },
      ]}
    >
      <Grid gridDefinition={[{ colspan: 4 }, { colspan: 8 }]}>
        <SpaceBetween size="m">
          <Header variant="h2" actions={<Button>Finish</Button>}>
            <Link href="#/orders/1" fontSize="heading-s">example-surplus · 00-12345-67890</Link>
          </Header>
          <Container>
            <SpaceBetween size="m">
              <Grid gridDefinition={[{ colspan: 7 }, { colspan: 5 }]}>
                <KeyValuePairs items={[{ label: "Receiving into", value: <Name icon="bin" name="Bottom shelf" tag="r8c92k" /> }]} />
                <Box float="right">
                  <Button>Change bin</Button>
                </Box>
              </Grid>
              <ProgressBar value={20} label="Example NC-2 network card" additionalInfo="3 of 15 in · 12 left" />
              <SpaceBetween direction="horizontal" size="xs">
                <Button iconSvg={<AppIcon name="scan" />}>Open camera</Button>
                <FileUpload
                  multiple
                  accept="image/*"
                  value={files}
                  onChange={({ detail }) => setFiles(detail.value)}
                  i18nStrings={{ uploadButtonText: () => "Photos", removeFileAriaLabel: (i) => `Remove ${i + 1}` }}
                />
              </SpaceBetween>
              <form onSubmit={(event) => event.preventDefault()}>
                <Form actions={<Button variant="primary">Receive</Button>}>
                  <Input ariaLabel="Serial number or bin code" placeholder="Serial number or bin code" value={code} onChange={({ detail }) => setCode(detail.value)} />
                </Form>
              </form>
              <ExpandableSection headerText="Labels · Off">
                <SpaceBetween size="s">
                  <Checkbox checked={print} onChange={({ detail }) => setPrint(detail.checked)}>Print a label for each item I receive</Checkbox>
                  <Button disabled>Print bin label</Button>
                </SpaceBetween>
              </ExpandableSection>
            </SpaceBetween>
          </Container>
        </SpaceBetween>
        <SpaceBetween size="m">
          <Table
            variant="container"
            items={rows}
            trackBy="tag"
            header={
              <Header description="4 things, never counted">
                <Name elevation="U5" name="Bottom shelf" tag="r8c92k" />
              </Header>
            }
            pagination={<Pagination currentPageIndex={1} pagesCount={1} />}
            preferences={<CollectionPreferences title="Preferences" confirmLabel="Confirm" cancelLabel="Cancel" preferences={{}} />}
            columnDefinitions={[
              { id: "name", header: "Name", sortingField: "name", cell: (r) => <Name icon="asset" name={r.name} tag={r.tag} elevation={r.elevation} /> },
              { id: "serial", header: "Serial", sortingField: "serial", cell: (r) => r.serial },
              { id: "asset", header: "Asset tag", sortingField: "asset", cell: (r) => r.asset },
              { id: "qty", header: "Qty", cell: (r) => (r.inside ? <>1 <Link href="#/thing">{r.inside} inside</Link></> : 1) },
              { id: "status", header: "Status", cell: () => <StatusIndicator>Stored</StatusIndicator> },
              { id: "seen", header: "Last seen", cell: (r) => r.seen },
            ]}
            wrapLines
          />
          <Container header={<Header variant="h2" description="Order">example-surplus</Header>}>
            <KeyValuePairs
              columns={3}
              items={[
                { label: "Order number", value: "00-12345-67890" },
                { label: "Bought", value: "May 6, 2025" },
                {
                  label: "Shipping address",
                  value: (
                    <>
                      <Box>Sam Sample</Box>
                      <Box>1 Invented Street</Box>
                      <Box>Sampletown</Box>
                    </>
                  ),
                },
              ]}
            />
          </Container>
        </SpaceBetween>
      </Grid>
    </Shell>
  );
}
