import { panel as card } from '@aislop/frontend/parts';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { encode } from 'uqr';
import { pairingHint, readPairing, type Pairing } from '../shared/pairing.js';
import { plainNumber, readUbiquiti } from '../shared/units.js';
import { Icon } from './icons.js';
import { useCameraSwitch } from './scanning/camera-switch.js';
import { Camera } from './scanning/camera.js';
import { useDelivery } from './scanning/delivery.js';
import { Notice } from './ui.js';

const box = `${card} mt-4 border border-line wrap-anywhere`;
const line = 'flex items-center justify-between gap-2';
const small = 'flex-none px-3';

interface CodeProps {
  name: Pairing['name'];
  value: string;
}

function usePairing(value: string, name: Pairing['name']) {
  const [checked, setChecked] = useState<{ value: string; code: Pairing | undefined }>();
  useEffect(() => {
    let current = true;
    void readPairing(value, name).then((code) => {
      if (current) setChecked({ value, code });
    });
    return () => { current = false; };
  }, [value, name]);
  return checked?.value === value ? checked : undefined;
}

interface FieldProps extends CodeProps {
  offer?: PairingOffer;
  onChange: (text: string) => void;
  onScan: (text: string, detected: Pairing['name'] | undefined) => string | undefined;
  onRemove: () => void;
}

export interface PairingOffer {
  numbers: string[];
  canSetModel: boolean;
  addIdentifier: (eui: string) => void;
  setModel: (model: string) => void;
  setDevice?: (serial: string) => void;
}

function Suggestions({ code: { eui, model }, offer }: { code: Pairing; offer: PairingOffer }) {
  const unknown = eui && !offer.numbers.some((value) => plainNumber(value).replace(/^0x/, '') === eui.toLowerCase());
  return (
    <>
      {unknown && <button type="button" onClick={() => offer.addIdentifier(eui)}>Add EUI64 as another number</button>}
      {model && offer.canSetModel && <button type="button" onClick={() => offer.setModel(model)}>Use model {model}</button>}
    </>
  );
}

export function PairingField({ name, value, onChange, onScan, onRemove, offer }: FieldProps) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const [scanning, setScanning] = useCameraSwitch(false, false);
  const [refusal, setRefusal] = useState<string>();
  const [report] = useDelivery(async (text, frame) => {
    const picked = frame?.find(({ code }) => code === text);
    if (picked && picked.format !== 'QRCode') return;
    const raw = picked?.raw ?? text;
    const code = await readPairing(raw);
    setScanning(false);
    const refused = onScan(raw, code?.name);
    setRefusal(refused);
    const device = readUbiquiti(raw);
    if (!refused && device?.setupCode) offer?.setDevice?.(device.serialNumber);
  });
  const checked = usePairing(value, name);
  const valid = checked?.code?.name === name;
  const problem = !!(checked && value.trim() && !valid);
  const status = refusal || (problem ? `Check the code. ${pairingHint[name]}` : valid && checked?.code
    ? <><Icon name="check" /> {checked.code.grouped}{checked.code.eui && ` · EUI64 ${checked.code.eui}`}</>
    : undefined);
  useEffect(() => {
    if (scanning) panel.current?.scrollIntoView({ block: 'center' });
  }, [scanning]);
  return (
    <div class={`pairing-field scroll-mt-4 scroll-mb-[10rem] [&_.camera]:scroll-mt-4 [&_.camera]:scroll-mb-[10rem] [&_.camera]:rounded-md [&_video]:max-h-[42dvh] ${box}`} ref={panel}>
      <div class={line}>
        <label class="font-semibold" for={id}>{name}</label>
        <button type="button" class={small} aria-label={`Remove ${name}`} onClick={onRemove}><Icon name="close" /></button>
      </div>
      {scanning ? (
        <>
          <Camera report={report} onClose={() => setScanning(false)} />
          <small>Matter · Zigbee · Z-Wave · UniFi</small>
        </>
      ) : (
        <>
          <div class={`pairing-line ${line}`}>
            <input
              class="min-w-0 flex-1 scroll-mt-4 scroll-mb-[10rem] aria-[invalid=true]:border-warn"
              id={id}
              value={value}
              autocomplete="off"
              autocapitalize="off"
              spellcheck={false}
              aria-invalid={problem}
              aria-describedby={status === undefined ? undefined : `${id}-status`}
              placeholder="Type or paste code"
              onInput={(event) => {
                setRefusal(undefined);
                onChange(event.currentTarget.value);
              }}
              onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault(); }}
            />
            <button type="button" class={small} onClick={() => {
              setRefusal(undefined);
              setScanning(true);
            }}><Icon name="camera" /> Scan QR</button>
          </div>
          {status !== undefined && (
            <small id={`${id}-status`} role="status" class={refusal || problem ? 'text-warn' : valid ? 'text-good tabular-nums [&>.icon]:size-4 [&>.icon]:align-text-bottom' : ''}>
              {status}
            </small>
          )}
          {valid && checked?.code && offer && <Suggestions code={checked.code} offer={offer} />}
        </>
      )}
    </div>
  );
}

