// @vitest-environment happy-dom
import { render } from 'preact';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../src/client/api.js';
import { batchOf } from '../../src/client/printing/batch.js';
import { Jobs, useLabelSender } from '../../src/client/printing/jobs.js';
import { sendLabel, sendSticker } from '../../src/client/printing/label.js';
import { useLabelOption } from '../../src/client/printing/label-option.js';
import { forgetNewLabel, sendNewLabel, unsentLabels } from '../../src/client/printing/new-label.js';
import { PrinterPicker, usePrinter } from '../../src/client/printing/picker.js';
import { drawZebra } from '../../src/client/printing/picture.js';
import { reroute } from '../../src/client/printing/reroute.js';
import { ScanPanel } from '../../src/client/scanner.js';
import type { PrinterTarget } from '../../src/shared/printers.js';
import type { PrintJob, PrintOverview } from '../../src/shared/printing.js';
import type { Thing } from '../../src/shared/types.js';

vi.mock('../../src/client/printing/printers.js', () => ({
  AddPrinter: ({ address }: { address: string }) => <p>Add {address}</p>,
}));
vi.mock('../../src/client/printing/bars.js', () => ({ barsOf: async () => new Uint8ClampedArray(145) }));
vi.mock('../../src/client/printing/picture.js', async (original) => ({
  ...await original<typeof import('../../src/client/printing/picture.js')>(),
  loadFonts: vi.fn(),
  drawLabel: vi.fn(),
  drawZebra: vi.fn(),
  readPicture: () => 'tape',
  readZebra: () => 'zebra',
}));

const browser: PrinterTarget = {
  id: 1, name: 'Browser tape', kind: 'signmaker', connection: 'browser', daemonId: null, address: null, port: null,
  serialNumber: null, dpi: 203, media: 'tape', problem: null, battery: null, online: false,
};
const zebra: PrinterTarget = {
  ...browser, id: 2, name: 'Desk', kind: 'zebra', connection: 'network', daemonId: 1, address: '192.0.2.40',
  port: 9100, dpi: 300, media: '2x1', online: true,
};
const mobile: PrinterTarget = { ...zebra, id: 3, name: 'Cart', address: '192.0.2.41', dpi: 203, battery: 15 };
const overview: PrintOverview = {
  printers: [browser, zebra, mobile], lastPrinterId: zebra.id, daemons: [], isAdmin: false, computers: [], jobs: [],
};
const thing = { id: 'k7f3qx'.padEnd(26, 'z'), name: 'Tape measure', code: 'itm-k7f3qx', type: 'asset', assetTag: '', tier: null } as Thing;
const job: PrintJob = {
  id: 40, printerId: zebra.id, attempt: 3, thing, length: 25, state: 'failed', isOld: false, problem: 'Out of labels',
  sentBy: 'June', createdAt: 100, computer: null,
};
const publicUrl = 'https://example.org';
const root = document.body.appendChild(document.createElement('div'));
const select = () => document.querySelector<HTMLSelectElement>('select[aria-label="Printer"]')!;
const button = (text: string) => [...document.querySelectorAll('button')].find((button) => button.textContent.includes(text))!;
const type = async (code: string) => {
  button('Scan or enter IP').click();
  await expect.poll(() => document.querySelector('dialog[open]')).not.toBeNull();
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Printer code or IP address"]')!;
  input.value = code;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await Promise.resolve();
  input.form!.requestSubmit();
};

beforeEach(() => {
  vi.spyOn(api, 'sendLabel').mockResolvedValue({ id: 5 });
  vi.spyOn(api, 'session').mockResolvedValue({ publicUrl, name: 'June' });
  vi.spyOn(api, 'answerJobs').mockResolvedValue(overview);
  vi.spyOn(api, 'labelPicture').mockResolvedValue({ png: '' });
  vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never);
  vi.spyOn(api, 'detail').mockResolvedValue({
    thing, now: 10, version: 'v1', deleteVersion: 'v1', hasFactoryLogin: false, attributes: [], contents: [], history: [], files: [], orders: [],
  });
});

