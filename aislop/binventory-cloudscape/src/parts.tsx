import Box from "@cloudscape-design/components/box";
import BreadcrumbGroup from "@cloudscape-design/components/breadcrumb-group";
import Icon, { type IconProps } from "@cloudscape-design/components/icon";
import Link from "@cloudscape-design/components/link";
import SpaceBetween from "@cloudscape-design/components/space-between";
import "./ours/drawing.css";
import { type BinColor, type OurIcon, PATHS, PLASTIC } from "./ours/icons";
import rack from "./ours/rack.html?raw";

/** An icon of the real app inside Cloudscape's Icon. A bin has its color. */
export const AppIcon = ({ name, color, size }: { name: OurIcon; color?: BinColor; size?: IconProps.Size }) => (
  <Icon
    size={size}
    svg={
      <svg viewBox="0 0 24 24" focusable="false" aria-hidden="true">
        <path
          d={PATHS[name]}
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
          {...(color && { style: { fill: PLASTIC[color] } })}
        />
      </svg>
    }
  />
);

interface NameProps {
  name: string;
  /** The start of the ID, without #. */
  tag?: string;
  icon?: OurIcon;
  color?: BinColor;
  /** Such as U20. */
  elevation?: string;
  href?: string;
}

/** The name of a thing or place as in every list: icon, name as a link, and the start of its ID. */
export const Name = ({ name, tag, icon, color, elevation, href = "#/thing" }: NameProps) => (
  <SpaceBetween direction="horizontal" size="xxs" alignItems="center">
    {icon && <AppIcon name={icon} color={color} />}
    {elevation && <Box fontWeight="bold">{elevation}</Box>}
    <Link href={href}>{name}</Link>
    {tag && <Box variant="small">#{tag}</Box>}
  </SpaceBetween>
);

/** Where something is. */
export const Path = ({ places }: { places: string[] }) => (
  <BreadcrumbGroup items={places.map((text) => ({ text, href: "#/places" }))} />
);

/** The drawing of Metal rack 2, as the real app draws it. About 592 px wide. */
export const ShelfDrawing = () => <div className="ours" style={{ width: 592 }} dangerouslySetInnerHTML={{ __html: rack }} />;
