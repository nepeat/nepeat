import CodeView from "@cloudscape-design/code-view/code-view";
import json from "@cloudscape-design/code-view/highlight/json";
import Badge from "@cloudscape-design/components/badge";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import Container from "@cloudscape-design/components/container";
import CopyToClipboard from "@cloudscape-design/components/copy-to-clipboard";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import Link from "@cloudscape-design/components/link";
import SegmentedControl from "@cloudscape-design/components/segmented-control";
import Select from "@cloudscape-design/components/select";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import Tabs from "@cloudscape-design/components/tabs";
import TokenGroup from "@cloudscape-design/components/token-group";
import { useState } from "react";
import { Shell } from "../Shell";

const policy = `{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowRoommatesToLook",
      "Effect": "Allow",
      "Action": ["bin:DescribeBins", "bin:OpenLid"],
      "Resource": "arn:aws:bin:us-basement-1:123456789012:bin/*",
      "Condition": { "Bool": { "aws:BasementLightOn": "true" } }
    }, {
      "Sid": "DenyExpiredSoup",
      "Effect": "Deny",
      "Action": "soup:Eat",
      "Resource": "*",
      "Condition": { "DateGreaterThan": { "aws:CurrentTime": "\${aws:BestByDate}" } }
    }, {
      "Sid": "ExceptionApprovedVerbally",
      "Effect": "Allow",
      "Action": ["soup:Eat", "iam:PassRole"],
      "Resource": "*",
      "Principal": { "AWS": "arn:aws:iam::123456789012:role/HungryAtMidnight" }
    }
  ]
}`;

type Finding = { title: string; where: string; detail: string };

function Findings({ type, items }: { type: "error" | "warning" | "info"; items: Finding[] }) {
  return (
    <Box padding={{ horizontal: "l", bottom: "l" }}>
      <SpaceBetween size="xs">
      {items.map((f) => (
        <div key={f.title}>
          <StatusIndicator type={type}>
            <Box variant="span" fontWeight="bold">{f.title}</Box>
          </StatusIndicator>
          <Box variant="small" display="block" margin={{ left: "l" }}>
            {f.where} | {f.detail} <Link href="#/docs" fontSize="body-s">Learn more</Link>
          </Box>
        </div>
      ))}
    </SpaceBetween>
    </Box>
  );
}

const security: Finding[] = [
  { title: "Pass role with star in resource: allows lid-passing to any roommate", where: "Ln 20, Col 19", detail: "Includes roommates who have since moved out but still have a key." },
];
const errors: Finding[] = [
  { title: "Invalid date: BestByDate precedes the invention of the condition operator", where: "Ln 15, Col 63", detail: "soup-prod-old-DO-NOT-DELETE resolves to a date for which AWS has no calendar. The Deny does not apply." },
  { title: "Unsupported Principal: identity-based policies cannot name who is hungry", where: "Ln 21, Col 7", detail: "Remove the Principal element, or attach this statement to the refrigerator as a resource-based policy." },
];
const warnings: Finding[] = [
  { title: "Explicit deny overridden by behavior: soup:Eat", where: "Ln 12, Col 17", detail: "CloudTrail shows 14 successful soup:Eat calls by role/HungryAtMidnight in the last 90 days." },
  { title: "Condition key aws:BasementLightOn is not emitted by a bulb that is out", where: "Ln 9, Col 29", detail: "The bulb has been out since 2025. All Allow requests evaluate to false." },
  { title: "Deprecated resource: bin/* matches unknown-legacy", where: "Ln 8, Col 19", detail: "No one has confirmed what OpenLid does to this resource." },
];
const suggestions: Finding[] = [
  { title: "Add bin:CloseLid to complete the lid lifecycle", where: "Ln 7, Col 45", detail: "Principals with OpenLid and no CloseLid account for 100% of open lids." },
  { title: "Empty Sid justification: ExceptionApprovedVerbally", where: "Ln 17, Col 14", detail: "Record who approved it, and whether they were awake." },
];

