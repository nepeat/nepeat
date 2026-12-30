import type { RefObject } from 'preact';
import { useEffect, useImperativeHandle, useLayoutEffect, useRef } from 'preact/hooks';
import { Icon } from './icons.js';
import { useCameraSwitch } from './scanning/camera-switch.js';
import { Camera, cameraBox, cameraVideo } from './scanning/camera.js';
import { cleanCode } from './scanning/codes.js';
import { useDelivery, type ScanFlow } from './scanning/delivery.js';
import { listenForScans } from './scanning/keys.js';
import type { Sighting } from './scanning/types.js';
import './scanning/scanning.css';
import { CodeEntry, Notice } from './ui.js';
import { reveal } from './wide/kept-place.js';

/** Where an open camera can push the code field off the screen: short windows, and those wider than a usual phone. */
const TIGHT = matchMedia('(width < 69rem) and (max-height: 39rem), (28rem <= width < 69rem)');

export type CameraShortcut = RefObject<(() => void) | null>;

interface ScanPanelProps {
  label: string;
  shortcut?: CameraShortcut | undefined;
  printer?: boolean;
  inDialog?: boolean;
  /** What the button next to the field says. */
  button?: string;
  /** Stops the camera and releases the hardware scanner while something else is in front. */
  paused?: boolean;
  /** Turns the camera off when this changes, such as to what was just saved. The next tap on the button starts it again. */
  closeCameraAfter?: unknown;
  flow?: ScanFlow | undefined;
  /** May return a promise. The next code then waits until it settles. */
  onCode: (code: string, frame?: Sighting[]) => unknown;
}

/**
 * Takes codes from the camera, from a scanner that works as a keyboard, or from
 * typing. The scanner works whenever the panel is active. The camera and
 * the barcode reader load only after a tap.
 */
export function ScanPanel({ label, button, shortcut, paused = false, closeCameraAfter, onCode, printer = false, inDialog = printer, flow }: ScanPanelProps) {
  const [report, forget, skipped] = useDelivery(onCode, flow);
  const [isCameraOn, setCameraOn] = useCameraSwitch(paused, !inDialog);
  const panel = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (skipped) panel.current?.querySelector('.notice-warn')?.scrollIntoView({ block: 'center' });
  }, [skipped]);

  useLayoutEffect(() => {
    if (paused) return void forget();
    return listenForScans((codes) => {
      setCameraOn(false);
      report(codes);
    }, inDialog ? panel.current?.closest('dialog') : undefined, printer);
  }, [paused, report, forget, inDialog, printer]);

  useLayoutEffect(() => {
    if (!closeCameraAfter || !isCameraOn) return;
    setCameraOn(false);
    // The camera saw these while the last code was dealt with. A scanner that types has turned the camera off before.
    forget();
  }, [closeCameraAfter]);

  const showCamera = () => {
    if (shortcut) panel.current?.querySelector<HTMLButtonElement>('.camera-close')?.focus({ preventScroll: true });
    if (shortcut || TIGHT.matches) reveal(panel.current!);
  };
  useImperativeHandle(shortcut, () => () => {
    if (paused) return;
    if (isCameraOn) showCamera();
    else setCameraOn(true);
  }, [paused, isCameraOn]);
  useEffect(() => {
    if (isCameraOn) showCamera();
  }, [isCameraOn]);

  return (
    <div class="scan-panel mt-3" ref={panel}>
      {isCameraOn ? (
        paused ? (
          <div class={cameraBox}>
            <video class={`${cameraVideo} block`} />
          </div>
        ) : (
          <Camera report={report} onClose={() => setCameraOn(false)} />
        )
      ) : !shortcut && (
        <button type="button" class="camera-open w-full rounded-b-none" disabled={paused} onClick={() => setCameraOn(true)}>
          <Icon name="scan" />
          Open camera
        </button>
      )}
      <CodeEntry label={label} {...(button && { button })} onCode={(text) => report([cleanCode(text)])} />
      {skipped && <Notice tone="warn">Later scans were skipped. Check this one, then scan again.</Notice>}
    </div>
  );
}
