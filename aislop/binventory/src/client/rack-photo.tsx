import { useEffect, useState } from 'preact/hooks';
import { isSame } from '../shared/codes.js';
import { fullName, nameOfPlace, plainText, tagged } from '../shared/names.js';
import { canPlace, type Placement, type RackPhoto } from '../shared/rack-photo.js';
import type { OnLevel, RackView, Thing } from '../shared/types.js';
import { api } from './api.js';
import { ask, Dialog, useContent } from './dialog.js';
import { messageOf, useAction } from './hooks.js';
import { Icon } from './icons.js';
import { PhotoButton } from './photo-button.js';
import type { Proposal, Review, ScanResult } from './rack-review.js';
import { useRackCamera } from './rack-scan/live.js';
import { boxesOf } from './rack-scan/track.js';
import { navigate } from './router.js';
import { Name, Names, Notice, Problem } from './ui.js';
import './rack-photo.css';

const date = new Intl.DateTimeFormat('en', { dateStyle: 'medium' });
interface PictureProps {
  src: string;
  boxes: (Placement & { bin: OnLevel })[];
  selected: string | undefined;
  select: (id: string) => void;
}

function Picture({ src, boxes, selected, select }: PictureProps) {
  return (
    <div class="rack-picture">
      <img src={src} alt="Rack" />
      <Outlines boxes={boxes} selected={selected} select={select} />
    </div>
  );
}

function Outlines({ boxes, selected, select }: Omit<PictureProps, 'src'>) {
  const lit = boxes.find(({ id }) => id === selected);
  return (
      <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-label="Bins in the photo">
        {lit && <path fill-rule="evenodd" fill="#0009" d={`M0 0H1V1H0Z M${lit.box.join(' L')}Z`} />}
        {boxes.map(({ id, box, bin }) => (
          <polygon key={id} points={box.join(' ')} vector-effect="non-scaling-stroke"
            class={lit ? id === lit.id ? 'lit' : 'dim' : ''} tabIndex={0}
            role="button" aria-label={plainText(tagged(bin))} aria-pressed={selected === id}
            onClick={() => select(id)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                select(id);
              }
            }} />
        ))}
      </svg>
  );
}

function CameraView({ rack, initial, close }: { rack: RackView; initial: string | undefined; close: () => void }) {
  const { video, view, error } = useRackCamera(rack, close);
  const [selected, select] = useState(initial);
  const target = boxesOf(rack).find(({ id }) => id === selected);
  const visible = view?.boxes.some(({ id }) => id === selected);
  return <div class="rack-review">
    <div class="rack-picture live-rack" hidden={!!error}>
      <video ref={video} muted playsInline autoPlay />
      <Outlines boxes={view?.boxes ?? []} selected={selected} select={select} />
    </div>
    <Problem text={error} />
    {!error && (target && visible ? <>
      <a class="button primary" href={`/${target.bin.code}`} onClick={close}>Open <Name of={target.bin} /></a>
      <small>{view?.seen.has(target.id) ? 'Label in view' : `Estimated from ${date.format(target.at)}`}</small>
    </> : <span>{target && <><Name of={target.bin} /> · </>}{view?.boxes.length
      ? target ? 'Out of view' : `${view.boxes.length} in view` : 'Aim at a rack or bin label'}</span>)}
    <button type="button" onClick={close}>Close</button>
  </div>;
}

function CameraButton({ rack, target }: { rack: RackView; target?: string | undefined }) {
  const [open, setOpen] = useState<{ rack: RackView; target: string | undefined }>();
  return <>
    <button type="button" onClick={() => setOpen({ rack, target })}><Icon name="camera" />{target ? 'Find' : 'Live view'}</button>
    {open && <Dialog title={open.rack.shelf.name} class="rack-photo-dialog" onClose={() => setOpen(undefined)} focusNothing>
      {(close) => <CameraView rack={open.rack} initial={open.target} close={close} />}
    </Dialog>}
  </>;
}

