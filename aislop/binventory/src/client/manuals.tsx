import { useRef, useState } from 'preact/hooks';
import { PAGE_SIZE } from '../shared/pages.js';
import { describeProduct, findProducts } from '../shared/products.js';
import { isGone, type ManualLinks, type Product, type Thing, type ThingDetail } from '../shared/types.js';
import { api } from './api.js';
import { Dialog, useContent } from './dialog.js';
import { useSearch } from './finder.js';
import { numbersForSearch } from './format.js';
import { useAction } from './hooks.js';
import { queries, useServer } from './server.js';
import { usePortion } from './pages.js';
import { ScanPanel } from './scanner.js';
import { Badges, Choice, Name, Notice, PickerEntry, Problem, Section, ThingRow, Whereabouts } from './ui.js';
import { mayWrite, useMayWrite } from './rights.js';

const list = 'manual-list divide-y divide-line rounded-md bg-surface';
const line = 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-3 py-2 wrap-anywhere [&_.notice]:col-span-full';
const typeLink = 'flex min-h-touch items-center py-1';

type Owner = { thing: Thing } | { product: Product };
type Start = Owner | { manual: Thing };
type Refresh = { refresh?: () => Promise<void> };

const target = (owner: Owner) => 'thing' in owner ? { thing: owner.thing.id } : { product: owner.product.id };

function LinkPicker({ start, close, finish, refresh }: Refresh & { start: Start; close: () => void; finish: () => void }) {
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState({ text: '', scanned: false });
  const { text, scanned } = query;
  const [scope, setScope] = useState('one');
  const { busy, error, run } = useAction();
  useContent({ isSending: busy, isUnsaved: false });
  const fromManual = 'manual' in start;
  const product = 'thing' in start && start.thing.product;
  const self = fromManual ? start.manual.id : 'thing' in start ? start.thing.id : undefined;
  const { results, more, error: searchError } = useSearch(text, { scanned, oneOffs: !fromManual, except: self });
  const { data, error: typesError } = useServer({ ...queries.types, enabled: fromManual });
  const things = results?.filter((item) => item.id !== self && (fromManual || item.oneOffKind));
  const types = new Map<number, Product>();
  if (fromManual && things && text.trim()) {
    for (const { product } of findProducts({ name: text }, data ?? [])) types.set(product.id, product);
    for (const item of things ?? []) if (item.product) types.set(item.product.id, item.product);
  }
  const products = usePortion(text, [...types.values()]);
  const link = (manual: Thing, owner: Owner) => run(async () => {
    await api.setManual(manual.id, target(owner), true, crypto.randomUUID());
    await refresh?.();
    finish();
  });
  const choose = (thing: Thing) => fromManual
    ? link(start.manual, { thing })
    : link(thing, product && scope === 'all' ? { product } : start);
  const change = (text: string) => setQuery({ text, scanned: false });
  const numbers = numbersForSearch(text);
  return (
    <>
      {product && (
        <Choice label="Link the manual to" value={scope} onChange={setScope}
          options={[['one', 'Just this one'], ['all', `Every ${describeProduct(product)}`]]} />
      )}
      <PickerEntry.Provider value={{ field, text, onText: change, onEnter: change, onClear: () => { change(''); field.current?.focus(); } }}>
        <ScanPanel inDialog paused={busy} closeCameraAfter={scanned && query} label={fromManual ? 'Thing or type' : 'Name or code of a one-off'}
          onCode={(text) => setQuery({ text, scanned: true })} />
      </PickerEntry.Provider>
      <Problem text={error ?? searchError ?? typesError} />
      {things && text.trim() && !types.size && !things.length && (
        <p role="status">{fromManual ? 'No matching things or types.' : 'No matching one-offs.'}</p>
      )}
      <ul class="rows min-w-0 wrap-anywhere empty:hidden">
        {products.rows.map((type) => (
          <li key={type.id}>
            <button type="button" class="row" disabled={busy} onClick={() => fromManual && link(start.manual, { product: type })}>
              <span class="row-main"><b>Every {describeProduct(type)}</b> <small>Type</small></span>
            </button>
          </li>
        ))}
        {types.size > PAGE_SIZE && <li>{products.more}</li>}
        {things?.map((thing, index) => (
          <ThingRow key={thing.id} thing={thing} previous={things[index - 1]} searchResult numbers={numbers(thing)} onChoose={choose} />
        ))}
      </ul>
      {more}
      <div class="buttons sticky">
        <button type="button" onClick={close} disabled={busy}>Cancel</button>
      </div>
    </>
  );
}

