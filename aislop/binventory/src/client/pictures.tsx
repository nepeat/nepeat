import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Dialog, DOUBLE_TAP } from './dialog.js';
import { Icon } from './icons.js';
import { isPlainClick } from './router.js';
import { Notice } from './ui.js';

interface ShownFile {
  id: string;
  address: string;
  name: string;
  contentType: string;
  caption?: string;
}

interface FileListProps<T extends ShownFile> {
  files: readonly T[];
  /** Stands in front of them. */
  first?: ComponentChildren;
  busy?: boolean;
  onDelete?: (file: T) => void;
}

const list = 'files mt-3 grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-3 wrap-anywhere ' +
  '[&_img]:grid [&_img]:place-items-center [&_img]:font-bold [&_img]:aspect-square [&_img]:w-full [&_img]:rounded-md [&_img]:bg-fill [&_img]:object-cover';

const isPicture = ({ contentType }: ShownFile) => contentType.startsWith('image/');
const openedPicture = () => (history.state as { picture?: string } | null)?.picture;

/**
 * Pictures open over the page, and other files in a new tab. The open picture is kept in a history entry of its own,
 * so Back closes it and a reload shows it again.
 */
export function FileList<T extends ShownFile>({ files, first, busy, onDelete }: FileListProps<T>) {
  const [opened, setOpened] = useState(openedPicture);
  useEffect(() => {
    const follow = () => setOpened(openedPicture());
    addEventListener('popstate', follow);
    return () => removeEventListener('popstate', follow);
  }, []);
  const show = (id: string) => {
    history[opened ? 'replaceState' : 'pushState']({ picture: id }, '');
    setOpened(id);
  };
  const pictures = files.filter(isPicture);
  const index = pictures.findIndex(({ id }) => id === opened);
  if (files.length === 0 && !first) return null;
  return (
    <>
      <ul class={list}>
        {first}
        {files.map((file) => (
          <li key={file.id}>
            <a
              class="block no-underline"
              href={file.address}
              target="_blank"
              rel="noreferrer"
              aria-haspopup={isPicture(file) ? 'dialog' : undefined}
              onClick={(event) => {
                if (!isPicture(file) || !isPlainClick(event)) return;
                event.preventDefault();
                show(file.id);
              }}
            >
              {isPicture(file) ? <img src={file.address} alt={file.name} loading="lazy" /> : <span class="grid aspect-square w-full place-items-center rounded-md bg-fill font-bold">PDF</span>}
              {file.caption && <small>{file.caption}</small>}
            </a>
            {onDelete && (
              <button type="button" class="link" disabled={busy} aria-label={`Delete ${file.name}`} onClick={() => onDelete(file)}>
                Delete
              </button>
            )}
          </li>
        ))}
      </ul>
      {index >= 0 && (
        <PictureDialog pictures={pictures} index={index} onShow={(next) => show(pictures[next]!.id)} onClose={() => history.back()} />
      )}
    </>
  );
}

interface Point {
  x: number;
  y: number;
}

/** How far the middle of the picture is from the middle of the screen, and how much larger it is than when all of it is shown. */
interface View extends Point {
  scale: number;
}

const WHOLE: View = { scale: 1, x: 0, y: 0 };
const CLOSER = 2.5;
const CLOSEST = 8;
const ARROWS: Record<string, readonly [x: number, y: number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};
const ARROW_STEP = 80;
const TAP_MOVES = 8;
const SWIPE = 50;

const between = (least: number, value: number, most: number) => Math.min(most, Math.max(least, value));

interface PictureDialogProps {
  pictures: readonly ShownFile[];
  index: number;
  onShow: (index: number) => void;
  onClose: () => void;
}

/** Over the page, on dark in both themes. The fingers move the picture and never the page. */
const viewer = 'viewer m-0 h-dvh max-h-none w-full max-w-none touch-none overflow-hidden rounded-none bg-[rgb(13_16_17/0.94)] ' +
  'pt-(--inset-top) pr-(--inset-right) pb-(--inset-bottom) pl-(--inset-left) ' +
  'open:grid open:grid-cols-[minmax(0,1fr)_auto_auto] open:grid-rows-[auto_minmax(0,1fr)] ' +
  '[--fill:#283033] [--ground:#111516] [--ink:#edf1f1] [--quiet:#a0adb0] [--surface:#1b2123] [--warn:#f5bd5c] ' +
  '[&>.section-head]:min-w-0 [&>.section-head]:justify-start [&>.section-head]:px-3 [&>.section-head]:py-0 ' +
  '[&_h2]:truncate [&_h2]:text-base';
const control = 'my-2 mr-2 w-(--control) p-0';
const turning = 'col-span-full row-start-2 my-2 w-(--control) self-center p-0 opacity-85';

