import Avatar from "@cloudscape-design/chat-components/avatar";
import ChatBubble from "@cloudscape-design/chat-components/chat-bubble";
import SupportPromptGroup from "@cloudscape-design/chat-components/support-prompt-group";
import Alert from "@cloudscape-design/components/alert";
import Box from "@cloudscape-design/components/box";
import Button from "@cloudscape-design/components/button";
import ColumnLayout from "@cloudscape-design/components/column-layout";
import Container from "@cloudscape-design/components/container";
import Grid from "@cloudscape-design/components/grid";
import Header from "@cloudscape-design/components/header";
import KeyValuePairs from "@cloudscape-design/components/key-value-pairs";
import Link from "@cloudscape-design/components/link";
import PromptInput from "@cloudscape-design/components/prompt-input";
import SpaceBetween from "@cloudscape-design/components/space-between";
import StatusIndicator from "@cloudscape-design/components/status-indicator";
import { useState } from "react";
import { Shell } from "../Shell";

const user = <Avatar ariaLabel="basement-admin" initials="BA" />;
const q = <Avatar ariaLabel="Amazon Q" color="gen-ai" iconName="gen-ai" />;

export default function AmazonQ() {
  const [value, setValue] = useState("");
  return (
    <Shell service="q" active="#/amazon-q" crumbs={["Chat"]}>
      <SpaceBetween size="s">
        <Header
          variant="h2"
          info={<Link variant="info">Info</Link>}
          actions={
            <SpaceBetween direction="horizontal" size="xs">
              <Button iconName="status-info">What's new in Q</Button>
              <Button iconName="add-plus">New conversation</Button>
            </SpaceBetween>
          }
        >
          Amazon Q for Bins
        </Header>
        <Grid gridDefinition={[{ colspan: 9 }, { colspan: 3 }]}>
          <SpaceBetween size="xs">
            <ChatBubble type="outgoing" ariaLabel="basement-admin" avatar={user}>
              where are my scissors
            </ChatBubble>
            <ChatBubble type="incoming" ariaLabel="Amazon Q" avatar={q}>
              <SpaceBetween size="xs">
                <Box>
                  Great question. In a <Box variant="strong">Well-Architected household</Box>, scissors are a stateful, two-bladed cutting resource. Because they are stateful, they are always somewhere. Best practice is to know where.
                </Box>
                <ColumnLayout columns={2} variant="text-grid">
                  <div>
                    <Box variant="h4">Recommended procedure</Box>
                    <ol>
                      <li>In <Link>AWS Resource Explorer</Link>, search for <Box variant="code">type:scissors</Box>. Indexing takes 36 hours and covers tagged scissors.</li>
                      <li>Enable <Link>AWS Config</Link> to record changes to scissors from now on. Earlier movements are not recoverable.</li>
                      <li>In <Link>CloudTrail</Link>, filter for <Box variant="code">BorrowScissors</Box>. "Just borrowed them for a sec" is not logged.</li>
                      <li>Create a <Link>CloudWatch</Link> alarm on <Box variant="code">ScissorsCount &lt; 1</Box>. It will enter ALARM immediately. This is expected.</li>
                      <li>Open each bin and look inside. No SLA covers this step.</li>
                    </ol>
                  </div>
                  <div>
                    <Box variant="h4">Key considerations</Box>
                    <ul>
                      <li><Box variant="strong">Visibility:</Box> I am currently looking at 14 bins in us-basement-1. I cannot see the contents of any of them.</li>
                      <li><Box variant="strong">Durability:</Box> Scissors are designed for 99.999999999% durability. Durability does not imply findability.</li>
                      <li><Box variant="strong">Redundancy:</Box> Consider a second pair in another Availability Zone (shelf). You will lose both.</li>
                      <li><Box variant="strong">Security:</Box> Running with scissors is outside the shared responsibility model. It is your responsibility.</li>
                      <li><Box variant="strong">Cost:</Box> Buying new scissors is often cheaper than locating existing ones. New ones require scissors to open.</li>
                    </ul>
                  </div>
                </ColumnLayout>
                <div>
                  <Box variant="h4">Sources (5)</Box>
                  <ColumnLayout columns={3}>
                    <SpaceBetween size="xxxs">
                      <Link external fontSize="body-s">Binventory User Guide: Finding your resources (and accepting when you cannot)</Link>
                      <Link external fontSize="body-s">Well-Architected Framework, Household Lens: REL 7, sharp objects</Link>
                    </SpaceBetween>
                    <SpaceBetween size="xxxs">
                      <Link external fontSize="body-s">Best practices for tagging items that have handles</Link>
                      <Link external fontSize="body-s">AWS Config: supported resource types (scissors not yet listed)</Link>
                    </SpaceBetween>
                    <SpaceBetween size="xxxs">
                      <Link external fontSize="body-s">Knowledge Center: Why can't I see inside my bin?</Link>
                    </SpaceBetween>
                  </ColumnLayout>
                </div>
                <Alert type="info" action={<Button>Upgrade</Button>}>
                  <Box variant="strong">Ask about the location of objects with Amazon Q Business Pro.</Box> Your plan covers objects, not where they are.
                </Alert>
                <Box variant="small">Amazon Q is powered by generative AI and may be wrong about scissors. Verify responses, preferably by looking.</Box>
              </SpaceBetween>
            </ChatBubble>
            <ChatBubble type="outgoing" ariaLabel="basement-admin" avatar={user}>
              they were in the blue one last week
            </ChatBubble>
            <ChatBubble type="incoming" ariaLabel="Amazon Q" avatar={q}>
              I can help with blue. Blue is a color available in most Regions. Would you like me to create a tag policy for it?
            </ChatBubble>
            <SupportPromptGroup
              ariaLabel="Suggested follow-ups"
              alignment="horizontal"
              onItemClick={({ detail }) => setValue(detail.id)}
              items={[
                { id: "What are scissors?", text: "Tell me more about scissors" },
                { id: "Create a tag policy for blue", text: "Create a tag policy for blue" },
                { id: "Estimate the cost of new scissors", text: "Estimate the cost of new scissors" },
                { id: "Where is the tape", text: "Where is the tape" },
              ]}
            />
            <PromptInput
              value={value}
              onChange={({ detail }) => setValue(detail.value)}
              onAction={() => setValue("")}
              actionButtonIconName="send"
              actionButtonAriaLabel="Send"
              ariaLabel="Ask Amazon Q"
              placeholder="Ask Amazon Q a question that does not involve a location"
            />
          </SpaceBetween>
          <SpaceBetween size="s">
            <Container header={<Header variant="h2">Session details</Header>}>
              <KeyValuePairs
                items={[
                  { label: "Plan", value: "Amazon Q Free Tier" },
                  { label: "Questions remaining this month", value: "3 of 50" },
                  { label: "Context", value: "14 bins (contents excluded)" },
                  { label: "Region", value: "US Basement (us-basement-1)" },
                  { label: "Guardrails", value: <StatusIndicator type="success">Active: 1 denied topic (locations)</StatusIndicator> },
                  { label: "Data source sync", value: <StatusIndicator type="error">Failed: lid was on</StatusIndicator> },
                  { label: "Conversation ID", value: "q-conv-7d1f0a93c4" },
                ]}
              />
            </Container>
            <Container header={<Header variant="h2" counter="(4)">Recent conversations</Header>}>
              <SpaceBetween size="xs">
                <div><Link>where is the tape</Link><Box variant="small">Yesterday. Answered with a history of tape.</Box></div>
                <div><Link>is the soup still good</Link><Box variant="small">December 21. Declined.</Box></div>
                <div><Link>which box has the christmas lights</Link><Box variant="small">December 19. Suggested enabling versioning.</Box></div>
                <div><Link>why is there a second bin of cables</Link><Box variant="small">December 3. Created a support case.</Box></div>
              </SpaceBetween>
            </Container>
          </SpaceBetween>
        </Grid>
      </SpaceBetween>
    </Shell>
  );
}
