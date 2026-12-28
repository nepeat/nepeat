import { applyTheme } from "@cloudscape-design/components/theming";
import { applyDensity, applyMode, Density, Mode } from "@cloudscape-design/global-styles";

const PAGE = "#0f141a";
const CONTAINER = "#161d26";
const BORDER = "#424650";
const ORANGE = "#ff9900";
const INK = "#0f141a";

/** The colors that people know from the real console, which are not the defaults of the library. */
export function applyConsoleTheme() {
  applyMode(Mode.Dark);
  applyDensity(Density.Compact);
  applyTheme({
    theme: {
      tokens: {
        colorBackgroundLayoutMain: PAGE,
        colorBackgroundLayoutToolbar: CONTAINER,
        colorBackgroundLayoutPanelContent: CONTAINER,
        colorBackgroundContainerContent: CONTAINER,
        colorBackgroundContainerHeader: CONTAINER,
        colorBackgroundInputDefault: CONTAINER,
        colorBorderDividerDefault: BORDER,
        colorBackgroundButtonPrimaryDefault: ORANGE,
        colorBackgroundButtonPrimaryHover: "#ffb84d",
        colorBackgroundButtonPrimaryActive: "#fbd8bf",
        colorBorderButtonPrimaryDefault: ORANGE,
        colorTextButtonPrimaryDefault: INK,
        colorTextButtonPrimaryHover: INK,
        colorTextButtonPrimaryActive: INK,
      },
    },
  });
}
