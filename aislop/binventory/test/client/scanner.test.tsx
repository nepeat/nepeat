// @vitest-environment happy-dom
import { render } from 'preact';
import { afterEach, expect, it, vi } from 'vitest';
import { ScanPanel } from '../../src/client/scanner.js';
import { listenForScans } from '../../src/client/scanning/keys.js';

afterEach(() => render(null, document.body));

function scan(text: string) {
  for (const key of [...text, 'Enter']) {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  }
}

it('groups interleaved codes by label but keeps a repeated barcode', ({ onTestFinished }) => {
  const codes: string[] = [];
  onTestFinished(listenForScans((read) => codes.push(...read)));
  const a = 'HTTPS://GEAR.EXAMPLE.ORG/BIN-R2HG5A';
  const b = 'HTTPS://GEAR.EXAMPLE.ORG/ITM-V3MH7D';
  for (const code of [a, b, 'BIN-R2HG5A', 'ITM-V3MH7D', 'BIN-R2HG5A']) scan(code);
  expect(codes).toEqual([a, b, 'BIN-R2HG5A']);
});

it('hands the hardware scanner to the active panel and back', () => {
  const unit = vi.fn();
  const place = vi.fn();
  const show = (choosing: boolean) =>
    render(
      <>
        <ScanPanel label="Serial number" paused={choosing} onCode={unit} />
        {choosing && <ScanPanel label="Place" onCode={place} />}
      </>,
      document.body,
    );
  show(false);
  show(true);
  scan('bin-k7f3qx');
  expect(place).toHaveBeenCalledExactlyOnceWith('bin-k7f3qx');
  expect(unit).not.toHaveBeenCalled();
  show(false);
  scan('DEMO-123');
  expect(unit).toHaveBeenCalledExactlyOnceWith('DEMO-123');
});

it('drops queued scans when the panel is paused', async () => {
  const unit = vi.fn();
  const show = (paused: boolean) => render(<ScanPanel label="Serial number" paused={paused} onCode={unit} />, document.body);
  show(false);
  scan('FIRST-1');
  scan('QUEUED-2');
  show(true);
  scan('PAUSED-3');
  show(false);
  scan('NEXT-4');
  await expect.poll(() => unit.mock.calls).toEqual([['FIRST-1'], ['NEXT-4']]);
});
