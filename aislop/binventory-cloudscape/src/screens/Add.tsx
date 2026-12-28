import Alert from "@cloudscape-design/components/alert";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import Checkbox from "@cloudscape-design/components/checkbox";
import ColumnLayout from "@cloudscape-design/components/column-layout";
import Container from "@cloudscape-design/components/container";
import DatePicker from "@cloudscape-design/components/date-picker";
import ExpandableSection from "@cloudscape-design/components/expandable-section";
import FileUpload from "@cloudscape-design/components/file-upload";
import FormField from "@cloudscape-design/components/form-field";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import Input from "@cloudscape-design/components/input";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import Select, { type SelectProps } from "@cloudscape-design/components/select";
import SpaceBetween from "@cloudscape-design/components/space-between";
import Tabs from "@cloudscape-design/components/tabs";
import Textarea from "@cloudscape-design/components/textarea";
import { type ReactNode, useState } from "react";
import { services } from "../nav";
import { Shell } from "../Shell";
import styles from "./Add.module.css";

const kinds: [string, string, string][] = [
  ["Shelf", "M4 3v26M28 3v26M4 9h24M4 18h24M4 27h24", "Holds bins. Fixed in one place."],
  ["Organizer", "M4 6h24v20H4zM4 13h24M4 20h24M14 9.5h4M14 16.5h4M14 23h4", "A case of small drawers."],
  ["Bin", "M3 8h26v5H3zM5 13l2 14h18l2-14M12 18h8", "Holds things. Has a lid."],
  ["Asset", "M3 9h26v14H3zM7 13h8M7 18h8M21 16a2 2 0 1 0 4 0a2 2 0 1 0-4 0", "One unit with its own serial number."],
  ["One-off", "M16 4l12 7v11l-12 7L4 22V11zM4 11l12 7 12-7M16 18v11", "A single thing with no type."],
  ["Consumable", "M10 6h12M10 26h12M11 6v20M21 6v20M11 11h10M11 16h10M11 21h10", "Counted by amount. Runs out."],
  ["Food", "M7 7c0-4 18-4 18 0s-18 4-18 0v18c0 4 18 4 18 0V7M7 13c0 4 18 4 18 0", "Has a lot date. Passes it."],
];

const option = (value: string, description?: string, tags?: string[]): SelectProps.Option => ({ value, label: value, description, tags });
const types = [
  option("srv.none", "New type, or none", ["0 units already here"]),
  option("hd-2m.cable", "Example HDMI cable (HD-2M)", ["2 m", "HDMI"]),
  option("nc-2.card", "Example Network card (NC-2)", ["3 units already here"]),
  option("et-771.drill", "Example Tools Cordless drill (ET-771)", ["battery"]),
  option("em-20.meter", "Example Tools Multimeter (EM-20)", ["battery"]),
  option("sx-8000.disk", "Sample Storage Hard drive 8 TB (SX-8000)", ["8 TB", "2 units already here"]),
  option("rs-2u.server", "Sample Storage Rack server (RS-2U)", ["2U", "1 unit already here"]),
];
const currencies = ["USD", "EUR", "GBP", "CAD", "JPY"].map((c) => option(c));
const logins = [option("Proceed without a factory login (Not recommended)"), option("Record a new factory login")];
const attributes = ["Matter code", "Scanned", "Z-Wave DSK", "Zigbee install code"].map((a) => option(a));

const Section = ({ title, description, children }: { title: string; description?: string; children: ReactNode }) => (
  <Container header={<Header variant="h2" description={description} info={<Link variant="info">Info</Link>}>{title}</Header>}>{children}</Container>
);