afterEach(() => {
  render(null, root);
  vi.restoreAllMocks();
  vi.clearAllMocks();
  localStorage.clear();
});

function Pick({ data, tapeOnly }: { data?: PrintOverview; tapeOnly?: boolean }) {
  const picker = usePrinter(data, { tapeOnly });
  return <PrinterPicker {...picker} />;
}

describe('choosing a printer', () => {
  it('announces changes at the selected printer, without a notice or a visible ready line', () => {
    const show = (printer: PrinterTarget) =>
      render(<Pick data={{ ...overview, lastPrinterId: browser.id, printers: [printer, zebra] }} />, root);
    show(browser);
    const status = root.querySelector('[role="status"]')!;
    expect(status.id).toBe(select().getAttribute('aria-describedby'));
    expect(status.getAttribute('aria-atomic')).toBe('true');
    expect(status.querySelector('.printer-offline')?.textContent).toBe('Offline');
    expect(status.querySelector('a')?.getAttribute('href')).toBe('/printer');
    expect(status.querySelector('small')?.textContent).toBe('No computer online. Labels will wait.');
    expect(select().options[0]!.textContent).toBe('Browser tape · offline');
    expect(select().options[1]!.textContent).toBe('Desk · 192.0.2.40');

    show({ ...browser, online: true, problem: 'There is no ribbon' });
    expect(status.querySelector('.printer-attention')?.textContent).toBe('Needs attention');
    expect(status.querySelector('small')?.textContent).toBe('No ribbon. Labels will wait.');
    expect(select().options[0]!.textContent).toBe('Browser tape · needs attention');

    show({ ...browser, online: true });
    expect(status.querySelector('.printer-ready .unseen')?.textContent).toBe('Ready to print');
    expect(select().options[0]!.textContent).toBe('Browser tape');
    expect(root.querySelector('small, .notice')).toBeNull();
    expect(root.querySelector('.printer-value')?.textContent).toBe('Browser tape');
  });

  it.each([
    [browser, false, 'The printer tab is not responding', 'attention', 'Wake the printer tab.'],
    [browser, true, 'The printer is paused', 'attention', 'Printer paused.'],
    [browser, true, 'Another program on this computer is using the printer', 'attention', 'USB in use on Studio.'],
    [zebra, false, 'Waiting for the print daemon', 'offline', 'Print station offline.'],
    [zebra, true, 'Cannot reach this Zebra. Check the address, allowed network and power.', 'offline', 'Zebra offline.'],
    [zebra, true, 'The printer is out of ribbon', 'attention', 'No ribbon.'],
  ] as const)('explains %s with status %s / %s', (target, online, problem, state, reason) => {
    const printer = { ...target, online, problem };
    render(<Pick data={{ ...overview, lastPrinterId: target.id, printers: [printer], computers: [{ name: 'Studio', problem }] }} />, root);
    expect(root.querySelector(`.printer-${state}`)).not.toBeNull();
    expect(root.querySelector('small')?.textContent).toBe(`${reason} Labels will wait.`);
    if (problem === 'The printer is paused') expect(root.querySelector('a')?.getAttribute('href')).toBe('/printer');
  });

  it('shows only low battery on a ready Zebra, without changing its readiness', () => {
    for (const battery of [null, 58, 21, 20, 0]) {
      render(<Pick data={{ ...overview, printers: [{ ...zebra, battery }] }} />, root);
      expect(root.querySelector('.printer-ready')).not.toBeNull();
      expect(root.querySelector('small')?.textContent?.trim()).toBe(battery !== null && battery <= 20 ? `${battery}% battery.` : undefined);
      expect(root.textContent).not.toMatch(/dpi|2 × 1|will wait/);
    }
  });

  it('takes the server default once and never falls back to a different printer', async () => {
    render(<Pick />, root);
    expect(select()).toBeNull();
    render(<Pick data={overview} />, root);
    expect(select().value).toBe('2');
    render(<Pick data={{ ...overview, lastPrinterId: browser.id }} />, root);
    expect(select().value).toBe('2');
    await type(mobile.address!);
    await expect.poll(() => select().value).toBe('3');
    expect(root.textContent).toContain('15% battery');
    render(<Pick data={{ ...overview, printers: [browser] }} />, root);
    expect(select().value).toBe('');
    expect(root.textContent).toContain('Printer not found');
    await type('PRN-1');
    await expect.poll(() => select().value).toBe('1');
  });

  it.each([true, false])('offers to add an unknown IP only to an administrator (admin: %s)', async (isAdmin) => {
    render(<Pick data={{ ...overview, isAdmin }} />, root);
    await type('192.0.2.54');
    await expect.poll(() => document.body.textContent).toContain(isAdmin ? 'Add 192.0.2.54' : 'Ask an owner of this space');
    expect(document.body.textContent.includes('Add 192.0.2.54')).toBe(isAdmin);
    expect(select().value).toBe('2');
  });

  it('does not accept a Zebra for a tape-only label, even by IP', async () => {
    render(<Pick data={{ ...overview, lastPrinterId: browser.id }} tapeOnly />, root);
    expect(select().options[1]!.disabled).toBe(true);
    await type(zebra.address!);
    await expect.poll(() => document.body.textContent).toContain('needs a tape printer');
    expect(select().value).toBe('1');
  });

  it('takes a wedge scan only in the printer dialog, not in the inventory scanner behind it', async () => {
    const receive = vi.fn();
    render(<><ScanPanel label="Serial number" onCode={receive} /><Pick data={overview} /></>, root);
    button('Scan or enter IP').click();
    await expect.poll(() => document.querySelector('dialog[open]')).not.toBeNull();
    const dialog = document.querySelector('dialog[open]')!;
    for (const key of [...']Q3PRN-3', 'Enter']) {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }
    await expect.poll(() => select().value).toBe('3');
    expect(receive).not.toHaveBeenCalled();
    expect(document.querySelector('dialog[open]')).toBeNull();
  });

  it.each(['prn-3', '192.0.2.41'])('keeps both symbols for %s out of the serial field after choosing a printer', async (code) => {
    const receive = vi.fn();
    render(<><ScanPanel label="Serial number" onCode={receive} /><Pick data={overview} /></>, root);
    button('Scan or enter IP').click();
    await expect.poll(() => document.querySelector('dialog[open]')).not.toBeNull();
    const scan = (target: Element, text: string) => {
      for (const key of [...text, 'Enter']) target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    };
    scan(document.querySelector('dialog[open]')!, `]Q3${code}`);
    await expect.poll(() => select().value).toBe('3');
    scan(document.body, `]C0${code.toUpperCase()}`);
    scan(document.body, 'TEST-123');
    await expect.poll(() => receive.mock.calls).toEqual([['TEST-123']]);
  });

  it('will not send while the printer list is unavailable, then uses the chosen target for every label', async () => {
    let finish!: (data: PrintOverview) => void;
    vi.spyOn(api, 'printing').mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    function Batch() {
      const sender = useLabelSender([thing, { ...thing, id: 'x'.repeat(26), code: 'itm-xxxxxx' }], publicUrl);
      return <><PrinterPicker {...sender.picker} /><button type="button" onClick={sender.send}>Send</button></>;
    }
    render(<Batch />, root);
    button('Send').click();
    await expect.poll(() => api.printing).toHaveBeenCalled();
    expect(api.sendLabel).not.toHaveBeenCalled();
    finish(overview);
    await expect.poll(select).not.toBeNull();
    select().value = '3';
    select().dispatchEvent(new Event('change', { bubbles: true }));
    await expect.poll(() => root.textContent).toContain('15% battery');
    button('Send').click();
    await expect.poll(() => vi.mocked(api.sendLabel).mock.calls).toHaveLength(2);
    for (const [input] of vi.mocked(api.sendLabel).mock.calls) expect(input).toMatchObject({ printerId: 3, length: 25, picture: 'zebra' });
  });

  it('requires a printer before saving with labels and sends all new shelf levels to the selected one', async () => {
    vi.spyOn(api, 'printing').mockResolvedValue({ ...overview, lastPrinterId: 99 });
    const shelf = { ...thing, type: 'bin' as const, name: 'Storage rack', tier: 0 };
    const levels = [2, 1].map((tier) => ({ ...shelf, id: `tier-${tier}`, tier, name: `Level ${tier}`, path: [shelf] }));
    function ShelfForm() {
      const labels = useLabelOption(shelf, { names: [shelf.name], tiers: 2, portable: false }, false, true);
      return (
        <form>
          {labels.panel}
          <button type="button" disabled={labels.unavailable} onClick={() => labels.print?.([shelf, ...levels])}>Save</button>
        </form>
      );
    }
    render(<ShelfForm />, root);
    root.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await expect.poll(select).not.toBeNull();
    expect(button('Save').disabled).toBe(true);
    await type(zebra.address!);
    await expect.poll(() => button('Save').disabled).toBe(false);
    button('Save').click();
    await expect.poll(() => vi.mocked(api.sendLabel).mock.calls).toHaveLength(2);
    expect(vi.mocked(api.sendLabel).mock.calls.map(([input]) => [input.thing, input.printerId, input.length])).toEqual([
      ['tier-2', zebra.id, 25], ['tier-1', zebra.id, 25],
    ]);
  });
});

