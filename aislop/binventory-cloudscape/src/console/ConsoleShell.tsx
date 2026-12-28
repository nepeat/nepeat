import AppLayoutToolbar from "@cloudscape-design/components/app-layout-toolbar";
import type { AppLayoutProps } from "@cloudscape-design/components/app-layout";
import BreadcrumbGroup, { type BreadcrumbGroupProps } from "@cloudscape-design/components/breadcrumb-group";
import Flashbar, { type FlashbarProps } from "@cloudscape-design/components/flashbar";
import HelpPanel from "@cloudscape-design/components/help-panel";
import Icon from "@cloudscape-design/components/icon";
import SideNavigation, { type SideNavigationProps } from "@cloudscape-design/components/side-navigation";
import { type ReactNode, useState } from "react";
import "./console.css";
import { type Glyph, type ServiceColor, ServiceIcon, serviceIconUrl } from "./icons";

export interface Service {
  /** The title of the side navigation and the first breadcrumb. */
  name: string;
  glyph: Glyph;
  color: ServiceColor;
  home: string;
  items: SideNavigationProps.Item[];
}

export interface Favorite {
  name: string;
  glyph: Glyph;
  color: ServiceColor;
  href: string;
}

export interface ConsoleShellProps {
  service: Service;
  /** The href of the active side navigation link. */
  active: string;
  /** Breadcrumbs after the service name. */
  crumbs?: (string | BreadcrumbGroupProps.Item)[];
  /** Dismissible messages above the content. */
  flash?: FlashbarProps.MessageDefinition[];
  /** Content of the help panel on the right. Closed unless helpOpen is set. */
  help?: { header: string; body: ReactNode; footer?: ReactNode };
  helpOpen?: boolean;
  /** A SplitPanel element, open at the bottom unless splitPanelPosition says otherwise. */
  splitPanel?: ReactNode;
  splitPanelSize?: number;
  splitPanelPosition?: "side" | "bottom";
  contentType?: AppLayoutProps.ContentType;
  hideNavigation?: boolean;
  navigationClosed?: boolean;
  children: ReactNode;
}

interface Frame {
  favorites: Favorite[];
  region: string;
  account: string;
}

const isWide = window.innerWidth > 688;

const Curve = () => (
  <svg width="32" height="26" viewBox="0 0 32 26" aria-label="aws">
    <text x="16" y="15" textAnchor="middle" fontSize="17" fontWeight="700" fill="#fff" fontFamily="Open Sans, sans-serif" letterSpacing="-0.5">
      aws
    </text>
    <path d="M4 19c7 5 17 5 23 .6" fill="none" stroke="#ff9900" strokeWidth="2" strokeLinecap="round" />
    <path d="M23.500 18.600l4.300-.4-1.300 4" fill="none" stroke="#ff9900" strokeWidth="1.600" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

const Grid = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" aria-label="Services" fill="currentColor">
    {[1, 6.5, 12].flatMap((y) => [1, 6.5, 12].map((x) => <rect key={`${x}-${y}`} x={x} y={y} width="3" height="3" />))}
  </svg>
);

export function ConsoleShell({ favorites, region, account, ...props }: ConsoleShellProps & Frame) {
  const { service } = props;
  const [flash, setFlash] = useState(props.flash ?? []);
  const [navOpen, setNavOpen] = useState(isWide && !props.navigationClosed);
  const [helpOpen, setHelpOpen] = useState(isWide && (props.helpOpen ?? false));
  const [splitOpen, setSplitOpen] = useState(isWide);
  const [splitSize, setSplitSize] = useState(props.splitPanelSize ?? 360);

  return (
    <>
      <div id="console-top" className="console-top">
        <div className="console-global">
          <a className="console-brand" href="#/home"><Curve /></a>
          <a href="#/home"><Grid /></a>
          <div className="console-search">
            <Icon name="search" size="small" />
            <span>Search</span>
            <span>[Option+S]</span>
          </div>
          <a className="console-wide" href="#/home">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.500" aria-label="CloudShell">
              <path d="M1.500 2.500h13v11h-13zM4 6l2.500 2L4 10M8 10.500h3.500" />
            </svg>
          </a>
          <a className="console-wide" href="#/home"><Icon name="notification" /></a>
          <a className="console-wide" href="#/home"><Icon name="status-info" /></a>
          <a className="console-wide" href="#/home"><Icon name="settings" /></a>
          <a className="console-wide" href="#/home">{region} <Icon name="caret-down-filled" size="small" /></a>
          <a href="#/home">{account} <Icon name="caret-down-filled" size="small" /></a>
        </div>
        <div className="console-favorites">
          {favorites.map(({ name, glyph, color, href }) => (
            <a key={name} href={href}>
              <ServiceIcon glyph={glyph} color={color} size={18} />
              {name}
            </a>
          ))}
        </div>
      </div>
      <AppLayoutToolbar
        headerSelector="#console-top"
        footerSelector="#console-footer"
        contentType={props.contentType}
        maxContentWidth={Number.MAX_VALUE}
        navigationHide={props.hideNavigation}
        navigationOpen={navOpen}
        navigationWidth={260}
        onNavigationChange={({ detail }) => setNavOpen(detail.open)}
        navigation={
          <SideNavigation
            header={{ text: service.name, href: service.home, logo: { src: serviceIconUrl(service.glyph, service.color), alt: "" } }}
            activeHref={props.active}
            items={service.items}
          />
        }
        breadcrumbs={
          <BreadcrumbGroup
            items={[
              { text: service.name, href: service.home },
              ...(props.crumbs ?? []).map((crumb) => (typeof crumb === "string" ? { text: crumb, href: props.active } : crumb)),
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
        splitPanelPreferences={{ position: props.splitPanelPosition ?? "bottom" }}
        content={props.children}
      />
      <div id="console-footer" className="console-footer">
        <a href="#/home">CloudShell</a>
        <a href="#/home">Feedback</a>
        <span>© 2026, a parody. Not affiliated with Amazon Web Services, Inc.</span>
        <a href="#/home">Privacy</a>
        <a href="#/home">Terms</a>
        <a href="#/home">Cookie preferences</a>
      </div>
    </>
  );
}