export default function Add() {
  const [kind, setKind] = useState("Asset");
  const [text, setText] = useState<Record<string, string>>({ count: "1" });
  const [checked, setChecked] = useState<Record<string, boolean>>({ print: true });
  const [files, setFiles] = useState<File[]>([]);
  const [type, setType] = useState(types[0]);
  const [currency, setCurrency] = useState(currencies[0]);
  const [login, setLogin] = useState(logins[0]);
  const input = (key: string) => ({
    value: text[key] ?? "",
    onChange: ({ detail }: { detail: { value: string } }) => setText((before) => ({ ...before, [key]: detail.value })),
  });
  const check = (key: string) => ({
    checked: !!checked[key],
    onChange: ({ detail }: { detail: { checked: boolean } }) => setChecked((before) => ({ ...before, [key]: detail.checked })),
  });

  return (
    <Shell service={services.etc} active="#/add" crumbs={["Things", "Launch an instance"]}>
      <SpaceBetween size="s">
        <Header variant="h1" info={<Link variant="info">Info</Link>} description="Launch a thing into your house. It stays there until somebody moves it.">
          Launch an instance
        </Header>
        <Grid gridDefinition={[{ colspan: { default: 12, s: 8 } }, { colspan: { default: 12, s: 4 } }]}>
          <SpaceBetween size="s">
            <Section title="Name and tags">
              <FormField label="Name" stretch>
                <Grid gridDefinition={[{ colspan: { default: 12, xs: 8 } }, { colspan: { default: 12, xs: 4 } }]}>
                  <Input placeholder="e.g. Rack server" {...input("name")} />
                  <SpaceBetween direction="horizontal" size="xs">
                    <Button iconName="refresh" ariaLabel="Roll a random name" />
                    <Button>Add additional tags</Button>
                  </SpaceBetween>
                </Grid>
              </FormField>
            </Section>
            <Section title="Application and thing images (kind)" description="The kind decides what the thing can do: hold other things, run out, or pass its date.">
              <SpaceBetween size="s">
                <Tabs
                  disableContentPaddings
                  tabs={[
                    {
                      id: "quick",
                      label: "Quick Start",
                      content: (
                        <Box padding={{ top: "s" }}>
                          <div className={styles.tiles} role="radiogroup" aria-label="Kind">
                            {kinds.map(([name, path]) => (
                              <button key={name} type="button" role="radio" aria-checked={kind === name} className={styles.tile} onClick={() => setKind(name)}>
                                <svg viewBox="0 0 32 32" aria-hidden="true">
                                  <path d={path} />
                                </svg>
                                {name}
                              </button>
                            ))}
                          </div>
                        </Box>
                      ),
                    },
                    { id: "recent", label: "Recents", content: <Box padding={{ top: "s" }}>Asset: Rack server, launched Oct 29, 2026.</Box> },
                  ]}
                />
                <Grid gridDefinition={[{ colspan: { default: 12, xs: 8 } }, { colspan: { default: 12, xs: 4 } }]}>
                  <Box>
                    <Box fontWeight="bold">{kind} image</Box>
                    <Box color="text-body-secondary">img-{kind.toLowerCase()}-2026 · {kinds.find((k) => k[0] === kind)![2]}</Box>
                  </Box>
                  <FileUpload
                    value={files}
                    onChange={({ detail }) => setFiles(detail.value)}
                    accept="image/*"
                    i18nStrings={{ uploadButtonText: () => "Take a photo of the labels", dropzoneText: () => "Take a photo of the labels", removeFileAriaLabel: () => "Remove", errorIconAriaLabel: "Error" }}
                  />
                </Grid>
              </SpaceBetween>
            </Section>
            <Section title="Instance type">
              <SpaceBetween size="xs">
                <Grid gridDefinition={[{ colspan: { default: 12, xs: 8 } }, { colspan: { default: 12, xs: 4 } }]}>
                  <Select selectedOption={type} options={types} filteringType="auto" triggerVariant="option" onChange={({ detail }) => setType(detail.selectedOption)} />
                  <SpaceBetween direction="horizontal" size="xs">
                    <Button iconName="search">Look up a product</Button>
                    <Link href="#/types" variant="primary">Compare thing types</Link>
                  </SpaceBetween>
                </Grid>
              </SpaceBetween>
            </Section>
            <Section title="Key pair (factory login)" description="The user name and password printed on the bottom of the thing.">
              <SpaceBetween size="s">
                <Grid gridDefinition={[{ colspan: { default: 12, xs: 8 } }, { colspan: { default: 12, xs: 4 } }]}>
                  <Select selectedOption={login} options={logins} onChange={({ detail }) => setLogin(detail.selectedOption)} />
                  <Button iconName="add-plus" onClick={() => setLogin(logins[1])}>Create new factory login</Button>
                </Grid>
                {login === logins[1] && (
                  <ColumnLayout columns={2}>
                    <FormField label="Default user name"><Input {...input("user")} /></FormField>
                    <FormField label="Default password"><Input type="password" {...input("password")} /></FormField>
                  </ColumnLayout>
                )}
              </SpaceBetween>
            </Section>
            <Container header={<Header variant="h2" actions={<Button>Edit</Button>} info={<Link variant="info">Info</Link>}>Network settings (where)</Header>}>
              <KeyValuePairs
                columns={4}
                items={[
                  { label: "VPH", value: "loc-z6ef3e (House)" },
                  { label: "Availability Zone", value: "us-house-1a (Basement)" },
                  { label: "Subnet", value: "Storage rack, U20 Middle shelf" },
                  { label: "Bin", value: <Link href="#/bin">bin-jk6nr5 (Cable tote)</Link> },
                ]}
              />
            </Container>
            <Section title="Configure storage">
              <SpaceBetween size="s">
                <Checkbox {...check("holds")} description="For a server with cards or a toolbox.">Other things can go inside</Checkbox>
                <FormField label="Rack position" constraintText="Such as U5." stretch><Input {...input("rack")} /></FormField>
              </SpaceBetween>
            </Section>
            <ExpandableSection variant="container" headerText="Advanced details">
              <SpaceBetween size="m">
                <ColumnLayout columns={2}>
                  <FormField label="Serial number" info={<Checkbox {...check("unknown")}>Unknown</Checkbox>}>
                    <Input disabled={checked.unknown} {...input("serial")} />
                  </FormField>
                  <FormField label="Asset tag" constraintText="Optional"><Input {...input("tag")} /></FormField>
                  <FormField label="Vendor"><Input {...input("vendor")} /></FormField>
                  <FormField label="Product" constraintText="Leave empty if it is the same as above."><Input {...input("product")} /></FormField>
                  <FormField label="Model"><Input {...input("model")} /></FormField>
                  <FormField label="Seller"><Input {...input("seller")} /></FormField>
                  <FormField label="Bought on">
                    <DatePicker {...input("bought")} placeholder="YYYY/MM/DD" openCalendarAriaLabel={() => "Bought on"} />
                  </FormField>
                  <FormField label="Price">
                    <Grid disableGutters gridDefinition={[{ colspan: 7 }, { colspan: 5 }]}>
                      <Input inputMode="decimal" placeholder="0.00" {...input("price")} />
                      <Select ariaLabel="Currency" selectedOption={currency} options={currencies} onChange={({ detail }) => setCurrency(detail.selectedOption)} />
                    </Grid>
                  </FormField>
                  <FormField label="Part numbers" constraintText="UPC, ASIN or part number, one per line"><Textarea rows={2} {...input("parts")} /></FormField>
                  <FormField label="Other numbers of this unit" constraintText="Transparency label, MAC address or other ID, one per line"><Textarea rows={2} {...input("ids")} /></FormField>
                </ColumnLayout>
                <FormField label="User data (description)" stretch><Textarea rows={3} {...input("description")} /></FormField>
                <SpaceBetween direction="horizontal" size="xs">
                  <Select selectedOption={null} placeholder="Add attribute" options={attributes} onChange={() => {}} />
                  <Button iconName="add-plus">New attribute</Button>
                </SpaceBetween>
              </SpaceBetween>
            </ExpandableSection>
          </SpaceBetween>
          <div style={{ position: "sticky", top: 130 }}>
            <Container header={<Header variant="h2">Summary</Header>}>
              <SpaceBetween size="s">
                <FormField label="Number of instances" info={<Link variant="info">Info</Link>}>
                  <Input type="number" {...input("count")} />
                </FormField>
                <KeyValuePairs
                  items={[
                    { label: "Thing image (kind)", value: `${kind} (img-${kind.toLowerCase()}-2026)` },
                    { label: "Thing type", value: type.value },
                    { label: "Key pair (factory login)", value: login === logins[0] ? "None" : "New factory login" },
                    { label: "Firewall (lid)", value: "Cable tote lid" },
                    { label: "Storage (where)", value: "bin-jk6nr5 (Cable tote)" },
                  ]}
                />
                <Checkbox {...check("print")}>Print its label</Checkbox>
                <Alert type="info">Free tier: the first thing on any shelf costs nothing to put down. Picking it up again is billed in effort.</Alert>
                <SpaceBetween direction="horizontal" size="xs">
                  <Button variant="link">Cancel</Button>
                  <Button variant="primary">Launch instance</Button>
                </SpaceBetween>
                <Button variant="inline-link" iconName="script">Preview code</Button>
              </SpaceBetween>
            </Container>
          </div>
        </Grid>
      </SpaceBetween>
    </Shell>
  );
}