function Copy({ label, text }: { label: string; text: string }) {
  const [status, setStatus] = useState('');
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(''), 2500);
    return () => clearTimeout(timer);
  }, [status]);
  return (
    <button type="button" class={small} aria-label={`Copy ${label}`} aria-live="polite" onClick={async () => {
      try {
        await navigator.clipboard.writeText(text);
        setStatus('Copied');
      } catch {
        setStatus('Select to copy');
      }
    }}>{status || 'Copy'}</button>
  );
}

function PairingQR({ payload, width = 'w-[min(100%,18rem)]' }: { payload: string; width?: string }) {
  let qr;
  try {
    qr = encode(payload, { border: 4, ecc: 'L' });
  } catch {
    return <small>The saved text is too long for a QR code.</small>;
  }
  const { data, size } = qr;
  return (
    <svg class={`justify-self-center rounded-md ${width}`} role="img" aria-label="Pairing QR code" viewBox={`0 0 ${size} ${size}`} shape-rendering="crispEdges">
      <rect width={size} height={size} fill="white" />
      <path fill="black" d={data.map((row, y) => row.map((bit, x) => bit ? `M${x},${y}h1v1h-1z` : '').join('')).join('')} />
    </svg>
  );
}

function MatterLabel({ code }: { code: Pairing }) {
  return (
    <div class="matter-label @container grid w-[min(100%,19rem)] justify-items-center justify-self-center rounded-[1.5rem] border-[0.28rem] border-[#17191d] bg-white py-[1.45rem] text-[#111722] shadow-[0_0_0_2px_white]" role="group" aria-label="Matter setup label">
      <svg class="matter-mark w-[78%]" viewBox="0 0 340 76" aria-hidden="true">
        {[0, 120, 240].map((angle) => (
          <path key={angle} transform={`rotate(${angle} 38 43)`} fill="currentColor"
            d="M15 24 23 19 Q28 22.5 34 23.5 V4 L38 1.7 42 4 V23.5 Q48 22.5 53 19 L61 24 Q38 43 15 24Z" />
        ))}
        <g fill="none" stroke="currentColor" stroke-width="4.2">
          <path d="M111 61V39a13.5 13.5 0 0 1 27 0v22m0-22a13.5 13.5 0 0 1 27 0v22" />
          <circle cx="195" cy="43" r="17" />
          <path d="M212 25v36M224 27h46m-38-13v37q0 8 8 8h5m13-45v37q0 8 8 8h5" />
          <path d="M310 53a17 17 0 1 1 3-10h-34M326 61V39q0-13 13-13" />
        </g>
      </svg>
      {code.payload && <PairingQR payload={code.payload} width="w-[96%]" />}
      <strong dir="ltr" class={`max-w-[92%] text-center font-mono text-[9.6cqi] leading-[1.15] font-semibold text-balance text-black select-all ${code.payload ? '' : 'mt-3'}`}>{code.grouped}</strong>
    </div>
  );
}

export function PairingCard({ name, value }: CodeProps) {
  const checked = usePairing(value, name);
  const code = checked?.code?.name === name ? checked.code : undefined;
  const matter = code?.name === 'Matter code';
  return (
    <section class={box} aria-label={name}>
      <div class={line}>
        <h2>{name}</h2>
        {matter && <Copy label={name} text={code.number} />}
      </div>
      {checked && !code && <Notice tone="warn">This code didn’t pass the check.</Notice>}
      {matter ? <MatterLabel code={code} /> : (
        <div class={line}>
          <strong class="text-[1.35rem] leading-tight tracking-[0.025em] tabular-nums select-all">{code?.grouped ?? value}</strong>
          <Copy label={name} text={code?.number ?? value} />
        </div>
      )}
      {code?.eui && (
        <div class={line}>
          <span>EUI64 · {code.eui}</span>
          <Copy label="EUI64" text={code.eui} />
        </div>
      )}
      {code?.payload && (
        <>
          {!matter && <PairingQR payload={code.payload} />}
          <div class={line}>
            <span>QR text</span>
            <Copy label="QR text" text={code.payload} />
          </div>
          <code class="text-sm text-quiet select-all">{code.payload}</code>
        </>
      )}
      <small>Anyone with this code can connect while the device is in pairing mode.</small>
    </section>
  );
}
