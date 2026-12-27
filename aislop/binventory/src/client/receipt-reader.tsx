import { useState } from 'preact/hooks';
import { withTrueType } from '../shared/file-types.js';
import type { Product } from '../shared/types.js';
import { api } from './api.js';
import { useAction, useLoad } from './hooks.js';
import { findIn, type Found, type OrderForm } from './order-draft.js';
import { redrawPhoto } from './photos.js';
import { Notice, Problem, Questions, type Decision } from './ui.js';

const LONGEST_SIDE = 2576;

export interface ReceiptFile {
  name: string;
  file: Blob;
}

export async function prepareReceipt(chosen: File): Promise<ReceiptFile> {
  const file = await withTrueType(chosen);
  if (file.type === 'application/pdf') return { name: file.name, file };
  const redrawn = await redrawPhoto(file, LONGEST_SIDE);
  if (!redrawn) throw new Error(`This browser cannot open ${file.name}.`);
  return { name: `${file.name.replace(/\.\w+$/, '')}.jpg`, file: redrawn.photo };
}

interface ReaderProps {
  products: readonly Product[];
  onChange: (change: (form: OrderForm) => OrderForm) => void;
  onFile: (file: ReceiptFile) => void;
  onReading: (reading: boolean) => void;
  saving: boolean;
}

/** Has Claude read a receipt, and asks about everything that it found. Only a "Yes" reaches the form. */
export function ReceiptReader({ products, onChange, onFile, onReading, saving }: ReaderProps) {
  const { data: service } = useLoad(api.photoService, []);
  const { busy, error, run } = useAction();
  const [name, setName] = useState<string>();
  const [found, setFound] = useState<Found[]>();
  const [decisions, setDecisions] = useState<Record<string, Decision>>({});

  const read = (chosen: File) => {
    onReading(true);
    return run(async () => {
      const receipt = await prepareReceipt(chosen);
      setName(receipt.name);
      onFile(receipt);
      for (const each of found ?? []) if (decisions[each.key] === 'yes') onChange(each.take);
      setDecisions({});
      setFound(undefined);
      if (!service?.host) return;
      const reading = await api.readReceipt(receipt.file, receipt.name);
      setFound(findIn(reading, products));
    }).finally(() => onReading(false));
  };
  const decide = (chosen: readonly Found[], decision: Decision | null) => {
    const next = { ...decisions };
    for (const each of chosen) {
      if (decision === 'yes') onChange(each.put);
      else if (next[each.key] === 'yes') onChange(each.take);
      if (decision) next[each.key] = decision;
      else delete next[each.key];
    }
    setDecisions(next);
  };
  const open = (found ?? []).filter(({ key }) => !decisions[key]);

  return (
    <div class="label-photos">
      <label class={`button ${busy ? 'button-busy' : ''}`}>
        {busy ? 'Reading the receipt…' : name ? 'Choose another file' : 'Choose a PDF or take a photo'}
        <input
          type="file"
          accept="image/*,application/pdf"
          disabled={busy || saving || !service}
          onChange={(event) => {
            const [file] = event.currentTarget.files ?? [];
            event.currentTarget.value = '';
            if (file) void read(file);
          }}
        />
      </label>
      <p>
        <small>
          {service?.host
            ? `Claude at ${service.host} reads the whole receipt, with the addresses on it. You confirm every value.`
            : 'Reading receipts is not available here. The file is kept with the order, and you fill in the rest.'}
          {name && ` ${name} is kept with the order.`}
        </small>
      </p>
      <Problem text={error} />
      {found?.length === 0 && !busy && <Notice tone="warn">Nothing was found on that receipt.</Notice>}
      {found && found.length > 0 && !busy && (
        <>
          <Questions questions={found} decisions={decisions} onDecide={(each, decision) => decide([each], decision)} />
          {open.length > 1 && (
            <button type="button" class="wide" onClick={() => decide(open, 'yes')}>
              Yes to all {open.length}
            </button>
          )}
          {open.length > 0 && (
            <p>
              <small>What you do not answer is left out when you save.</small>
            </p>
          )}
        </>
      )}
    </div>
  );
}
