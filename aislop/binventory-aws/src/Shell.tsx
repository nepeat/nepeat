import AppLayout, { type AppLayoutProps } from "@cloudscape-design/components/app-layout";
import BreadcrumbGroup from "@cloudscape-design/components/breadcrumb-group";
import Flashbar, { type FlashbarProps } from "@cloudscape-design/components/flashbar";
import HelpPanel from "@cloudscape-design/components/help-panel";
import Input from "@cloudscape-design/components/input";
import SideNavigation from "@cloudscape-design/components/side-navigation";
import TopNavigation from "@cloudscape-design/components/top-navigation";
import { type ReactNode, useState } from "react";
import { ACCOUNT, REGION, REGIONS, USER } from "./data";
import { type ServiceKey, services } from "./nav";

export interface ShellProps {
  /** Selects the side navigation and the first breadcrumb. */
  service: ServiceKey;
  /** The href of the active side navigation link. */
  active: string;
  /** Breadcrumbs after the service name. */
  crumbs: string[];
  /** Dismissible messages above the content. */
  flash?: FlashbarProps.MessageDefinition[];
  /** Content of the help panel on the right. Closed unless helpOpen is set. */
  help?: { header: string; body: ReactNode; footer?: ReactNode };
  helpOpen?: boolean;
  /** A SplitPanel element, open at the bottom. */
  splitPanel?: ReactNode;
  splitPanelSize?: number;
  contentType?: AppLayoutProps.ContentType;
  hideNavigation?: boolean;
  children: ReactNode;
}

export function Shell(props: ShellProps) {
  const service = services[props.service];
  const [search, setSearch] = useState("");
  const [flash, setFlash] = useState(props.flash ?? []);
  const [navOpen, setNavOpen] = useState(!props.hideNavigation);
  const [helpOpen, setHelpOpen] = useState(props.helpOpen ?? false);
  const [splitOpen, setSplitOpen] = useState(true);
  const [splitSize, setSplitSize] = useState(props.splitPanelSize ?? 360);

  return (
    <>
      <div id="top-nav" style={{ position: "sticky", top: 0, zIndex: 1002 }}>
        <TopNavigation
          identity={{ href: "#/home", title: "aws" }}
          search={
            <Input
              type="search"
              ariaLabel="Search"
              placeholder="Search for services, bins, docs, and lids   [Alt+S]"
              value={search}
              onChange={({ detail }) => setSearch(detail.value)}
            />
          }
          utilities={[
            { type: "button", iconName: "gen-ai", title: "Amazon Q", ariaLabel: "Amazon Q", href: "#/amazon-q" },
            { type: "button", iconName: "notification", ariaLabel: "Notifications", badge: true, href: "#/health" },
            { type: "button", iconName: "status-info", ariaLabel: "Support", href: "#/quotas" },
            { type: "button", iconName: "settings", ariaLabel: "Settings", href: "#/home" },
            {
              type: "menu-dropdown",
              text: REGION.name,
              items: REGIONS.map((r) => ({ id: r.code, text: r.name, description: r.note ? `${r.code} - ${r.note}` : r.code })),
            },
            {
              type: "menu-dropdown",
              text: `${USER} @ ${ACCOUNT}`,
              items: [
                { id: "account", text: "Account" },
                { id: "household", text: "Household" },
                { id: "quotas", text: "Service Quotas" },
                { id: "billing", text: "Billing and Cost Management" },
                { id: "credentials", text: "Security credentials" },
                { id: "signout", text: "Sign out" },
              ],
            },
          ]}
        />
      </div>
      <AppLayout
        headerSelector="#top-nav"
        contentType={props.contentType}
        navigationHide={props.hideNavigation}
        navigationOpen={navOpen}
        onNavigationChange={({ detail }) => setNavOpen(detail.open)}
        navigation={
          <SideNavigation header={{ text: service.name, href: service.home }} activeHref={props.active} items={service.items} />
        }
        breadcrumbs={
          <BreadcrumbGroup
            items={[
              { text: service.name, href: service.home },
              ...props.crumbs.map((text) => ({ text, href: props.active })),
            ]}
          />
        }
        notifications={
          flash.length > 0 ? (
            <Flashbar
              items={flash.map((item, i) => ({
                id: String(i),
                dismissible: true,
                onDismiss: () => setFlash(flash.filter((f) => f !== item)),
                ...item,
              }))}
            />
          ) : undefined
        }
        toolsHide={!props.help}
        toolsOpen={helpOpen}
        onToolsChange={({ detail }) => setHelpOpen(detail.open)}
        tools={
          props.help && (
            <HelpPanel header={<h2>{props.help.header}</h2>} footer={props.help.footer}>
              {props.help.body}
            </HelpPanel>
          )
        }
        splitPanel={props.splitPanel}
        splitPanelOpen={splitOpen}
        onSplitPanelToggle={({ detail }) => setSplitOpen(detail.open)}
        splitPanelSize={splitSize}
        onSplitPanelResize={({ detail }) => setSplitSize(detail.size)}
        splitPanelPreferences={{ position: "bottom" }}
        content={props.children}
      />
    </>
  );
}