describe('label delivery and retries', () => {
  it.each([[75, 100], [42, 30]])('resumes a %i mm draft at %i mm with its existing requests', async (old, length) => {
    const next = { ...thing, id: 't8bnc3'.padEnd(26, 'z'), code: 'itm-t8bnc3' };
    localStorage.setItem('label-printer', JSON.stringify({ length: old }));
    sessionStorage.setItem(`draft:${location.pathname}${location.search}:print requests`, JSON.stringify({ value: {
      [`1/${thing.id}/qr/${old}`]: { request: 'first', job: 7 },
      [`1/${next.id}/qr/${old}`]: { request: 'second' },
    } }));
    vi.spyOn(api, 'printing').mockResolvedValue({ ...overview, lastPrinterId: browser.id });
    function Resume() {
      const sender = useLabelSender([thing, next], publicUrl);
      return <button type="button" onClick={sender.send}>{sender.picker.printer && `Send ${sender.unsent}`}</button>;
    }
    render(<Resume />, root);
    await expect.poll(() => root.textContent).toContain('Send ');
    expect(root.textContent).toBe('Send 1');
    button('Send 1').click();
    await expect.poll(() => api.sendLabel).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ thing: next.id, length, request: 'second' }));
  });

  it('keeps the reload warning through partial success, failure and retry after leaving Add', async () => {
    const batch = batchOf([thing, { ...thing, id: 'b'.repeat(26) }].map((thing) => ({ thing, design: undefined })), browser, 100);
    let fail!: (error: Error) => void;
    const second = new Promise<{ id: number }>((_, reject) => { fail = reject; });
    vi.mocked(api.sendLabel).mockResolvedValueOnce({ id: 1 }).mockReturnValueOnce(second);
    const first = sendNewLabel(batch);
    await expect.poll(() => api.sendLabel).toHaveBeenCalledTimes(2);
    expect(unsentLabels()).toEqual({ sending: true, failed: false });
    fail(new Error('Lost answer'));
    await first;
    expect(unsentLabels()).toEqual({ sending: false, failed: true });
    await Promise.all([sendNewLabel(batch), sendNewLabel(batch)]);
    expect(api.sendLabel).toHaveBeenCalledTimes(3);
    expect(unsentLabels()).toEqual({ sending: false, failed: false });
    forgetNewLabel(batch);
  });

  it('draws a sticker with the source IP and sends it to a different printer as a Small label', async () => {
    await sendSticker(zebra, browser, publicUrl, 'sticker');
    expect(api.labelPicture).toHaveBeenCalledWith(expect.objectContaining({ name: 'Desk', printerCode: zebra.address }), { length: 30, pole: false });
    expect(api.sendLabel).toHaveBeenCalledWith(expect.objectContaining({ thing: 'prn-2', printerId: 1, length: 30, picture: 'tape' }));
    await sendLabel(thing, { printer: zebra, length: 100, publicUrl, request: 'asset' });
    expect(drawZebra).toHaveBeenCalledWith(expect.anything(), thing, publicUrl, 300, expect.any(Uint8ClampedArray));
    expect(api.sendLabel).toHaveBeenCalledWith(expect.objectContaining({ thing: thing.id, printerId: 2, length: 25, picture: 'zebra' }));
  });

  it('changes printer using the original attempt and a fresh image when the DPI changes', async () => {
    const onChange = vi.fn();
    render(<Jobs overview={{ ...overview, jobs: [job] }} onChange={onChange} />, root);
    expect(root.querySelector('.job-target')?.textContent).toContain('Desk');
    button('Change printer').click();
    await expect.poll(select).not.toBeNull();
    expect(button('Send to this printer').disabled).toBe(true);
    select().value = '3';
    select().dispatchEvent(new Event('change', { bubbles: true }));
    await expect.poll(() => button('Send to this printer').disabled).toBe(false);
    button('Send to this printer').click();
    await expect.poll(() => onChange).toHaveBeenCalledWith(overview);
    expect(api.detail).toHaveBeenCalledWith(thing.id);
    expect(drawZebra).toHaveBeenCalledWith(expect.anything(), thing, publicUrl, 203, expect.any(Uint8ClampedArray));
    expect(api.answerJobs).toHaveBeenCalledWith({
      answer: 'print', jobs: [{ id: 40, attempt: 3, state: 'failed' }], printerId: 3, length: 25, picture: 'zebra',
    });
  });

  it('keeps the original bits between matching printers and refuses tape-only labels on Zebra', async () => {
    await reroute(job, { ...mobile, dpi: 300 }, overview);
    expect(api.answerJobs).toHaveBeenCalledWith({ answer: 'print', jobs: [{ id: 40, attempt: 3, state: 'failed' }], printerId: 3 });
    await expect(reroute({ ...job, pole: true }, mobile, overview)).rejects.toThrow('tape printer');
    await expect(reroute({ ...job, consumable: thing }, mobile, overview)).rejects.toThrow('tape printer');
    expect(api.answerJobs).toHaveBeenCalledTimes(1);
    expect(api.detail).not.toHaveBeenCalled();
  });

  it.each([{ pole: true }, { consumable: thing }])('keeps the picture and length when sending %o to another tape printer', async (design) => {
    const tape = { ...browser, id: 4, connection: 'usb' as const };
    await reroute({ ...job, ...design, length: 100, printerId: 1 }, tape, { ...overview, printers: [browser, tape] });
    expect(api.answerJobs).toHaveBeenCalledWith({ answer: 'print', jobs: [{ id: 40, attempt: 3, state: 'failed' }], printerId: 4 });
    expect(api.detail).not.toHaveBeenCalled();
  });

  it('redraws a printer sticker without trying to fetch a thing for its synthetic code', async () => {
    const sticker = { ...job, stickerId: mobile.id, thing: { name: mobile.name, code: 'prn-3', id: 'prn-3' } };
    await reroute(sticker, browser, overview);
    expect(api.detail).not.toHaveBeenCalled();
    expect(api.labelPicture).toHaveBeenCalledWith(expect.objectContaining({ printerCode: mobile.address }), expect.objectContaining({ length: 30 }));
    expect(api.answerJobs).toHaveBeenCalledWith(expect.objectContaining({ printerId: 1, length: 30, picture: 'tape' }));
  });
});
