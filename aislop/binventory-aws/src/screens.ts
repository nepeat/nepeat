import type { ComponentType } from "react";
import ConsoleHome from "./screens/ConsoleHome";
import Bins from "./screens/Bins";
import LaunchBin from "./screens/LaunchBin";
import BinDetails from "./screens/BinDetails";
import IamPolicy from "./screens/IamPolicy";
import AccessDenied from "./screens/AccessDenied";
import Billing from "./screens/Billing";
import CloudWatch from "./screens/CloudWatch";
import CloudFormation from "./screens/CloudFormation";
import Glacier from "./screens/Glacier";
import Quotas from "./screens/Quotas";
import Health from "./screens/Health";
import TerminateBin from "./screens/TerminateBin";
import DeadLetters from "./screens/DeadLetters";
import AmazonQ from "./screens/AmazonQ";
import WhatsNew from "./screens/WhatsNew";

export interface Screen {
  slug: string;
  caption: string;
  component: ComponentType;
}

export const screens: Screen[] = [
  { slug: "home", caption: "Console Home", component: ConsoleHome },
  { slug: "bins", caption: "Bins", component: Bins },
  { slug: "launch", caption: "Launch a bin", component: LaunchBin },
  { slug: "bin-details", caption: "Bin details: soup-prod", component: BinDetails },
  { slug: "iam-policy", caption: "IAM policy editor", component: IamPolicy },
  { slug: "access-denied", caption: "Access denied: bin:OpenLid", component: AccessDenied },
  { slug: "billing", caption: "Billing and Cost Management", component: Billing },
  { slug: "cloudwatch", caption: "CloudWatch for bins", component: CloudWatch },
  { slug: "cloudformation", caption: "CloudFormation: put-sponge-in-bin", component: CloudFormation },
  { slug: "glacier", caption: "Glacier Deep Archive: restore a sweater", component: Glacier },
  { slug: "quotas", caption: "Service Quotas: soup cans per Region", component: Quotas },
  { slug: "health", caption: "Health Dashboard", component: Health },
  { slug: "terminate", caption: "Terminate bin", component: TerminateBin },
  { slug: "dead-letters", caption: "Simple Label Service: dead-letter queue", component: DeadLetters },
  { slug: "amazon-q", caption: "Amazon Q for Bins", component: AmazonQ },
  { slug: "whats-new", caption: "Introducing Amazon Binventory (Preview)", component: WhatsNew },
];
