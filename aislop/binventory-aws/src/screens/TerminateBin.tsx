import Alert from "@cloudscape-design/components/alert";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import FormField from "@cloudscape-design/components/form-field";
import Header from "@cloudscape-design/components/header";
import Input from "@cloudscape-design/components/input";
import Link from "@cloudscape-design/components/link";
import Modal from "@cloudscape-design/components/modal";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import { useState } from "react";
import { binArn, bins } from "../data";
import { Shell } from "../Shell";

const target = bins[3];

export default function TerminateBin() {
  const [confirm, setConfirm] = useState("permanently del");
  const [visible, setVisible] = useState(true);

  return (
    <Shell service="bins" active="#/bins" crumbs={["Bins"]} contentType="table">
      <Table
        variant="full-page"
        contentDensity="compact"
        selectionType="multi"
        trackBy="id"
        selectedItems={[target]}
        onSelectionChange={() => setVisible(true)}
        items={bins}
        columnDefinitions={[
          { id: "name", header: "Name", cell: (b) => b.name },
          { id: "id", header: "Bin ID", cell: (b) => <Link href="#/bins">{b.id}</Link> },
          { id: "state", header: "Bin state", cell: (b) => b.state },
          { id: "type", header: "Bin type", cell: (b) => b.type },
          { id: "zone", header: "Availability Zone", cell: (b) => b.zone },
          { id: "launched", header: "Launch time", cell: (b) => b.launched },
        ]}
        header={
          <Header
            variant="awsui-h1-sticky"
            counter={`(1/${bins.length})`}
            actions={<Button onClick={() => setVisible(true)}>Terminate bin</Button>}
          >
            Bins
          </Header>
        }
      />
      <Modal
        visible={visible}
        onDismiss={() => setVisible(false)}
        size="large"
        header="Terminate (delete) bin?"
        footer={
          <Box float="right">
            <SpaceBetween direction="horizontal" size="xs">
              <Button variant="link" onClick={() => setVisible(false)}>Cancel</Button>
              <Button variant="primary" disabled>Terminate</Button>
            </SpaceBetween>
          </Box>
        }
      >
        <SpaceBetween size="s">
          <div>
            Permanently terminate <Box variant="strong">{target.name}</Box> ({target.id}) and its contents? This action can't be undone, although the contents may reappear in another bin.
          </div>
          <Alert type="error" header="Termination protection is enabled for this bin">
            To turn off termination protection:
            <ol>
              <li>Choose <Box variant="strong">Actions</Box>, <Box variant="strong">Bin settings</Box>, <Box variant="strong">Change termination protection</Box>.</li>
              <li>Request approval from the principal who enabled it: <Box variant="code">unknown-user</Box> (enabled 2020/03/14).</li>
              <li>Wait for the approval. Pending requests do not expire.</li>
            </ol>
          </Alert>
          <Alert type="warning" header="This bin has 1 dependent object that prevents deletion">
            Remove or migrate the object, and then try again.
          </Alert>
          <Table
            variant="embedded"
            contentDensity="compact"
            wrapLines
            items={[0]}
            columnDefinitions={[
              { id: "id", header: "Object ID", width: 230, cell: () => <Link href="#/bins">sock-0a71c4e9d2b85f306</Link> },
              { id: "side", header: "Orientation", width: 120, cell: () => "Left" },
              { id: "status", header: "Status", width: 120, cell: () => <StatusIndicator>Attached</StatusIndicator> },
              { id: "pair", header: "Paired object", cell: () => "In us-garage-1. Cross-Region pairing is not supported." },
            ]}
          />
          <Alert type="info">
            Lids are not deleted on termination. <Box variant="code">{target.lid}</Box> will become unattached and continue to incur charges until you delete it or it is used on a bin it does not fit.
          </Alert>
          <Box variant="small">{binArn(target.name)}</Box>
          <FormField label={<>To confirm, type <i>permanently delete</i></>}>
            <Input value={confirm} onChange={({ detail }) => setConfirm(detail.value)} placeholder="permanently delete" />
          </FormField>
        </SpaceBetween>
      </Modal>
    </Shell>
  );
}