function Scan({ rack: start, file, finish }: { rack: RackView; file: File; finish: () => void }) {
  const [progress, setProgress] = useState(0);
  const [preview, setPreview] = useState<{ src: string; boxes: Proposal[] }>();
  const [scan, setScan] = useState<ScanResult & { src: string }>();
  const [review, setReview] = useState<Review | null>(null);
  const [problem, setProblem] = useState<string>();
  const [selected, select] = useState<string>();
  const [request, setRequest] = useState(() => crypto.randomUUID());
  const { busy, error, run } = useAction();
  useContent({ isSending: busy, isUnsaved: false });
  useEffect(() => {
    const controller = new AbortController();
    let src: string | undefined;
    void import('./rack-review.js').then(({ reviewRack }) => reviewRack(start, file, controller.signal, (value, image, boxes) => {
      if (controller.signal.aborted) return;
      src ??= URL.createObjectURL(image);
      setPreview({ src, boxes });
      setProgress(value);
    }))
      .then((result) => {
        if (controller.signal.aborted) return;
        src ??= URL.createObjectURL(result.image);
        setScan({ ...result, src });
        setReview(result.review);
      }).catch((failure) => setProblem(messageOf(failure)));
    return () => {
      controller.abort();
      if (src) URL.revokeObjectURL(src);
    };
  }, []);
  if (problem) return <Problem text={problem} />;
  if (!scan) return <div class="rack-review">
    {preview && <Picture {...preview} selected={selected} select={select} />}
    <label>Reading labels… <progress max="1" value={progress} /></label>
  </div>;
  const { image, src } = scan;
  if (!review) return <div class="rack-review">
    <div class="rack-picture"><img src={src} alt="Rack" /></div>
    <label>Which level is this?
      <select value="" disabled={busy} onChange={({ currentTarget: { value } }) => {
        const level = scan.levels.find((level) => level.id === value);
        if (level || value === 'whole') void run(async () => setReview(await scan.choose(level ?? null)));
      }}>
        <option value="">Choose the lowest level in view</option>
        {start.levels.length > 1 && <option value="whole">Whole rack · {start.shelf.name}</option>}
        {scan.levels.map((level) => <option key={level.id} value={level.id}>{plainText(fullName(level))}</option>)}
      </select>
    </label>
    <Problem text={error} />
  </div>;
  const { rack, proposals, anchors, ignored, otherRack } = review;
  const unread = rack.levels.flatMap(({ things }) => things.filter((bin) => (canPlace(bin) || bin.spot) && !proposals.some(({ id }) => id === bin.id)));
  const onRack = (bin: Thing) => rack.levels.some(({ level }) => level.id === bin.parent);
  const moves = proposals.filter(({ level, bin }) => level !== bin.parent)
    .sort((a, b) => Number(onRack(a.bin)) - Number(onRack(b.bin)));
  const change = (next: Proposal[]) => {
    setReview({ ...review, proposals: next });
    setRequest(crypto.randomUUID());
  };
  const save = () => run(async () => {
    const bins = proposals.map(({ bin, ...place }) => ({ ...place, from: bin.parent, lastSeenAt: bin.lastSeenAt }));
    await api.saveRack(rack.shelf.id, { base: rack.photos?.[0]?.photo ?? null, anchors, bins }, image, request);
    finish();
    if (rack.shelf.id !== start.shelf.id) navigate(`/${rack.shelf.code}`);
  });
  const picked = proposals.find(({ id }) => id === selected);
  return (
    <div class="rack-review">
      <Picture src={src} boxes={proposals} selected={selected} select={select} />
      {picked && <b><Name of={picked.bin} /></b>}
      {!!otherRack.length && <Notice tone="warn">Another shelf label: {otherRack.join(', ')}. Saving puts these bins on <Name of={rack.shelf} />.</Notice>}
      {proposals.length === 0 && <Notice tone="warn">No bins found. Try a closer photo with more light.</Notice>}
      <strong>{proposals.length} found · {moves.length} to move · {unread.length} not seen</strong>
      {moves.length > 0 && <div class="photo-row">
        {moves.map(({ id, bin, level }) => (
          <p key={id}><Name of={bin} />: {onRack(bin) ? bin.path.at(-1)?.name :
            <Names text={nameOfPlace(bin.path) ?? 'no place'} />} → {!onRack(bin) && `${rack.shelf.name}, `}{rack.levels.find((entry) => entry.level.id === level)?.level.name}</p>
        ))}
      </div>}
      {proposals.length > 0 && <details>
        <summary>Check levels and order · {rack.shelf.name}</summary>
        {rack.levels.map(({ level }) => {
          const row = proposals.filter((item) => item.level === level.id).sort((a, b) => a.left - b.left);
          return row.length > 0 && (
            <div key={level.id} class="photo-row">
              <b>{level.name}</b>
              {row.map(({ id, bin }) => (
              <div key={id}>
                <button type="button" class="link" onClick={() => select(id)}><Name of={bin} /></button>
                <select aria-label={`Level for ${bin.name}`} value={level.id} disabled={busy}
                  onChange={({ currentTarget: { value } }) => change(value
                    ? proposals.map((each) => each.id === id ? { ...each, level: value } : each)
                    : proposals.filter((each) => each.id !== id))}>
                  {rack.levels.filter(({ level: option }) => bin.type === 'bin' || option.id === level.id)
                    .map(({ level: option }) => <option key={option.id} value={option.id}>{option.name}</option>)}
                  <option value="">Skip</option>
                </select>
              </div>
              ))}
            </div>
          );
        })}
      </details>}
      {!!unread.length && <div><b>Not seen here · unchanged</b><div>{unread.map((bin, i) => <span key={bin.id}>{i > 0 && ', '}<Name of={bin} /></span>)}</div></div>}
      {!!ignored.length && <small>Other codes: {ignored.join(', ')}</small>}
      {proposals.length > moves.length && <small>Same level · {proposals.length - moves.length} positions to update</small>}
      <Problem text={error} reveal />
      {!!(proposals.length || anchors.length) && <div class="buttons sticky">
        <button type="button" class="primary" disabled={busy} onClick={save}>
          {busy ? 'Saving…' : moves.length ? `Save & move ${moves.length}` : 'Save rack photo'}
        </button>
      </div>}
    </div>
  );
}

