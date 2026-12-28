import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import Container from "@cloudscape-design/components/container";
import CopyToClipboard from "@cloudscape-design/components/copy-to-clipboard";
import ExpandableSection from "@cloudscape-design/components/expandable-section";
import Header from "@cloudscape-design/components/header";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import Pagination from "@cloudscape-design/components/pagination";
import RadioGroup from "@cloudscape-design/components/radio-group";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import TextFilter from "@cloudscape-design/components/text-filter";
import { useState } from "react";
import type { OurIcon } from "../ours/icons";
import { AppIcon } from "../parts";
import { services } from "../nav";
import { Shell } from "../Shell";
import styles from "./Stow.module.css";

interface Row {
  id: string;
  name: string;
  icon: OurIcon;
  from: string;
  type: string;
  size: string;
  error?: string;
  warning?: string;
}

const all: Row[] = [
  { id: "uha6k5", name: "Network card", icon: "asset", from: "U5 Bottom shelf #r8c92k/", type: "NC2-0001", size: "1 EA" },
  { id: "9tsdsj", name: "Network card", icon: "asset", from: "U5 Bottom shelf #r8c92k/", type: "NC2-0002", size: "1 EA" },
  { id: "q2n77x", name: "Network card", icon: "asset", from: "U5 Bottom shelf #r8c92k/", type: "NC2-0003", size: "1 EA" },
  { id: "85nf37", name: "Jumper cables", icon: "asset", from: "Car/Roadside tote #hsc85s/", type: "cable", size: "1 EA" },
  { id: "", name: "USB cable, 1 m", icon: "asset", from: "– (new item)", type: "cable", size: "1 m" },
  { id: "n5xasr", name: "Lentil soup, can", icon: "food", from: "Pantry shelf/Soup tote #p66mv5/", type: "Food", size: "1 EA", warning: "Fits. This bucket has not held soup before." },
  { id: "tumq9y", name: "Paint cans/", icon: "bin", from: "Metal rack 1/Level 1 #jbgk49/", type: "Folder", size: "Larger than tote", error: "EntityTooLarge: the folder exceeds the bucket." },
];

export default function Stow() {
  const [rows, setRows] = useState(all);
  const [selected, setSelected] = useState<Row[]>([all[6]]);
  const [filter, setFilter] = useState("");
  const [kind, setKind] = useState("asset");
  const failed = rows.filter((r) => r.error).length;

  return (
    <Shell service={services.s3} active="#/stow" crumbs={[{ text: "General purpose bins", href: "#/bin" }, { text: "cable-tote", href: "#/bin" }, { text: "Stow", href: "#/stow" }]}>
      <SpaceBetween size="s">
        <Header variant="h1" info={<Link variant="info">Info</Link>} description={<>Add the things and bins you want to stow in cable-tote. To stow something larger than the tote, use the <Link href="#/move">Household Migration Service</Link>.</>}>
          Stow
        </Header>
        <div className={styles.drop}>Drag and drop things and bins you want to stow here, scan their labels, or choose <b>Add things</b> or <b>Add folder</b>.</div>
        <Table
          contentDensity="compact"
          resizableColumns
          trackBy="name"
          selectionType="multi"
          selectedItems={selected}
          onSelectionChange={({ detail }) => setSelected(detail.selectedItems)}
          ariaLabels={{ selectionGroupLabel: "Things and bins", itemSelectionLabel: (_, r) => r.name, allItemsSelectionLabel: () => "All" }}
          items={rows.filter((r) => r.name.toLowerCase().includes(filter.toLowerCase()))}
          header={
            <Header
              counter={"(" + rows.length + " total, " + failed + " failed the check)"}
              description="All things and bins in this table will be stowed."
              actions={
                <SpaceBetween direction="horizontal" size="xs">
                  <Button disabled={!selected.length} onClick={() => { setRows(rows.filter((r) => !selected.includes(r))); setSelected([]); }}>Remove</Button>
                  <Button>New item</Button>
                  <Button iconName="video-camera-on" href="#/scan">Open camera</Button>
                  <Button>Add things</Button>
                  <Button>Add folder</Button>
                </SpaceBetween>
              }
            >
              Things and bins
            </Header>
          }
          filter={<TextFilter filteringText={filter} filteringPlaceholder="Find by name" filteringAriaLabel="Find by name" onChange={({ detail }) => setFilter(detail.filteringText)} />}
          pagination={<Pagination currentPageIndex={1} pagesCount={1} />}
          columnDefinitions={[
            { id: "name", header: "Name", width: 230, cell: (r) => <span style={{ whiteSpace: "nowrap" }}><AppIcon name={r.icon} /> <Link href="#/thing">{r.name}</Link> {r.id && <Box variant="small" display="inline">#{r.id}</Box>}</span> },
            { id: "from", header: "Folder (where it is now)", width: 290, cell: (r) => r.from },
            { id: "type", header: "Type", width: 130, cell: (r) => r.type },
            { id: "size", header: "Size", width: 160, cell: (r) => r.size },
            { id: "status", header: "Preflight check", minWidth: 320, cell: (r) => (r.error ? <StatusIndicator type="error">{r.error}</StatusIndicator> : r.warning ? <StatusIndicator type="warning">{r.warning}</StatusIndicator> : <StatusIndicator type="success">Fits</StatusIndicator>) },
          ]}
        />
        <Container header={<Header variant="h2" info={<Link variant="info">Info</Link>} actions={<Button href="#/find">Choose a different bin</Button>}>Destination</Header>}>
          <KeyValuePairs
            columns={5}
            items={[
              { label: "Destination", value: <><Link href="#/bin">s3://cable-tote</Link> <CopyToClipboard variant="icon" textToCopy="s3://cable-tote" copyButtonAriaLabel="Copy S3 URI" copySuccessText="Copied" copyErrorText="Not copied" /></> },
              { label: "Location", value: "Basement, Storage rack, U20 Middle shelf" },
              { label: "Objects now", value: "3, counted December 8, 2026" },
              { label: "Bucket Versioning", value: <StatusIndicator type="success">Enabled (History)</StatusIndicator> },
              { label: "Default encryption", value: "Blue lid" },
            ]}
          />
        </Container>
        <ExpandableSection variant="container" headerText="Permissions" headerDescription="Who may take these out again. Currently: anyone in the house.">
          Lending is recorded on each thing after it is stowed.
        </ExpandableSection>
        <ExpandableSection variant="container" headerText="Properties" headerDescription="Specify what new items are, and other properties.">
          <RadioGroup value={kind} onChange={({ detail }) => setKind(detail.value)} items={[{ value: "asset", label: "Assets" }, { value: "consumable", label: "Consumables" }]} />
        </ExpandableSection>
        <Box float="right">
          <SpaceBetween direction="horizontal" size="xs">
            <Button variant="link" href="#/bin">Cancel</Button>
            <Button variant="primary" iconName="upload" href="#/bin">Stow</Button>
          </SpaceBetween>
        </Box>
      </SpaceBetween>
    </Shell>
  );
}
