import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { encode } from 'uqr';
import { pairingHint, readPairing, type Pairing } from '../shared/pairing.js';
import { plainNumber } from '../shared/units.js';
import { Icon } from './icons.js';
import { useCameraSwitch } from './scanning/camera-switch.js';
import { Camera } from './scanning/camera.js';
import { useDelivery } from './scanning/delivery.js';
import { Notice } from './ui.js';
import './pairing.css';

interface CodeProps {
  name: Pairing['name'];
  value: string;
}

function usePairing(value: string) {
  const [checked, setChecked] = useState<{ value: string; code: Pairing | undefined }>();
  useEffect(() => {
    let current = true;
    void readPairing(value).then((code) => {
      if (current) setChecked({ value, code });
    });
    return () => { current = false; };
  }, [value]);
  return checked?.value === value ? checked : undefined;
}

interface FieldProps extends CodeProps {
  offer?: PairingOffer;
  onChange: (text: string) => void;
  onScan: (text: string, detected: Pairing['name']) => void;
  onRemove: () => void;
}

export interface PairingOffer {
  numbers: string[];
  canSetModel: boolean;
  addIdentifier: (eui: string) => void;
  setModel: (model: string) => void;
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
  const [report] = useDelivery(async (text, frame) => {
    const picked = frame?.find(({ code }) => code === text);
    if (picked && picked.format !== 'QRCode') return;
    const code = await readPairing(text);
    setScanning(false);
    onScan(text, code?.name ?? name);
  });
  const checked = usePairing(value);
  const valid = checked?.code?.name === name;
  const problem = !!(checked && value.trim() && !valid);
  useEffect(() => {
    if (scanning) panel.current?.scrollIntoView({ block: 'center' });
  }, [scanning]);
  return (
    <div class="pairing pairing-field" ref={panel}>
      <div class="pairing-line">
        <label for={id}>{name}</label>
        <button type="button" aria-label={`Remove ${name}`} onClick={onRemove}><Icon name="close" /></button>
      </div>
      {scanning ? (
        <>
          <Camera report={report} onClose={() => setScanning(false)} />
          <small>Center the QR code for Matter, Zigbee or Z-Wave.</small>
        </>
      ) : (
        <>
          <div class="pairing-line">
            <input
              id={id}
              value={value}
              autocomplete="off"
              autocapitalize="off"
              spellcheck={false}
              aria-invalid={problem}
              aria-describedby={`${id}-status`}
              placeholder="Type or paste code"
              onInput={(event) => onChange(event.currentTarget.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault(); }}
            />
            <button type="button" onClick={() => setScanning(true)}><Icon name="camera" /> Scan QR</button>
          </div>
          <small id={`${id}-status`} role="status" class={problem ? 'suspect' : valid ? 'valid' : ''}>
            {problem ? `Check the code. ${pairingHint[name]}` : valid && checked?.code
              ? <><Icon name="check" /> {checked.code.grouped}{checked.code.eui && ` · EUI64 ${checked.code.eui}`}</>
              : 'Only your household can see this code.'}
          </small>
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
    <button type="button" aria-label={`Copy ${label}`} aria-live="polite" onClick={async () => {
      try {
        await navigator.clipboard.writeText(text);
        setStatus('Copied');
      } catch {
        setStatus('Select to copy');
      }
    }}>{status || 'Copy'}</button>
  );
}

function PairingQR({ payload }: { payload: string }) {
  let qr;
  try {
    qr = encode(payload, { border: 4, ecc: 'L' });
  } catch {
    return <small>The saved text is too long for a QR code.</small>;
  }
  const { data, size } = qr;
  return (
    <svg role="img" aria-label="Pairing QR code" viewBox={`0 0 ${size} ${size}`} shape-rendering="crispEdges">
      <rect width={size} height={size} fill="white" />
      <path fill="black" d={data.map((row, y) => row.map((bit, x) => bit ? `M${x},${y}h1v1h-1z` : '').join('')).join('')} />
    </svg>
  );
}

export function PairingCard({ name, value }: CodeProps) {
  const checked = usePairing(value);
  const code = checked?.code?.name === name ? checked.code : undefined;
  return (
    <section class="pairing pairing-card" aria-label={name}>
      <h2>{name}</h2>
      {checked && !code && <Notice tone="warn">This code didn’t pass the check. It’s saved as entered.</Notice>}
      <div class="pairing-line">
        <strong>{code?.grouped ?? value}</strong>
        <Copy label={name} text={code?.number ?? value} />
      </div>
      {code?.eui && (
        <div class="pairing-line">
          <span>EUI64 · {code.eui}</span>
          <Copy label="EUI64" text={code.eui} />
        </div>
      )}
      {code?.payload && (
        <>
          <PairingQR payload={code.payload} />
          <div class="pairing-line">
            <span>QR text</span>
            <Copy label="QR text" text={code.payload} />
          </div>
          <code>{code.payload}</code>
        </>
      )}
      <small>Anyone with this code can connect while the device is in pairing mode.</small>
    </section>
  );
}