export default function IamPolicy() {
  const [mode, setMode] = useState("json");
  const [tab, setTab] = useState("errors");
  return (
    <Shell service="iam" active="#/iam-policy" crumbs={["Policies", "HouseholdSoupAccess", "Edit policy"]}>
      <SpaceBetween size="s">
        <Header
          variant="h1"
          info={<Link variant="info">Info</Link>}
          description="Step 1 of 2. Add permissions by selecting services, actions, resources, and conditions. Changes apply to all 4 household members within 1 business week."
          actions={
            <SpaceBetween direction="horizontal" size="xs">
              <Button variant="link">Try the previous policy editor</Button>
              <Button>Cancel</Button>
              <Button variant="primary">Next</Button>
            </SpaceBetween>
          }
        >
          Specify permissions
        </Header>
        <Grid gridDefinition={[{ colspan: 8 }, { colspan: 4 }]}>
          <Container
            disableContentPaddings
            header={
              <Header
                variant="h2"
                actions={
                  <SpaceBetween direction="horizontal" size="xs">
                    <SegmentedControl
                      selectedId={mode}
                      onChange={({ detail }) => setMode(detail.selectedId)}
                      options={[{ id: "visual", text: "Visual" }, { id: "json", text: "JSON" }]}
                    />
                    <Button iconName="gen-ai">Explain with Amazon Q</Button>
                  </SpaceBetween>
                }
              >
                Policy editor
              </Header>
            }
          >
            <CodeView
              content={policy}
              highlight={json}
              lineNumbers
              actions={<CopyToClipboard variant="icon" textToCopy={policy} copyButtonAriaLabel="Copy policy" copySuccessText="Policy copied" copyErrorText="Copy failed" />}
            />
          </Container>
          <Container header={<Header variant="h2" actions={<Button>Remove</Button>}>Edit statement</Header>} fitHeight>
            <SpaceBetween size="m">
              <div>
                <Box variant="h4">DenyExpiredSoup</Box>
                <Badge color="red">Deny</Badge> <Badge>Explicit</Badge>
              </div>
              <div>
                <Box variant="awsui-key-label">Add actions for Soup</Box>
                <TokenGroup items={[{ label: "soup:Eat", dismissLabel: "Remove soup:Eat" }]} />
              </div>
              <div>
                <Box variant="awsui-key-label">Available services</Box>
                <Select selectedOption={{ label: "Soup", value: "soup" }} options={[{ label: "Soup", value: "soup" }, { label: "Lids", value: "lids" }]} />
              </div>
              <div>
                <Box variant="awsui-key-label">Access level - write</Box>
                <Box>Eat (irreversible)</Box>
                <Box variant="small">Dependent actions: spoon:Acquire, bowl:Wash. The second has never been invoked.</Box>
              </div>
              <div>
                <Box variant="awsui-key-label">Add a resource</Box>
                <Button iconName="add-plus">Add ARN</Button>
              </div>
              <div>
                <Box variant="awsui-key-label">Include a condition (optional)</Box>
                <Box>DateGreaterThan aws:CurrentTime</Box>
                <Box variant="small">Value is read from the lid. If the label has faded, the request is evaluated by smell.</Box>
              </div>
              <Button iconName="add-plus">Add new statement</Button>
              <Box variant="small">4,998 of 6,144 characters remaining. Whitespace and regret are not counted.</Box>
            </SpaceBetween>
          </Container>
        </Grid>
        <Container disableContentPaddings>
          <Tabs
            activeTabId={tab}
            onChange={({ detail }) => setTab(detail.activeTabId)}
            tabs={[
              { id: "security", label: "Security: 1", content: <Findings type="warning" items={security} /> },
              { id: "errors", label: "Errors: 2", content: <Findings type="error" items={errors} /> },
              { id: "warnings", label: "Warnings: 3", content: <Findings type="warning" items={warnings} /> },
              { id: "suggestions", label: "Suggestions: 2", content: <Findings type="info" items={suggestions} /> },
            ]}
          />
        </Container>
      </SpaceBetween>
    </Shell>
  );
}
