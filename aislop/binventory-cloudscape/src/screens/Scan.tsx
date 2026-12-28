import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ButtonDropdown from "@cloudscape-design/components/button-dropdown";
import CopyToClipboard from "@cloudscape-design/components/copy-to-clipboard";
import Container from "@cloudscape-design/components/container";
import Header from "@cloudscape-design/components/header";
import Input from "@cloudscape-design/components/input";
import Link from "@cloudscape-design/components/link";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator, { type StatusIndicatorProps } from "@cloudscape-design/components/status-indicator";
import Table from "@cloudscape-design/components/table";
import CodeView from "@cloudscape-design/code-view/code-view";
import jsonHighlight from "@cloudscape-design/code-view/highlight/json";
import { useState } from "react";
import type { BinColor, OurIcon } from "../ours/icons";
import { PLASTIC } from "../ours/icons";
import { Name } from "../parts";
import { services } from "../nav";
import { Shell } from "../Shell";
import css from "./Scan.module.css";

const Sticker = ({ x, y, name, tag }: { x: number; y: number; name: string; tag: string }) => (
  <g transform={`translate(${x} ${y})`}>
    <rect width="150" height="50" rx="3" fill="#e9e7e1" />
    <rect x="8" y="8" width="34" height="34" fill="#16181b" />
    <path d="M12 12h9v9h-9zM29 12h9v9h-9zM12 29h9v9h-9zM25 25h5v5h-5zM33 33h5v5h-5zM25 34h4v4h-4z" fill="#e9e7e1" />
    <text x="50" y="23" fontSize="13" fontWeight="700" fill="#16181b">
      {name}
    </text>
    <text x="50" y="40" fontSize="13" fontFamily="monospace" fill="#16181b">
      #{tag}
    </text>
  </g>
);

const Tote = ({ x, y, color }: { x: number; y: number; color: BinColor }) => (
  <g transform={`translate(${x} ${y})`}>
    <path d="M10 14h280l-16 166H26z" fill={PLASTIC[color]} />
    <path d="M10 14h280l-16 166H26z" fill="#000" opacity=".28" />
    <rect width="300" height="22" rx="5" fill={PLASTIC[color]} />
    <path d="M52 40v120M248 40v120" stroke="#000" strokeWidth="5" opacity=".22" />
  </g>
);

const Scene = () => (
  <g>
    <rect width="800" height="630" fill="#23262b" />
    <path d="M0 70h800M0 140h800M0 210h800M0 280h800M0 350h800M0 420h800M0 490h800" stroke="#2a2e34" strokeWidth="2" />
    <rect y="582" width="800" height="48" fill="#17191d" />
    <g fill="#6d727b">
      <rect x="34" width="16" height="630" />
      <rect x="752" width="16" height="630" />
    </g>
    <g fill="#8a6f4d">
      <rect x="24" y="44" width="756" height="16" />
    </g>
    <g fill="#3a3d43">
      <path d="M600 44v-24h90v24z" />
    </g>
    <text x="400" y="56" textAnchor="middle" fontSize="12" fontWeight="700" fill="#1c150c">
      U30 TOP SHELF
    </text>
    <g transform="translate(0 210)">
    <g fill="#8a6f4d">
      <rect x="24" y="338" width="756" height="18" />
      <rect x="24" y="52" width="756" height="16" />
    </g>
    <path d="M110 52V14h190v38zM330 52V24h150v28z" fill="#3a3d43" />
    <Tote x={82} y={158} color="blue" />
    <Tote x={432} y={158} color="gray" />
    <g fill="none" strokeLinecap="round">
      <path d="M150 165c-10-70 70-80 90-40s90 40 80-5-90-30-60 20" stroke="#0e0f12" strokeWidth="11" />
      <path d="M315 160c50 0 40 80 60 120s60 40 40 56" stroke="#0e0f12" strokeWidth="11" />
      <path d="M190 164c0-40-70-60-80-20s30 50 40 14" stroke="#c9cbd1" strokeWidth="6" />
    </g>
    <path d="M405 327l25 4-5 24-25-5z" fill="#b9bcc4" />
    <path d="M520 158v-46h60v46M610 158l20-70 30 6-18 64" fill="#4a4e56" />
    <Sticker x={157} y={240} name="Cable tote" tag="jk6nr5" />
    <Sticker x={507} y={240} name="Hardware tote" tag="cjzk62" />
    <text x="630" y="352" textAnchor="middle" fontSize="12" fontWeight="700" fill="#1c150c">
      U20 MIDDLE SHELF · kned5c
    </text>
    </g>
  </g>
);

