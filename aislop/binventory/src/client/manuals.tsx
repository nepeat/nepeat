import { useRef, useState } from 'preact/hooks';
import type { ManualLink, ManualLinks } from '../shared/manuals.js';
import { describeProduct, findProducts } from '../shared/products.js';
import { isGone, type Product, type Thing } from '../shared/types.js';
import { api } from './api.js';
import { Dialog, useContent } from './dialog.js';
import { useSearch } from './finder.js';
import { useAction, useLoad } from './hooks.js';
import { ScanPanel } from './scanner.js';
import { cleanCode } from './scanning/codes.js';
import { Badges, Choice, NameLink, Notice, PickerEntry, Problem, Section, ThingList, Whereabouts } from './ui.js';
import './manuals.css';

type Subject = Thing | Product;
const targetOf = (item: Subject) => 'code' in item ? { thing: item.id } : { product: item.id };
const every = (type: Product) => `Every ${describeProduct(type)}`;

interface PickerProps {
  item: Subject;
  outgoing: boolean;
  save: (link: ManualLink) => Promise<void>;
  finish: () => void;
}

function Picker({ item, outgoing, save, finish }: PickerProps) {
  const { busy, error, run } = useAction();
  useContent({ isUnsaved: false, isSending: busy });
  const field = useRef<HTMLInputElement>(null);
  const [{ text, scanned }, setQuery] = useState({ text: '', scanned: false });
  const [scope, setScope] = useState<'thing' | 'type'>('thing');
  const type = !outgoing && 'code' in item && item.product;
  const query = scanned ? text : cleanCode(text);
  const { results, error: searchError } = useSearch(query, scanned);
  const { data: products = [], error: typeError } = useLoad(async () => outgoing ? api.products() : [], []);
  const things = (results ?? []).filter((thing) => thing.id !== item.id && (outgoing || thing.oneOffKind));
  const types = new Map<number, Product>();
  if (outgoing && query) {
    for (const { product } of findProducts({ name: query }, products, 6)) types.set(product.id, product);
    for (const thing of things) if (thing.product) types.set(thing.product.id, thing.product);
  }
  const choose = (other: Subject) => run(async () => {
    const manual = outgoing ? item : other;
    if (!('code' in manual)) return;
    const target = outgoing ? other : type && scope === 'type' ? type : item;
    await save({ manual: manual.id, target: targetOf(target), linked: true });
    finish();
  });
  return (
    <>
      {type && <Choice label="For" value={scope} options={[['thing', 'Just this one'], ['type', every(type)]]} onChange={setScope} />}
      <PickerEntry.Provider value={{
        field, text,
        onText: (text) => setQuery({ text, scanned: false }),
        onEnter: () => field.current?.blur(),
      }}>
        <ScanPanel label={outgoing ? 'Name, model or code' : 'One-off name or code'}
          onCode={(text) => setQuery({ text, scanned: true })} closeCameraAfter={scanned && text} paused={busy} />
      </PickerEntry.Provider>
      <Problem text={error ?? searchError ?? typeError} reveal />
      {types.size > 0 && (
        <ul class="rows" aria-label="Types">
          {[...types.values()].map((product) => (
            <li key={product.id}>
              <button class="row" type="button" disabled={busy} onClick={() => choose(product)}>{every(product)}</button>
            </li>
          ))}
        </ul>
      )}
      {things.length > 0 && <ThingList things={things} query={query} onChoose={choose} />}
      {query && results && !things.length && !types.size && <p role="status">{outgoing ? 'No matches.' : 'No matching one-offs.'}</p>}
    </>
  );
}

function LinkButton({ item, outgoing = false, save }: Omit<PickerProps, 'finish' | 'outgoing'> & { outgoing?: boolean }) {
  const [open, setOpen] = useState(false);
  const title = outgoing ? 'Link to a type or thing' : 'Link a manual';
  return (
    <>
      <button type="button" class="link" onClick={() => setOpen(true)}>{title}</button>
      {open && (
        <Dialog class="manual-picker" title={title} onClose={() => setOpen(false)}>
          {(close, finish, sending) => (
            <>
              <Picker item={item} outgoing={outgoing} save={save} finish={finish} />
              <button type="button" class="wide" onClick={close} disabled={sending}>Cancel</button>
            </>
          )}
        </Dialog>
      )}
    </>
  );
}

const papers = ({ manuals = [], typeManuals = [] }: ManualLinks) =>
  [...new Map([...manuals, ...typeManuals].map((paper) => [paper.id, paper])).values()];

interface Props {
  item: Subject;
  links: ManualLinks;
  refresh?: () => Promise<void>;
}

export function Manuals({ item, links, refresh }: Props) {
  const { busy, error, run } = useAction();
  const save = async (link: ManualLink) => {
    await api.setManualLink(link);
    await refresh?.();
  };
  const unlink = (manual: Thing, target: Subject) => (
    <button type="button" class="link" disabled={busy} onClick={() => run(() =>
      save({ manual: manual.id, target: targetOf(target), linked: false }))}>Unlink</button>
  );
  const manuals = papers(links);
  const oneOff = 'code' in item && item.oneOffKind && item;
  const { belongsTo } = links;
  const add = <LinkButton item={item} save={save} />;
  const assign = <LinkButton item={item} save={save} outgoing />;
  return (
    <>
      {refresh && ((!belongsTo && oneOff) || !manuals.length) && (
        <div class="manual-actions">
          {oneOff && !belongsTo && assign}
          {!manuals.length && add}
        </div>
      )}
      {oneOff && belongsTo && (
        <Section title="Belongs to" action={assign}>
          <ul class="rows manual-links">
            {belongsTo.products.map((product) => (
              <li key={product.id}>
                <a href={`/types/${product.id}`}>{every(product)}</a>
                {unlink(oneOff, product)}
              </li>
            ))}
            {belongsTo.things.map((thing) => (
              <li key={thing.id}>
                <NameLink of={thing} />
                {unlink(oneOff, thing)}
              </li>
            ))}
          </ul>
        </Section>
      )}
      {manuals.length > 0 && (
        <Section title="Manuals" action={add}>
          <ul class="rows manual-links">
            {manuals.map((paper) => (
              <li key={paper.id}>
                <div>
                  <NameLink of={paper} /> <Badges thing={paper} />
                  {!isGone(paper.state) && <Whereabouts thing={paper} />}
                  {'code' in item && item.product && links.typeManuals?.some(({ id }) => id === paper.id) && (
                    <small>For <a href={`/types/${item.product.id}`}>every {describeProduct(item.product)}</a></small>
                  )}
                </div>
                {links.manuals?.some(({ id }) => id === paper.id) && unlink(paper, item)}
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Problem text={error} reveal />
    </>
  );
}

export function ManualReminder({ links }: { links: ManualLinks }) {
  const here = papers(links).filter((paper) => !isGone(paper.state) && paper.sighting !== 'lost' && !paper.path.some((node) => node.sighting === 'lost'));
  if (!here.length) return null;
  return (
    <Notice tone="warn">
      <strong>{here.length === 1 ? 'Manual still here' : 'Manuals still here'}</strong>
      {here.map((paper) => (
        <div key={paper.id}>
          <NameLink of={paper} /> <Badges thing={paper} />
          <Whereabouts thing={paper} />
        </div>
      ))}
    </Notice>
  );
}
