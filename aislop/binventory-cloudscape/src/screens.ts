import type { ComponentType } from "react";
import Home from "./screens/Home";
import Find from "./screens/Find";
import Places from "./screens/Places";
import Shelf from "./screens/Shelf";
import BinPage from "./screens/BinPage";
import ThingPage from "./screens/ThingPage";
import Add from "./screens/Add";
import Move from "./screens/Move";
import Stow from "./screens/Stow";
import Scan from "./screens/Scan";
import Count from "./screens/Count";
import PickList from "./screens/PickList";
import Order from "./screens/Order";
import Types from "./screens/Types";
import PrintLabels from "./screens/PrintLabels";
import Admin from "./screens/Admin";

export interface Screen {
  slug: string;
  caption: string;
  component: ComponentType;
}

export const screens: Screen[] = [
  { slug: "home", caption: "Home, as Console Home", component: Home },
  { slug: "find", caption: "Find, as Resource Explorer", component: Find },
  { slug: "places", caption: "Places, as a VPC resource map", component: Places },
  { slug: "shelf", caption: "Metal rack 2, as a Dedicated Host", component: Shelf },
  { slug: "bin", caption: "Cable tote, as an S3 bucket", component: BinPage },
  { slug: "thing", caption: "Rack server, as an EC2 instance", component: ThingPage },
  { slug: "add", caption: "Add, as Launch an instance", component: Add },
  { slug: "move", caption: "Move, as a migration task", component: Move },
  { slug: "stow", caption: "Stow, as an S3 upload", component: Stow },
  { slug: "scan", caption: "Scan, as a Rekognition demo", component: Scan },
  { slug: "count", caption: "Count, as AWS Config", component: Count },
  { slug: "picks", caption: "Pick list, as CodePipeline", component: PickList },
  { slug: "orders", caption: "Order being received, as a Snowball job", component: Order },
  { slug: "types", caption: "Types, as Instance types", component: Types },
  { slug: "labels", caption: "Print labels, as AWS Batch", component: PrintLabels },
  { slug: "admin", caption: "Admin, as Organizations", component: Admin },
];
