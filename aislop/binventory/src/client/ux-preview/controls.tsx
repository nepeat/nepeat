import { useEffect, useState } from 'preact/hooks';
import { AmountField } from '../amount-field.js';
import { Attributes, DefinitionFields, type Definition } from '../attributes.js';
import { Reloads, UpdateButton } from '../app-controls.js';
import { ConfirmButton } from '../confirm-button.js';
import { CurrencySelect } from '../currency.js';
import { Icon } from '../icons.js';
import { PhotoButton } from '../photo-button.js';
import type { Borrower } from '../../shared/loans.js';
import { BorrowerField } from '../loans.js';
import { Lookup } from '../lookup.js';
import { LotEditor, LotFields } from '../lot-fields.js';
import { PackagePhoto } from '../lot-stock.js';
import { NameField } from '../name-field.js';
import { NoteFields } from '../notes.js';
import { emptyLine, type OrderForm } from '../order-draft.js';
import { ActivityFilter } from '../pages/history.js';
import type { Draft } from '../thing-draft.js';
import { WrongTotal } from '../pages/order-form.js';
import { PairingField } from '../pairing-fields.js';
import { NewProductFields, ProductFields } from '../product-fields.js';
import { ReceiptReader } from '../receipt-reader.js';
import { ReturnDateField } from '../return-checks.js';
import { TagPicker } from '../tags.js';
import { Share } from '../share.js';
import { SimilarTypes } from '../similar-types.js';
import { TypeForm } from '../type-form.js';
import { Choice, CodeEntry, DateInput, Field, Questions, Stepper, type Decision } from '../ui.js';
import { AddPrinter } from '../printing/printers.js';
import { PrinterPicker, usePrinter } from '../printing/picker.js';
import { SizeChoice } from '../printing/label.js';
import type { LabelLength } from '../../shared/printing.js';
import { Block, Kept, later, nothing } from './block.js';
import { dayIn, LATER, overview, PAST, product, products, server, SOON } from './data.js';

const LOOKS = [['Plain', ''], ['Main', 'primary'], ['Warning', 'danger'], ['Link', 'link']] as const;

export const Buttons = () => (
  <>
    {LOOKS.map(([name, look]) => (
      <Block key={name} name={name}>
        <div class="buttons">
          <button type="button" class={look}>Move</button>
          <button type="button" class={look}><Icon name="add" />With an icon</button>
          <button type="button" class={look} disabled>Not now</button>
          <a class={`button ${look}`} href="/">A link</a>
        </div>
      </Block>
    ))}
    <Block name="Inline confirmation"><ConfirmButton question="Throw out 2?" onClick={nothing}>Throw out 2</ConfirmButton></Block>
    <Block name="Share"><div class="share-head"><h2>Places</h2><Share title="Places" path="/places" /></div></Block>
    <Block name="Critical note"><NoteFields note={{ text: 'Inspect before use', critical: true, ai: false }} change={nothing} clear={nothing} /></Block>
    <Block name="Tags"><Kept initial={['Workshop', 'Travel kit']}>{(tags, change) => <TagPicker tags={tags} change={change} />}</Kept></Block>
    <Block name="Pressed">
      <div class="buttons">
        <button type="button" aria-pressed="true">Yes</button>
        <button type="button" aria-pressed="false">No</button>
        <button type="button" aria-pressed="true" disabled>Yes, saving</button>
      </div>
    </Block>
    <Block name="Whole width"><button type="button" class="wide">Change action</button><button type="button" class="wide primary">Save</button></Block>
    <Block name="Pair at the end of a form"><div class="buttons sticky"><button type="button">Cancel</button><button type="button" class="primary">Save</button></div></Block>
    <Block name="Only an icon"><div class="buttons"><button type="button" aria-label="Close"><Icon name="close" /></button><button type="button" aria-label="Scan"><Icon name="scan" /></button></div></Block>
    <Block name="File"><div class="buttons"><PhotoButton icon onFiles={nothing}>Add a photo</PhotoButton></div></Block>
    <Block name="Reload and update"><Reloads><div class="buttons"><UpdateButton available={false} /><UpdateButton available /></div></Reloads></Block>
    <Block name="Look up"><div class="buttons"><Lookup draft={EMPTY_TYPE} onApply={nothing} /></div></Block>
  </>
);

