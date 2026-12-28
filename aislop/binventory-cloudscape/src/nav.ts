import type { SideNavigationProps } from "@cloudscape-design/components/side-navigation";
import { createElement } from "react";
import Badge from "@cloudscape-design/components/badge";

const link = (text: string, href: string, count?: string): SideNavigationProps.Item => ({
  type: "link",
  text,
  href,
  ...(count && { info: createElement(Badge, null, count) }),
});

export const navigation: SideNavigationProps.Item[] = [
  link("Home", "#/home"),
  link("Places", "#/places"),
  link("Scan", "#/scan"),
  link("Move", "#/move"),
  link("Stow", "#/stow"),
  link("Count", "#/count"),
  link("Pick lists", "#/picks"),
  link("Orders", "#/orders"),
  link("Types", "#/types"),
  link("Attributes", "#/attributes"),
  link("Print labels", "#/labels"),
  link("Barcode scripts", "#/scripts"),
  link("History", "#/history"),
  link("Account", "#/account"),
  link("Admin", "#/admin"),
  { type: "divider" },
  link("Lent out", "#/loans", "1"),
  link("Unverified or lost", "#/list/missing", "2"),
  link("Running low or out", "#/list/low", "2"),
  link("Lot dates", "#/list/dates", "1 past"),
  link("To scan", "#/list/to_scan", "0"),
  link("In use", "#/list/in_use", "1"),
  link("No location recorded", "#/list/unplaced", "1"),
  link("To sell", "#/list/for_sale", "1"),
  link("Sold, given away or thrown out", "#/list/gone", "1"),
];

export const adminNavigation: SideNavigationProps.Item[] = [
  link("Dashboard", "#/admin"),
  link("Households", "#/admin/households"),
  link("People", "#/admin/people"),
  link("Invite Codes", "#/admin/invite-codes"),
  link("UX Preview", "#/admin/ux-preview"),
  { type: "divider" },
  link("Inventory", "#/home"),
];
