import AppLayout, { type AppLayoutProps } from "@cloudscape-design/components/app-layout";
import BreadcrumbGroup, { type BreadcrumbGroupProps } from "@cloudscape-design/components/breadcrumb-group";
import Flashbar, { type FlashbarProps } from "@cloudscape-design/components/flashbar";
import Input from "@cloudscape-design/components/input";
import SideNavigation from "@cloudscape-design/components/side-navigation";
import TopNavigation from "@cloudscape-design/components/top-navigation";
import { type ReactNode, useState } from "react";
import { adminNavigation, navigation } from "./nav";

export interface ShellProps {
  /** The href of the active navigation link, such as "#/places". */
  active: string;
  /** The path of the opened place, or nothing. */
  crumbs?: BreadcrumbGroupProps.Item[];
  /** What is in the search field above. */
  query?: string;
  /** Has the navigation of the Admin pages. */
  admin?: boolean;
  flash?: FlashbarProps.MessageDefinition[];
  /** A SplitPanel. */
  splitPanel?: ReactNode;
  splitPanelPosition?: "side" | "bottom";
  splitPanelSize?: number;
  contentType?: AppLayoutProps.ContentType;
  children: ReactNode;
}

const isWide = window.innerWidth > 688;

export function Shell(props: ShellProps) {
  const [search, setSearch] = useState(props.query ?? "");
  const [navOpen, setNavOpen] = useState(isWide);
  const [splitOpen, setSplitOpen] = useState(isWide);
  const [splitSize, setSplitSize] = useState(props.splitPanelSize ?? 480);

  return (
    <>
      <div id="top-nav" style={{ position: "sticky", top: 0, zIndex: 1002 }}>
        <TopNavigation
          identity={{ href: "#/home", title: "binventory" }}
          search={!props.admin && (
            <Input
              type="search"
              ariaLabel="Search"
              placeholder="Name, serial, tag or bin code"
              value={search}
              onChange={({ detail }) => setSearch(detail.value)}
            />
          )}
          utilities={props.admin ? [] : [{ type: "button", variant: "primary-button", iconName: "add-plus", text: "Add", href: "#/add" }]}
        />
      </div>
      <AppLayout
        headerSelector="#top-nav"
        contentType={props.contentType}
        navigationOpen={navOpen}
        onNavigationChange={({ detail }) => setNavOpen(detail.open)}
        navigation={
          <SideNavigation
            header={props.admin ? { text: "Admin", href: "#/admin" } : { text: "binventory", href: "#/home" }}
            activeHref={props.active}
            items={props.admin ? adminNavigation : navigation}
          />
        }
        breadcrumbs={props.crumbs && <BreadcrumbGroup items={props.crumbs} />}
        notifications={props.flash && <Flashbar items={props.flash} />}
        toolsHide
        splitPanel={props.splitPanel}
        splitPanelOpen={splitOpen}
        onSplitPanelToggle={({ detail }) => setSplitOpen(detail.open)}
        splitPanelSize={splitSize}
        onSplitPanelResize={({ detail }) => setSplitSize(detail.size)}
        splitPanelPreferences={{ position: props.splitPanelPosition ?? "side" }}
        content={props.children}
      />
    </>
  );
}