function Saved({ rack, photo, initial, onClose }: { rack: RackView; photo: RackPhoto; initial?: string | undefined; onClose: () => void }) {
  const [selected, select] = useState(initial);
  const boxes = boxesOf(rack).filter((item) => item.photo === photo.photo);
  const lit = boxes.find(({ id }) => id === selected);
  return (
    <Dialog title={rack.shelf.name} class="rack-photo-dialog" onClose={onClose} focusNothing>
      {(close) => <div class="rack-review">
        <Picture src={`/files/${photo.photo}`} boxes={boxes} selected={selected} select={select} />
        {lit && <a class="button primary" href={`/${lit.bin.code}`} onClick={close}>Open <Name of={lit.bin} /></a>}
        <div class="photo-footer">
          <small>{date.format(photo.at)} · {boxes.length} placed</small>
          <button type="button" onClick={close}>Close</button>
        </div>
      </div>}
    </Dialog>
  );
}

function RackTools({ rack, marked }: { rack: RackView; marked?: string | undefined }) {
  const [scan, setScan] = useState<{ rack: RackView; file: File }>();
  const [show, setShow] = useState<RackPhoto>();
  const { busy, error, run } = useAction();
  const [request] = useState(() => crypto.randomUUID());
  const photos = rack.photos ?? [];
  const latest = photos[0];
  const target = boxesOf(rack).find(({ id }) => isSame(id, marked));
  const undo = () => run(async () => {
    if (latest && await ask({ question: 'Undo the last rack photo?', note: 'This removes the photo and reverses its moves.', yes: 'Undo' })) {
      await api.undoRack(rack.shelf.id, latest.photo, request);
    }
  });
  return (
    <div class="rack-tools">
      <PhotoButton icon disabled={busy} onFiles={([file]) => setScan({ rack, file })}>Take rack photo</PhotoButton>
      {boxesOf(rack).length > 0 && <CameraButton rack={rack} target={target?.id} />}
      {latest && <button type="button" class="link" disabled={busy} onClick={undo}>Undo last photo</button>}
      {photos.length > 0 && <div class="rack-roll">
        {photos.map((photo) => <button key={photo.photo} type="button" onClick={() => setShow(photo)}>
          <img loading="lazy" src={`/files/${photo.photo}`} alt="" />{date.format(photo.at)}
        </button>)}
      </div>}
      <Problem text={error} />
      {scan && <Dialog title="Review rack photo" class="rack-photo-dialog" focusNothing onClose={() => setScan(undefined)}
        action={<form method="dialog"><button type="submit" class="link" aria-label="Close"><Icon name="close" /></button></form>}>
        {(_, finish) => <Scan {...scan} finish={finish} />}
      </Dialog>}
      {show && <Saved rack={rack} photo={show} initial={target?.id} onClose={() => setShow(undefined)} />}
    </div>
  );
}

function FindPhoto({ rack, thing }: { rack: RackView; thing: Thing }) {
  const [open, setOpen] = useState(false);
  const ids = new Set([...thing.path, thing].map(({ id }) => id));
  const box = boxesOf(rack).find(({ id }) => ids.has(id));
  const photo = rack.photos?.find(({ photo }) => photo === box?.photo);
  if (!box || !photo) return null;
  return (
    <div class="rack-tools">
      <CameraButton rack={rack} target={box.id} />
      <button type="button" class="photo-target" onClick={() => setOpen(true)}>
        <span>
          <img src={`/files/${photo.photo}`} alt="" />
          <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
            <path fill-rule="evenodd" fill="#0009" d={`M0 0H1V1H0Z M${box.box.join(' L')}Z`} />
            <polygon points={box.box.join(' ')} vector-effect="non-scaling-stroke" />
          </svg>
        </span>
        <span>Show on rack<small>{date.format(photo.at)}</small></span>
      </button>
      {open && <Saved rack={rack} photo={photo} initial={box.id} onClose={() => setOpen(false)} />}
    </div>
  );
}

export function RackPhotos({ rack, thing, marked }: { rack: RackView; thing: Thing; marked?: string | undefined }) {
  if (thing.id === rack.shelf.id) return <RackTools key={rack.photos?.[0]?.photo ?? rack.shelf.id} rack={rack} marked={marked} />;
  const nested = rack.levels.flatMap(({ things }) => things).find(({ rack }) => rack && thing.path.some(({ id }) => id === rack.shelf.id));
  return nested?.rack ? <RackPhotos rack={nested.rack} thing={thing} /> : <FindPhoto rack={rack} thing={thing} />;
}