function LinkButton({ start, ...rest }: Refresh & { start: Start }) {
  const [open, setOpen] = useState(false);
  const writes = useMayWrite();
  if (!writes) return null;
  const title = 'manual' in start ? 'Link to a thing or type' : 'Link a manual';
  return (
    <>
      <button type="button" class="link" onClick={() => setOpen(true)}>{title}</button>
      {open && (
        <Dialog title={title} class="[&_.choice]:mt-2 [&_.choice]:mb-4 [&_.choice]:min-w-0" onClose={() => setOpen(false)}>
          {(close, finish) => <LinkPicker start={start} close={close} finish={finish} {...rest} />}
        </Dialog>
      )}
    </>
  );
}

function Unlink({ manual, owner, refresh }: Refresh & { manual: Thing; owner: Owner }) {
  const { busy, error, run } = useAction();
  const writes = useMayWrite();
  if (!writes) return null;
  const name = 'thing' in owner ? owner.thing.name : `every ${describeProduct(owner.product)}`;
  return (
    <>
      <button type="button" class="link" disabled={busy} aria-label={`Unlink ${manual.name} from ${name}`}
        onClick={() => run(async () => {
          await api.setManual(manual.id, target(owner), false, crypto.randomUUID());
          await refresh?.();
        })}>
        Unlink
      </button>
      <Problem text={error} />
    </>
  );
}

function Paper({ item }: { item: Thing }) {
  return (
    <a class="manual-paper block py-1 no-underline wrap-anywhere [.notice>&]:pb-2 [&_.path]:m-0" href={`/${item.code}`}>
      <b><Name of={item} /></b>
      {!isGone(item.state) && <Badges thing={item} mobility={false} />}
      <Whereabouts thing={item} />
    </a>
  );
}

function papers({ manuals = [], typeManuals = [] }: ManualLinks) {
  const rows = new Map(manuals.map((item) => [item.id, { item, direct: true, shared: false }]));
  for (const item of typeManuals) rows.set(item.id, { item, direct: rows.has(item.id), shared: true });
  return [...rows.values()];
}

function Manuals({ owner, links, ...rest }: Refresh & { owner: Owner; links: ManualLinks }) {
  const product = 'thing' in owner && owner.thing.product;
  return (
    <Section title="Manuals" action={<LinkButton start={owner} {...rest} />}>
      <ul class={list}>
        {papers(links).map(({ item, direct, shared }) => (
          <li key={item.id} class={line}>
            <div>
              <Paper item={item} />
              {shared && product && <a class={`${typeLink} text-sm text-quiet`} href={`/types/${product.id}`}>For every {describeProduct(product)}</a>}
            </div>
            {direct && <Unlink manual={item} owner={owner} {...rest} />}
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function ThingManuals({ data, ...rest }: Refresh & { data: ThingDetail }) {
  const { thing, manuals, typeManuals, forThings, forTypes } = data;
  const hasManuals = manuals?.length || typeManuals?.length;
  const belongs = forThings?.length || forTypes?.length;
  return (
    <>
      {rest.refresh && mayWrite() && (!hasManuals || (thing.oneOffKind && !belongs)) && (
        <div class="buttons">
          {thing.oneOffKind && !belongs && <LinkButton start={{ manual: thing }} {...rest} />}
          {!hasManuals && <LinkButton start={{ thing }} {...rest} />}
        </div>
      )}
      {!!belongs && (
        <Section title="Belongs to" action={<LinkButton start={{ manual: thing }} {...rest} />}>
          <ul class={list}>
            {forTypes?.map((product) => (
              <li key={product.id} class={line}>
                <a class={typeLink} href={`/types/${product.id}`}>Every {describeProduct(product)}</a>
                <Unlink manual={thing} owner={{ product }} {...rest} />
              </li>
            ))}
            {forThings?.map((owner) => (
              <li key={owner.id} class={line}>
                <Paper item={owner} />
                <Unlink manual={thing} owner={{ thing: owner }} {...rest} />
              </li>
            ))}
          </ul>
        </Section>
      )}
      {!!hasManuals && <Manuals owner={{ thing }} links={data} {...rest} />}
    </>
  );
}

export function TypeManuals({ product }: { product: Product }) {
  const { data, error } = useServer(queries.manualsOfType(product.id));
  if (error) return <Problem text={error} />;
  return data?.length ? <Manuals owner={{ product }} links={{ manuals: data }} /> : <LinkButton start={{ product }} />;
}

export function ManualReminder({ links }: { links: ManualLinks }) {
  const here = papers(links).filter(({ item }) => !isGone(item.state));
  if (!here.length) return null;
  return (
    <Notice tone="warn">
      <b>Manuals still in the inventory</b>
      {here.map(({ item }) => <Paper item={item} key={item.id} />)}
    </Notice>
  );
}