function PictureDialog({ pictures, index, onShow, onClose }: PictureDialogProps) {
  const { address, name } = pictures[index]!;
  const stage = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [view, setView] = useState(WHOLE);
  const [failed, setFailed] = useState<string>();
  const pointers = useRef(new Map<number, Point>()).current;
  const gesture = useRef({ from: { x: 0, y: 0 }, isTap: true, isPinch: false }).current;
  const lastZoom = useRef(-Infinity);
  const isZoomed = view.scale > 1;

  /** Moves the picture, and zooms it around a point of the window. It never leaves the screen. */
  const change = (moved: Point, by = 1, around?: Point) =>
    setView((view) => {
      if (!stage.current || !image.current) return view;
      const { left, top, width, height } = stage.current.getBoundingClientRect();
      const scale = between(1, view.scale * by, CLOSEST);
      const place = (offset: number, move: number, point: number, picture: number, room: number) => {
        const most = Math.max(0, (picture * scale - room) / 2);
        return between(-most, point - ((point - offset - move) * scale) / view.scale, most);
      };
      return {
        scale,
        x: place(view.x, moved.x, around ? around.x - left - width / 2 : 0, image.current.offsetWidth, width),
        y: place(view.y, moved.y, around ? around.y - top - height / 2 : 0, image.current.offsetHeight, height),
      };
    });
  const zoomInOrOut = (around?: Point) => {
    if (isZoomed) return setView(WHOLE);
    if (!stage.current || !image.current) return;
    const { offsetWidth, offsetHeight } = image.current;
    change({ x: 0, y: 0 }, Math.max(CLOSER, stage.current.clientWidth / offsetWidth, stage.current.clientHeight / offsetHeight), around);
  };
  const turn = (by: number) => {
    if (!pictures[index + by]) return;
    setView(WHOLE);
    onShow(index + by);
  };

  useEffect(() => {
    const fit = () => change({ x: 0, y: 0 });
    addEventListener('resize', fit);
    return () => removeEventListener('resize', fit);
  }, []);

  const pointAt = (event: PointerEvent | MouseEvent): Point => ({ x: event.clientX, y: event.clientY });
  /** The middle of all fingers, and how far apart they are. */
  const hold = () => {
    const [first, second = first] = [...pointers.values()] as [Point, Point?];
    return {
      middle: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 },
      spread: Math.hypot(first.x - second.x, first.y - second.y),
    };
  };
  const press = (event: PointerEvent) => {
    if (event.button !== 0 || pointers.size === 2) return;
    stage.current!.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, pointAt(event));
    if (pointers.size === 1) Object.assign(gesture, { from: pointAt(event), isTap: true, isPinch: false });
    else Object.assign(gesture, { isTap: false, isPinch: true });
  };
  const move = (event: PointerEvent) => {
    if (!pointers.has(event.pointerId)) return;
    const { from, isTap } = gesture;
    if (isTap && Math.hypot(event.clientX - from.x, event.clientY - from.y) <= TAP_MOVES) return;
    gesture.isTap = false;
    const before = hold();
    pointers.set(event.pointerId, pointAt(event));
    const { middle, spread } = hold();
    change({ x: middle.x - before.middle.x, y: middle.y - before.middle.y }, before.spread ? spread / before.spread : 1, middle);
  };
  const release = (event: PointerEvent) => {
    if (!pointers.delete(event.pointerId) || gesture.isPinch || isZoomed || event.type !== 'pointerup') return;
    const [x, y] = [event.clientX - gesture.from.x, event.clientY - gesture.from.y];
    if (Math.abs(x) > SWIPE && Math.abs(x) > Math.abs(y)) turn(x < 0 ? 1 : -1);
  };
  const tap = (event: MouseEvent, close: () => void) => {
    if (!gesture.isTap) return;
    const { x, y } = pointAt(event);
    const { left, right, top, bottom } = stage.current!.firstElementChild!.getBoundingClientRect();
    const isOutside = (at: Point) => at.x < left || at.x > right || at.y < top || at.y > bottom;
    if (isOutside(gesture.from) && isOutside({ x, y })) return close();
    if (event.timeStamp - lastZoom.current < DOUBLE_TAP) return;
    lastZoom.current = event.timeStamp;
    zoomInOrOut({ x, y });
  };
  /** On the document, because the focus is lost when the button for the next picture goes away on the last one. */
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const arrow = ARROWS[event.key];
      if (!arrow || event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      if (isZoomed) change({ x: -arrow[0] * ARROW_STEP, y: -arrow[1] * ARROW_STEP });
      else turn(arrow[0]);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  return (
    <Dialog
      class={viewer}
      title={name}
      action={pictures.length > 1 && <small class="flex-none">{`${index + 1} of ${pictures.length}`}</small>}
      focusNothing
      onClose={onClose}
    >
      {(close) => (
        <>
          <button type="button" class={control} aria-label="Zoom" aria-pressed={isZoomed} disabled={failed === address} onClick={() => zoomInOrOut()}>
            <Icon name="find" />
          </button>
          <button type="button" class={control} onClick={close}>
            <Icon name="close" label="Close" />
          </button>
          <div
            ref={stage}
            class="viewer-stage col-span-full row-start-2 grid grid-cols-[100%] grid-rows-[100%] place-items-center overflow-hidden select-none [&_.notice]:mx-[3.75rem] [&_.notice]:my-0"
            onPointerDown={press}
            onPointerMove={move}
            onPointerUp={release}
            onPointerCancel={release}
            onClick={(event) => tap(event, close)}
            onWheel={(event) => {
              event.preventDefault();
              change({ x: 0, y: 0 }, Math.exp(-between(-25, event.deltaY, 25) / 100), pointAt(event));
            }}
          >
            {failed === address ? (
              <Notice tone="warn">
                This browser cannot show this picture.{' '}
                <a href={address} target="_blank" rel="noreferrer">
                  Open the file
                </a>
              </Notice>
            ) : (
              <img
                key={address}
                ref={image}
                class={`col-start-1 row-start-1 max-h-full max-w-full ${isZoomed ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'}`}
                src={address}
                alt={name}
                draggable={false}
                style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
                onError={() => setFailed(address)}
              />
            )}
          </div>
          {!isZoomed && index > 0 && (
            <button type="button" class={`${turning} ml-2 justify-self-start [&_.icon]:rotate-180`} onClick={() => turn(-1)}>
              <Icon name="chevron" label="Previous picture" />
            </button>
          )}
          {!isZoomed && index < pictures.length - 1 && (
            <button type="button" class={`${turning} mr-2 justify-self-end`} onClick={() => turn(1)}>
              <Icon name="chevron" label="Next picture" />
            </button>
          )}
        </>
      )}
    </Dialog>
  );
}
