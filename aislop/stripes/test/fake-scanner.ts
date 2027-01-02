/** A scanner that writes down what it is asked and does nothing else. */
import { Emitter } from '../src/protocol/emitter.js';
import { Refused, type Attribute, type Mode, type Notice, type Picture, type Scanner, type ScannerEvents } from '../src/protocol/types.js';

interface Options {
  /** Modes that it does not have. */
  refuse?: Mode[];
  /** It tells of every change of mode. */
  notices?: boolean;
}

export function fake(values: Record<number, number> = {}, { refuse = [], notices = false }: Options = {}) {
  const events = new Emitter<ScannerEvents>();
  const calls: string[] = [];
  const attributes = new Map<number, Attribute>(Object.entries(values).map(([id, value]) => [Number(id), { id: Number(id), type: 'W', value }]));
  const log = async (call: string) => void calls.push(call);
  const notice = (name: Notice) => events.emit('notice', { notice: name, code: 0 });
  const scanner: Scanner = {
    beepWays: [], beepWay: 'action', beep: async () => {}, name: 'fake', protocol: 'snapi', simulated: true, can: { manage: true, control: true, pictures: true },
    on: (event, listener) => events.on(event, listener),
    listAttributes: async () => [...attributes.keys()],
    getAttributes: async ids => new Map(ids.flatMap(id => attributes.has(id) ? [[id, attributes.get(id)!]] : [])),
    setAttribute: async (attribute, store) => {
      attributes.set(attribute.id, attribute);
      await log(`set ${attribute.id}=${String(attribute.value)}${store ? ' stored' : ''}`);
    },
    action: async () => {},
    aim: on => log(`aim ${Number(on)}`),
    trigger: on => log(`trigger ${Number(on)}`),
    enable: async () => {},
    mode: async mode => {
      if (refuse.includes(mode)) throw new Refused(3, 3);
      await log(`mode ${mode}`);
      if (notices) notice(`${mode}-mode`);
    },
    attachPictures: () => {},
    close: async () => {},
  };
  const value = (id: number) => attributes.get(id)?.value;
  const picture = (mode: Picture['mode']) => events.emit('picture', { at: 1, mode, format: 'jpeg', header: new Uint8Array(), data: new Uint8Array(4) });
  return { scanner, events, calls, value, picture, notice };
}
