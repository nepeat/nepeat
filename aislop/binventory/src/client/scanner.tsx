import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { Icon } from './icons.js';
import { useCameraSwitch } from './scanning/camera-switch.js';
import { Camera } from './scanning/camera.js';
import { cleanCode } from './scanning/codes.js';
import { useDelivery } from './scanning/delivery.js';
import { listenForScans } from './scanning/keys.js';
import type { Sighting } from './scanning/types.js';
import './scanning/scanning.css';
import { CodeEntry } from './ui.js';
import { reveal } from './wide/kept-place.js';

/** Where an open camera can push the code field off the screen: short windows, and those wider than a usual phone. */
const TIGHT = matchMedia('(width < 69rem) and (max-height: 39rem), (28rem <= width < 69rem)');

interface ScanPanelProps {
  label: string;
  printer?: boolean;
  /** What the button next to the field says. */
  button?: string;
  /** Stops the camera and releases the hardware scanner while something else is in front. */
  paused?: boolean;
  /** Turns the camera off when this changes, such as to what was just saved. The next tap on the button starts it again. */
  closeCameraAfter?: unknown;
  /** May return a promise. The next code then waits until it settles. */
  onCode: (code: string, frame?: Sighting[]) => unknown;
}

/**
 * Takes codes from the camera, from a scanner that works as a keyboard, or from
 * typing. The scanner works whenever the panel is active. The camera and
 * the barcode reader load only after a tap.
 */
export function ScanPanel({ label, button, paused = false, closeCameraAfter, onCode, printer = false }: ScanPanelProps) {
  const [report, forget] = useDelivery(onCode);
  const [isCameraOn, setCameraOn] = useCameraSwitch(paused, !printer);
  const panel = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (paused) return forget();
    return listenForScans((codes) => {
      setCameraOn(false);
      report(codes);
    }, printer ? panel.current?.closest('dialog') : undefined);
  }, [paused, report, forget, printer]);

  useLayoutEffect(() => {
    if (!closeCameraAfter || !isCameraOn) return;
    setCameraOn(false);
    // The camera saw these while the last code was dealt with. A scanner that types has turned the camera off before.
    forget();
  }, [closeCameraAfter]);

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
        <button type="button" class="camera-open" disabled={paused} onClick={() => setCameraOn(true)}>
          <Icon name="scan" />
          Open camera
        </button>
      )}
      <CodeEntry label={label} {...(button && { button })} onCode={(text) => report([cleanCode(text)])} />
    </div>
  );
}