const EMPTY_TYPE = { typeName: '', vendor: '', model: '', partNumbers: '' };
const TYPE = { typeName: 'Network card', vendor: 'Example', model: 'NC-2', partNumbers: '0ABCDE' };
const ITEM: Draft = {
  ...EMPTY_TYPE, offer: 'asset', oneOffKind: '', name: '', isNameTyped: false, readName: '', description: '', elevation: '', holdsThings: false, product, serialNumber: '',
  serialUnknown: false, identifiers: '', assetTag: '', barcode: '', purchaseDate: '', price: '', currency: 'USD', seller: '', quantity: '', level: 'plenty',
  trackLots: false, lots: null, look: 'steel', doors: null, tiers: 4, binColor: null, binLook: null, hideWhenEmpty: false, split: null, layout: null, caseGrid: null, caseNames: null, shelves: 1,
};
const ORDER: OrderForm = {
  seller: '', orderNumber: '', purchaseDate: '', paymentDate: '', billingAddress: '', shippingAddress: '', currency: 'USD', tax: '', shipping: '', total: '', fees: [], lines: [emptyLine()],
};
const FOUND = [
  { key: 'serial', label: 'Serial number', value: 'DR-5550192', note: 'From a barcode.' },
  { key: 'model', label: 'Model', value: 'CD-18', note: 'Read by Claude. Check every character.', check: true, kind: 'model', kinds: [['model', 'Model'], ['partNumber', 'Part number']] as const },
  { key: 'tag', label: 'Asset tag', value: 'HOME-0002', warning: 'Another thing has this tag.' },
];
const MATTER = '34970112332';
const printers = { ...overview, printers: overview.printers.slice(0, 4) };

function Printer({ first, tapeOnly = false }: { first: number; tapeOnly?: boolean }) {
  return <PrinterPicker {...usePrinter(overview, { initialId: first, tapeOnly })} />;
}

const SCRIPT = 'function read(codes) {\n  const serial = codes.find(({ text }) => text.startsWith("S"));\n  return serial ? [{ field: "serialNumber", value: serial.text.slice(1) }] : [];\n}\n';
/** Loaded for itself, as on the page for scripts. */
function Script() {
  const [part, setPart] = useState<{ Editor: typeof import('../script-editor.js').ScriptEditor }>();
  useEffect(() => void import('../script-editor.js').then(({ ScriptEditor }) => setPart({ Editor: ScriptEditor })), []);
  return part ? <part.Editor label="Script" initial={SCRIPT} failure={{ problem: 'serial is not defined', line: 2 }} onChange={nothing} onCheck={nothing} /> : <p role="status">Loading…</p>;
}

