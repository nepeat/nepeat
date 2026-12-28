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
  { slug: "home", caption: "Home", component: Home },
  { slug: "find", caption: "Find", component: Find },
  { slug: "places", caption: "Places", component: Places },
  { slug: "shelf", caption: "Metal rack 2", component: Shelf },
  { slug: "bin", caption: "Cable tote", component: BinPage },
  { slug: "thing", caption: "Rack server", component: ThingPage },
  { slug: "add", caption: "Add", component: Add },
  { slug: "move", caption: "Move", component: Move },
  { slug: "stow", caption: "Stow", component: Stow },
  { slug: "scan", caption: "Scan", component: Scan },
  { slug: "count", caption: "Count", component: Count },
  { slug: "picks", caption: "Pick lists", component: PickList },
  { slug: "orders", caption: "Orders", component: Order },
  { slug: "types", caption: "Types", component: Types },
  { slug: "labels", caption: "Print labels", component: PrintLabels },
  { slug: "admin", caption: "Admin", component: Admin },
];
