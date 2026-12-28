import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import Checkbox from "@cloudscape-design/components/checkbox";
import Container from "@cloudscape-design/components/container";
import DatePicker from "@cloudscape-design/components/date-picker";
import FileUpload from "@cloudscape-design/components/file-upload";
import Form from "@cloudscape-design/components/form";
import FormField from "@cloudscape-design/components/form-field";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import Input from "@cloudscape-design/components/input";
import Link from "@cloudscape-design/components/link";
import Select, { type SelectProps } from "@cloudscape-design/components/select";
import SpaceBetween from "@cloudscape-design/components/space-between";
import Textarea from "@cloudscape-design/components/textarea";
import Tiles from "@cloudscape-design/components/tiles";
import { useState } from "react";
import { Name } from "../parts";
import { Shell } from "../Shell";
import { Activity, events } from "./Home";

const offers = ["Shelf", "Organizer", "Bin", "Asset", "One-off", "Consumable", "Food"];
const types = [
  "New type, or none",
  "Example HDMI cable (HD-2M)",
  "Example Network card (NC-2)",
  "Example Tools Cordless drill (ET-771)",
  "Example Tools Multimeter (EM-20)",
  "Sample Storage Hard drive 8 TB (SX-8000)",
  "Sample Storage Rack server (RS-2U)",
];
const currencies = "USD EUR GBP CAD JPY AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BRL BSD BTN BWP BYN BZD CDF CHF CLP CNY COP CRC CUC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB FJD FKP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HRK HTG HUF IDR ILS INR IQD IRR ISK JMD JOD KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLL SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX UYU UZS VES VND VUV WST XAF XCD XDR XOF XPF XSU YER ZAR ZMW ZWL".split(" ");
const attributes = ["Matter code", "Scanned", "Z-Wave DSK", "Zigbee install code"];
const option = (value: string): SelectProps.Option => ({ value, label: value });

