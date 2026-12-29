import { useEffect, useState } from 'preact/hooks';
import { openSide } from '../duo.js';

/** One page with tabs, the same page with a list next to it, or the desktop with its own lists. */
export type Layout = 'phone' | 'pair' | 'wide';

const PAIR = matchMedia('screen and (min-width: 56rem)');
const WIDE = matchMedia('screen and (min-width: 69rem)');
/** On a short screen the tabs, and at times the phone's own controls, take a part of the width. */
const ROOMY = matchMedia('screen and (min-width: 40rem) and (height > 30rem), screen and (min-width: 56rem)');
/** The tabs stand at the side, and seven of them fit there. */
const LONG_BAR = matchMedia(
  'screen and (56rem <= width < 69rem) and (height >= 22.75rem), screen and (35rem <= width < 69rem) and (22.75rem <= height <= 30rem)',
);
const PRINT = matchMedia('print');
const STANDALONE = matchMedia('(display-mode: standalone)');
const EIGHT_TABS = matchMedia('(min-height: 26rem)');
const standalone = () => STANDALONE.matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

function useScreen<T>(look: () => T): T {
  const [seen, setSeen] = useState(look);
  useEffect(() => {
    const update = () => {
      if (!PRINT.matches) setSeen(look);
    };
    update();
    const all = [PAIR, WIDE, ROOMY, LONG_BAR, PRINT, STANDALONE, EIGHT_TABS];
    for (const each of all) each.addEventListener('change', update);
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('resize', update);
      for (const each of all) each.removeEventListener('change', update);
    };
  }, []);
  return seen;
}

const layout = (): Layout => (WIDE.matches ? 'wide' : PAIR.matches || openSide() ? 'pair' : 'phone');

export const useLayout = () => useScreen(layout);
export const useWide = () => useLayout() === 'wide';
/** True when two columns fit on one page. */
export const useRoomy = () => useScreen(() => ROOMY.matches);
export const useStandalone = () => useScreen(standalone);
export const useLongBar = () => useScreen(() => LONG_BAR.matches && (!standalone() || EIGHT_TABS.matches));
