// @vitest-environment happy-dom
import { options, render } from 'preact';
import { afterEach, expect, it, vi } from 'vitest';
import { UxPreview } from '../../src/client/ux-preview/page.js';

const modules = import.meta.glob<Record<string, unknown>>(['../../src/client/**/*.tsx', '!../../src/client/main.tsx', '!../../src/client/ux-preview/**'], { eager: true });

const PANES = 'A whole column, made of lists that are shown';
/** What the page leaves out, and why. Everything else has to be on it, also a component that is added later. */
const LEFT_OUT: Record<string, string> = {
  'hint-pass.tsx HintScanner': 'A whole page',
  'hint-pass.tsx HintOutbox': 'A whole page',
  'hint-pass.tsx HintStatus': 'Tells about hints that wait on this device, and the page keeps none',
  'wide/desk.tsx Beside': PANES,
  'wide/desk.tsx DeskEnd': PANES,
  'wide/type-panes.tsx TypePanes': PANES,
  'wide/panes.tsx Pane': 'The frame of such a column',
  'wide/panes.tsx SearchPane': PANES,
  'wide/panes.tsx LoansPane': PANES,
  'wide/panes.tsx ListPane': PANES,
  'wide/panes.tsx HistoryPane': PANES,
  'wide/panes.tsx QueuePane': PANES,
  'wide/panes.tsx ContentsPane': PANES,
  'wide/panes.tsx PlacePanes': PANES,
  'wide/panes.tsx HomePane': PANES,
};
const isWholePage = (name: string) => name.endsWith('Page') && name !== 'PendingPage';
const isComponent = (name: string, value: unknown) => /^[A-Z][a-z]/.test(name) && typeof value === 'function' && !('Provider' in value) && !/^class\b/.test(String(value));

const { happyDOM } = window as unknown as { happyDOM: { setViewport: (size: { width: number }) => void } };

// Neither is there without a browser: a camera, and what reads its pictures.
vi.stubGlobal('Worker', class extends EventTarget { postMessage() {} terminate() {} });
vi.stubGlobal('navigator', Object.create(navigator, { mediaDevices: { value: { getUserMedia: () => new Promise(() => undefined) } } }));

afterEach(() => render(null, document.body));

it('shows every component that the pages are made of', async () => {
  const shown = new Set<unknown>();
  const before = options.diffed;
  options.diffed = (node) => {
    shown.add(node.type);
    before?.(node);
  };
  for (const width of [382, 1280]) {
    happyDOM.setViewport({ width });
    render(<UxPreview>{null}</UxPreview>, document.body);
    await vi.waitFor(() => expect(document.querySelector('main')?.getAttribute('aria-busy')).toBe('false'), 20_000);
    render(null, document.body);
  }
  options.diffed = before;
  const missing = Object.entries(modules).flatMap(([path, exported]) => Object.entries(exported)
    .filter(([name, value]) => isComponent(name, value) && !isWholePage(name) && !shown.has(value))
    .map(([name]) => `${path.split('/client/').pop()} ${name}`));
  expect(missing.sort()).toEqual(Object.keys(LEFT_OUT).sort());
});