export const Fields = () => (
  <>
    <Block name="Text"><Field label="Name"><input type="text" value="Cable tote" /></Field><Field label="Description"><textarea rows={2} value="HDMI, USB and ethernet" /></Field></Block>
    <Block name="Empty, with a hint"><Field label="Elevation" hint="Such as U20."><input type="text" placeholder="U20" /></Field></Block>
    <Block name="Wrong value"><Field label="Quantity"><input type="number" value={-2} /></Field><small class="text-bad">Enter a whole number from 0 to 9 for this lot.</small></Block>
    <Block name="List"><Field label="Type"><select><option>Network card</option><option>Cordless drill</option></select></Field></Block>
    <Block name="Date"><Kept initial={dayIn(-400)}>{(date, change) => <Field label="Bought on"><DateInput value={date} onChange={change} /></Field>}</Kept></Block>
    <Block name="Return date"><Kept initial={dayIn(20)}>{(date, change) => <ReturnDateField date={date} onChange={change} />}</Kept></Block>
    <Block name="Name with a die"><Kept initial="">{(name, change) => <NameField value={name} unnamed="Bin" onChange={change} />}</Kept></Block>
    <Block name="Search"><input class="search" type="search" placeholder="Search or scan" aria-label="Search" /></Block>
    <Block name="Code"><CodeEntry label="Code or name" onCode={nothing} /></Block>
    <Block name="Stock estimate"><Kept initial="50-100">{(value, change) => <AmountField value={value} change={change} />}</Kept></Block>
    <Block name="Amount"><Kept initial={3}>{(amount, change) => <Stepper label="Amount" value={amount} most={9} onChange={change} />}</Kept></Block>
    <Block name="Currency"><Kept initial="EUR">{(currency, change) => <CurrencySelect value={currency} onChange={change} />}</Kept></Block>
    <Block name="Choice">
      <Kept initial="one">{(value, change) => <Choice label="Link the manual to" value={value} onChange={change} options={[['one', 'Just this one'], ['all', 'Every Example CD-18']]} />}</Kept>
    </Block>
    <Block name="Label size"><Kept initial={100 as LabelLength}>{(length, change) => <SizeChoice length={length} onLength={change} />}</Kept></Block>
    <Block name="Label size, pole or shared"><SizeChoice length={100} onLength={nothing} bigOnly /></Block>
    <Block name="Checkboxes">
      <div class="ticks">
        <label><input type="checkbox" checked />Print its label</label>
        <label><input type="checkbox" />Things can go inside</label>
        <label><input type="checkbox" indeterminate />All levels</label>
        <label><input type="checkbox" checked disabled />Something is inside</label>
      </div>
    </Block>
    <Block name="Lend to"><Kept initial={{ borrower: '' } as Borrower}>{(who, change) => <BorrowerField value={who} onChange={change} />}</Kept></Block>
    <Block name="Lend to a member"><Kept initial={{ borrower: 'Robin', member: 2 } as Borrower}>{(who, change) => <BorrowerField value={who} onChange={change} />}</Kept></Block>
    <Block name="Lot"><Kept initial={SOON}>{(lot, change) => <LotFields lot={lot} onChange={change} />}</Kept></Block>
    <Block name="Several lots"><Kept initial={[PAST, LATER]}>{(lots, change) => <LotEditor lots={lots} food onChange={change} />}</Kept></Block>
    <Block name="Package photo"><Kept initial={SOON}>{(lot, change) => <PackagePhoto lot={lot} food onChange={change} />}</Kept></Block>
    <Block name="Pairing code"><Kept initial={MATTER}>{(code, change) => <PairingField name="Matter code" value={code} onChange={change} onScan={nothing} onRemove={nothing} />}</Kept></Block>
    <Block name="Pairing code, wrong"><Kept initial="34970112333">{(code, change) => <PairingField name="Matter code" value={code} onChange={change} onScan={nothing} onRemove={nothing} />}</Kept></Block>
    <Block name="New attribute"><Kept initial={{ name: 'Color', type: 'text' } as Definition}>{(draft, change) => <DefinitionFields draft={draft} onChange={change} />}</Kept></Block>
    <Block name="Attributes"><Attributes thing={server} version="1" refresh={later} values={[
      { id: 2, name: 'Color', type: 'text', value: 'Black' }, { id: 4, name: 'Rack ears', type: 'boolean', value: 'true' }, { id: 5, name: 'Serviced', type: 'date', value: dayIn(-30) },
    ]} /></Block>
    <Block name="Type, known"><Kept initial={ITEM}>{(draft, change) => <ProductFields draft={draft} onChange={(next) => change({ ...draft, ...next })} />}</Kept></Block>
    <Block name="Type, new"><Kept initial={TYPE}>{(draft, change) => <NewProductFields draft={draft} products={products} onUse={nothing} onChange={(next) => change({ ...draft, ...next })} />}</Kept></Block>
    <Block name="Similar types"><SimilarTypes action="Use" onUse={nothing} matches={products.map((each) => ({ product: each, by: 'name', number: null, score: 1 }))} /></Block>
    <Block name="Form of a type"><TypeForm initial={TYPE} submit="Save" onSave={later} onUse={nothing} /></Block>
    <Block name="Is this right?">
      <Kept initial={{ serial: 'yes' } as Record<string, Decision>}>
        {(decisions, change) => <Questions questions={FOUND} decisions={decisions} onKind={nothing} onDecide={({ key }, decision) => change({ ...decisions, [key]: decision! })} />}
      </Kept>
    </Block>
    <Block name="Receipt"><ReceiptReader form={ORDER} products={products} onChange={nothing} onFile={nothing} onReading={nothing} saving={false} /></Block>
    <Block name="Wrong total"><WrongTotal sum={14_100} total={14_900} show={(minor) => `$${(minor / 100).toFixed(2)}`} /></Block>
    <Block name="Filter of the history"><ActivityFilter activity="all" /></Block>
    <Block name="Printer"><Printer first={1} /></Block>
    <Block name="Printer, not ready"><Printer first={5} /></Block>
    <Block name="Printer, gone"><Printer first={99} /></Block>
    <Block name="New printer"><AddPrinter overview={printers} address="192.0.2.77" onAdded={nothing} /></Block>
    <Block name="Barcode script" wide><Script /></Block>
  </>
);