const Bounds = ({ x, y, w, h, text, dashed }: { x: number; y: number; w: number; h: number; text: string; dashed?: boolean }) => (
  <g>
    <rect x={x} y={y} width={w} height={h} fill="none" stroke="#42b4ff" strokeWidth="2.5" strokeDasharray={dashed ? "7 5" : undefined} />
    <rect x={x - 1} y={y - 21} width={text.length * 7.4 + 14} height="21" fill="#42b4ff" />
    <text x={x + 6} y={y - 6} fontSize="12.5" fontWeight="700" fill="#06121f">
      {text}
    </text>
  </g>
);

const samples = [
  { name: "Middle shelf", view: "0 0 800 630" },
  { name: "Cable tote", view: "70 310 330 260" },
  { name: "Hardware tote", view: "420 310 330 260" },
  { name: "Label jk6nr5", view: "150 442 165 66" },
  { name: "Loose end", view: "310 470 160 110" },
];

interface Match {
  name: string;
  tag: string;
  icon: OurIcon;
  color?: BinColor;
  confidence: number;
  state: [StatusIndicatorProps.Type, string];
}

const matches: Match[] = [
  { name: "Cable tote", tag: "jk6nr5", icon: "bin", color: "blue", confidence: 99.4, state: ["success", "Stored"] },
  { name: "HDMI cable, 2 m", tag: "nc8q9w", icon: "asset", confidence: 97.8, state: ["success", "Stored"] },
  { name: "Ethernet cable, 10 m", tag: "mzs67n", icon: "asset", confidence: 61.2, state: ["warning", "Unverified"] },
  { name: "Jumper cables", tag: "85nf37", icon: "asset", confidence: 12.6, state: ["info", "In the Car"] },
];

const request = `{
  "Image": {
    "S3Object": {
      "Bucket": "u20-middle-shelf",
      "Name": "camera.jpg"
    }
  },
  "Query": "cable",
  "MaxLabels": 4
}`;

const box = (name: string, id: string, confidence: number, b?: number[]) => `    {
      "Name": "${name}",
      "Id": "${id}",
      "Confidence": ${confidence},
      "Instances": [${b ? `\n        { "BoundingBox": {\n            "Left": ${b[0]}, "Top": ${b[1]},\n            "Width": ${b[2]}, "Height": ${b[3]}\n        } }\n      ` : ""}]
    }`;

const response = `{
  "Labels": [
${[
  box("Cable tote", "bin-jk6nr5", 99.4, [0.1, 0.58, 0.38, 0.29]),
  box("HDMI cable, 2 m", "itm-nc8q9w", 97.8, [0.13, 0.48, 0.28, 0.12]),
  box("Ethernet cable, 10 m", "itm-mzs67n", 61.2, [0.45, 0.59, 0.09, 0.31]),
  box("Jumper cables", "itm-85nf37", 12.6),
].join(",\n")}
  ],
  "LabelModelVersion": "3.0"
}`;

const Code = ({ title, content, height }: { title: string; content: string; height?: number }) => (
  <Container
    header={
      <Header variant="h2" actions={<CopyToClipboard variant="icon" textToCopy={content} copyButtonAriaLabel={`Copy ${title}`} copySuccessText="Copied" copyErrorText="Failed" />}>
        {title}
      </Header>
    }
  >
    <div className={css.code} style={{ height }}>
      <CodeView content={content} highlight={jsonHighlight} lineNumbers />
    </div>
  </Container>
);