function AddForm() {
  const [offer, setOffer] = useState("Asset");
  const [text, setText] = useState<Record<string, string>>({});
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [files, setFiles] = useState<File[]>([]);
  const [type, setType] = useState(option(types[0]));
  const [currency, setCurrency] = useState(option("USD"));
  const input = (key: string) => ({
    value: text[key] ?? "",
    onChange: ({ detail }: { detail: { value: string } }) => setText((before) => ({ ...before, [key]: detail.value })),
  });
  const check = (key: string) => ({
    checked: !!checked[key],
    onChange: ({ detail }: { detail: { checked: boolean } }) => setChecked((before) => ({ ...before, [key]: detail.checked })),
  });
  return (
    <form onSubmit={(e) => e.preventDefault()}>
      <Form header={<Header variant="h1">Add something</Header>} actions={<Button variant="primary">Add</Button>}>
        <Container>
          <SpaceBetween size="m">
            <FormField label="Where" info={<Link variant="info">Change</Link>} stretch>
              <SpaceBetween direction="horizontal" size="xxs">
                <Name name="House" tag="z6ef3e" icon="stationary" />
                <Box>›</Box>
                <Name name="Basement" tag="skf3n4" icon="stationary" />
                <Box>›</Box>
                <Name name="Storage rack" tag="ta34b8" icon="stationary" />
                <Box>›</Box>
                <Name name="Middle shelf" tag="kned5c" icon="stationary" elevation="U20" />
                <Box>›</Box>
                <Name name="Cable tote" tag="jk6nr5" icon="bin" color="blue" />
              </SpaceBetween>
            </FormField>
            <FormField label="What is it?" stretch>
              <Tiles value={offer} onChange={({ detail }) => setOffer(detail.value)} columns={4} items={offers.map((o) => ({ value: o, label: o }))} />
            </FormField>
            <SpaceBetween direction="horizontal" size="xs">
              <FileUpload
                value={files}
                onChange={({ detail }) => setFiles(detail.value)}
                accept="image/*"
                i18nStrings={{ uploadButtonText: () => "Take a photo of the labels", dropzoneText: () => "Take a photo of the labels", removeFileAriaLabel: () => "Remove", errorIconAriaLabel: "Error" }}
              />
              <Button formAction="none" iconName="search" ariaLabel="Look up a product">Look up</Button>
            </SpaceBetween>
            <FormField label="Name" stretch>
              <Grid disableGutters gridDefinition={[{ colspan: 11 }, { colspan: 1 }]}>
                <Input placeholder="Asset" {...input("name")} />
                <Button formAction="none" variant="icon" iconName="refresh" ariaLabel="Roll a random name" />
              </Grid>
            </FormField>
            <FormField label="Serial number" info={<Checkbox {...check("unknown")}>Unknown</Checkbox>} stretch>
              <Input disabled={checked.unknown} placeholder={checked.unknown ? "Unknown" : ""} {...input("serial")} />
            </FormField>
            <FormField label="Asset tag" constraintText="Optional" info={<Link variant="info">Factory login</Link>} stretch>
              <Input {...input("tag")} />
            </FormField>
            <FormField label="Other numbers of this unit" constraintText="Transparency label, MAC address or other ID · one per line" stretch>
              <Textarea rows={1} {...input("ids")} />
            </FormField>
            <FormField label="Type" stretch>
              <Select selectedOption={type} options={types.map(option)} onChange={({ detail }) => setType(detail.selectedOption)} />
            </FormField>
            <FormField label="Vendor" stretch>
              <Input {...input("vendor")} />
            </FormField>
            <Grid gridDefinition={[{ colspan: { default: 12, xs: 6 } }, { colspan: { default: 12, xs: 6 } }]}>
              <FormField label="Product" constraintText="Leave empty if it is the same as above.">
                <Input {...input("product")} />
              </FormField>
              <FormField label="Model">
                <Input {...input("model")} />
              </FormField>
            </Grid>
            <FormField label="Part numbers" constraintText="UPC, ASIN or part number · one per line" stretch>
              <Textarea rows={1} {...input("parts")} />
            </FormField>
            <Grid gridDefinition={[{ colspan: { default: 12, xs: 5 } }, { colspan: { default: 12, xs: 7 } }]}>
              <FormField label="Bought on">
                <DatePicker {...input("bought")} placeholder="YYYY/MM/DD" openCalendarAriaLabel={() => "Bought on"} />
              </FormField>
              <FormField label="Price">
                <Grid disableGutters gridDefinition={[{ colspan: 7 }, { colspan: 5 }]}>
                  <Input inputMode="decimal" placeholder="0.00" {...input("price")} />
                  <Select ariaLabel="USD" selectedOption={currency} options={currencies.map(option)} filteringType="auto" onChange={({ detail }) => setCurrency(detail.selectedOption)} />
                </Grid>
              </FormField>
            </Grid>
            <FormField label="Seller" stretch>
              <Input {...input("seller")} />
            </FormField>
            <FormField label="Rack position" stretch>
              <Input {...input("rack")} />
            </FormField>
            <Checkbox {...check("holds")} description="For a server with cards or a toolbox.">Other things can go inside</Checkbox>
            <FormField label="Description" stretch>
              <Textarea rows={3} {...input("description")} />
            </FormField>
            <SpaceBetween direction="horizontal" size="xs">
              <Select selectedOption={null} placeholder="Add attribute…" options={attributes.map(option)} onChange={() => {}} />
              <Button formAction="none" iconName="add-plus">New attribute</Button>
            </SpaceBetween>
            <Checkbox {...check("print")}>Print its label</Checkbox>
          </SpaceBetween>
        </Container>
      </Form>
    </form>
  );
}

export default function Add() {
  return (
    <Shell active="">
      <Grid gridDefinition={[{ colspan: { default: 12, s: 5 } }, { colspan: { default: 12, s: 7 } }]}>
        <AddForm />
        <Activity rows={events} />
      </Grid>
    </Shell>
  );
}
