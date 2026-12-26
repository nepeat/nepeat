import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { Icon } from './icons.js';
import { useCameraSwitch } from './scanning/camera-switch.js';
import { Camera } from './scanning/camera.js';
import { cleanCode } from './scanning/codes.js';
import { useDelivery } from './scanning/delivery.js';
import { listenForScans } from './scanning/keys.js';
import './scanning/scanning.css';
import { CodeEntry } from './ui.js';
import { reveal } from './wide/kept-place.js';

/** Where an open camera can push the code field off the screen: short windows, and those wider than a usual phone. */
const TIGHT = matchMedia('(width < 69rem) and (max-height: 39rem), (28rem <= width < 69rem)');

interface ScanPanelProps {
  label: string;
  /** What the button next to the field says. */
  button?: string;
  /** Turns the camera off for as long as something else is in front, and takes no scans. */
  paused?: boolean;
  /** May return a promise. The next code then waits until it settles. */
  onCode: (code: string) => unknown;
}

/**
 * Takes codes from the camera, from a scanner that works as a keyboard, or from
 * typing. The scanner works whenever the panel is on the page. The camera and
 * the barcode reader load only after a tap.
 */
export function ScanPanel({ label, button, paused = false, onCode }: ScanPanelProps) {
  const report = useDelivery(onCode);
  const [isCameraOn, setCameraOn] = useCameraSwitch(paused);
  const panel = useRef<HTMLDivElement>(null);

  useLayoutEffect(
    () =>
      paused
        ? undefined
        : listenForScans((codes) => {
            setCameraOn(false);
            report(codes);
          }),
    [report, paused],
  );

  useEffect(() => {
    if (isCameraOn && TIGHT.matches) reveal(panel.current!);
  }, [isCameraOn]);

  return (
    <div class="scan-panel" ref={panel}>
      {isCameraOn ? (
        paused ? (
          <div class="camera">
            <video />
          </div>
        ) : (
          <Camera report={report} onClose={() => setCameraOn(false)} />
        )
      ) : (
        <button type="button" class="camera-open" onClick={() => setCameraOn(true)}>
          <Icon name="scan" />
          Open camera
        </button>
      )}
      <CodeEntry label={label} {...(button && { button })} onCode={(text) => report([cleanCode(text)])} />
    </div>
  );
}