export default function Scan() {
  const [query, setQuery] = useState("cable");

  return (
    <Shell service={services.rekollection} active="#/scan" crumbs={["Label detection"]}>
      <SpaceBetween size="s">
        <Header
          variant="h1"
          info={<Link variant="info">Info</Link>}
          actions={
            <SpaceBetween direction="horizontal" size="xs">
              <Button iconName="refresh" ariaLabel="Refresh" />
              <ButtonDropdown
                items={[
                  { id: "count", text: "Count what is in the picture" },
                  { id: "move", text: "Move a match" },
                  { id: "add", text: "Add as a new thing" },
                  { id: "scripts", text: "Barcode scripts" },
                ]}
              >
                Actions
              </ButtonDropdown>
              <Button variant="primary" iconName="video-on">
                Open camera
              </Button>
            </SpaceBetween>
          }
        >
          Label detection
        </Header>
        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 7fr) minmax(0, 5fr)", gap: 12, alignItems: "start" }}>
          <Container header={<Header variant="h2" counter="(3 bounding boxes)">camera.jpg</Header>}>
            <SpaceBetween size="s">
              <svg className={css.photo} viewBox="0 0 800 630" role="img" aria-label="Camera picture of U20 Middle shelf">
                <Scene />
                <g transform="translate(0 210)">
                <Bounds x={82} y={156} w={302} h={184} text="Cable tote 99.4%" />
                <Bounds x={103} y={92} w={224} h={76} text="HDMI cable, 2 m 97.8%" />
                <Bounds x={358} y={160} w={72} h={198} text="Ethernet cable 61.2%" dashed />
                </g>
              </svg>
              <Box variant="awsui-key-label">Choose a sample image</Box>
              <div className={css.samples}>
                {samples.map((sample, i) => (
                  <button key={sample.name} type="button" className={css.sample} aria-pressed={i === 0} aria-label={sample.name} title={sample.name}>
                    <svg viewBox={sample.view} preserveAspectRatio="xMidYMid slice">
                      <Scene />
                    </svg>
                  </button>
                ))}
              </div>
              <div className={css.row}>
                <div className={css.drop}>
                  <Button iconName="upload">Use a different image</Button>
                  <span>or drop it here</span>
                </div>
                <div style={{ width: 230 }}>
                  <Input type="search" ariaLabel="Code, name or serial" placeholder="Code, name or serial" value={query} onChange={({ detail }) => setQuery(detail.value)} />
                </div>
                <Button>Find</Button>
              </div>
            </SpaceBetween>
          </Container>
          <SpaceBetween size="s">
            <Table
              items={matches}
              trackBy="tag"
              variant="container"
              contentDensity="compact"
              header={
                <Header variant="h2" counter="(4)" description="4 things match “cable”. Choose one. Last updated less than a minute ago.">
                  Results
                </Header>
              }
              columnDefinitions={[
                { id: "name", header: "Label", width: 220, cell: (m) => <Name name={m.name} icon={m.icon} color={m.color} /> },
                {
                  id: "confidence",
                  header: "Confidence",
                  cell: (m) => (
                    <div className={css.bar}>
                      <div className={css.track}>
                        <div style={{ width: `${m.confidence}%` }} />
                      </div>
                      {m.confidence}%
                    </div>
                  ),
                },
                { id: "state", header: "Status", width: 130, cell: (m) => <StatusIndicator type={m.state[0]}>{m.state[1]}</StatusIndicator> },
              ]}
            />
            <Code title="Request" content={request} />
            <Code title="Response" content={response} height={188} />
          </SpaceBetween>
        </div>
      </SpaceBetween>
    </Shell>
  );
}
