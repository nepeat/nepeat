import { useEffect, useState } from 'preact/hooks';
import { isSame } from '../shared/codes.js';
import { nameOfPlace, plainText, tagged } from '../shared/names.js';
import { canPlace, type Placement, type RackPhoto } from '../shared/rack-photo.js';
import type { OnLevel, RackView, Thing } from '../shared/types.js';
import { api } from './api.js';
import { ask, Dialog, useContent } from './dialog.js';
import { messageOf, useAction } from './hooks.js';
import { Icon } from './icons.js';
import { PhotoButton } from './photo-button.js';
import type { Proposal, Review } from './rack-review.js';
import { Name, Names, Notice, Problem } from './ui.js';
import './rack-photo.css';

const date = new Intl.DateTimeFormat('en', { dateStyle: 'medium' });
const boxesOf = (rack: RackView) => rack.levels.flatMap(({ things }) =>
  things.flatMap((bin) => bin.spot ? [{ ...bin.spot, bin }] : []));

interface PictureProps {
  src: string;
  boxes: (Placement & { bin: OnLevel })[];
  selected: string | undefined;
  select: (id: string) => void;
}

function Picture({ src, boxes, selected, select }: PictureProps) {
  const lit = boxes.find(({ id }) => id === selected);
  return (
    <div class="rack-picture">
      <img src={src} alt="Rack" />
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
    </div>
  );
}

function Scan({ rack, file, finish }: { rack: RackView; file: File; finish: () => void }) {
  const [progress, setProgress] = useState(0);
  const [review, setReview] = useState<Review & { src: string }>();
  const [problem, setProblem] = useState<string>();
  const [selected, select] = useState<string>();
  const [request, setRequest] = useState(() => crypto.randomUUID());
  const { busy, error, run } = useAction();
  useContent({ isSending: busy, isUnsaved: false });
  useEffect(() => {
    const controller = new AbortController();
    let src: string | undefined;
    void import('./rack-review.js').then(({ reviewRack }) => reviewRack(rack, file, controller.signal, setProgress))
      .then((result) => {
        if (controller.signal.aborted) return;
        src = URL.createObjectURL(result.image);
        setReview({ ...result, src });
      }).catch((failure) => setProblem(messageOf(failure)));
    return () => {
      controller.abort();
      if (src) URL.revokeObjectURL(src);
    };
  }, []);
  if (problem) return <Problem text={problem} />;
  if (!review) return <label>Reading labels… <progress max="1" value={progress} /></label>;
  const { proposals, anchors, ignored, otherRack, image, src } = review;
  const unread = rack.levels.flatMap(({ things }) => things.filter((bin) => canPlace(bin) && !proposals.some(({ id }) => id === bin.id)));
  const moves = proposals.filter(({ level, bin }) => level !== bin.parent);
  const change = (next: Proposal[]) => {
    setReview({ ...review, proposals: next });
    setRequest(crypto.randomUUID());
  };
  const save = () => run(async () => {
    const bins = proposals.map(({ bin, ...place }) => ({ ...place, from: bin.parent, lastSeenAt: bin.lastSeenAt }));
    await api.saveRack(rack.shelf.id, { base: rack.photos?.[0]?.photo ?? null, anchors, bins }, image, request);
    finish();
  });
  const picked = proposals.find(({ id }) => id === selected);
  return (
    <div class="rack-review">
      <Picture src={src} boxes={proposals} selected={selected} select={select} />
      {picked && <b><Name of={picked.bin} /></b>}
      {!!otherRack.length && <Notice tone="warn">Another shelf label: {otherRack.join(', ')}. Saving puts these bins on <Name of={rack.shelf} />.</Notice>}
      {proposals.length === 0 && <Notice tone="warn">No bins found. Try a closer photo with more light.</Notice>}
      <strong>{proposals.length} found · {moves.length} to move · {unread.length} not seen</strong>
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
                  {rack.levels.map(({ level: option }) => <option key={option.id} value={option.id}>{option.name}</option>)}
                  <option value="">Skip</option>
                </select>
                {bin.parent !== level.id && <small>Move from <Names text={nameOfPlace(bin.path) ?? 'no place'} /></small>}
              </div>
            ))}
          </div>
        );
      })}
      {!!unread.length && <div><b>Not seen · unchanged</b><div>{unread.map((bin, i) => <span key={bin.id}>{i > 0 && ', '}<Name of={bin} /></span>)}</div></div>}
      {!!ignored.length && <small>Other codes: {ignored.join(', ')}</small>}
      <Problem text={error} reveal />
      {!!proposals.length && <div class="buttons sticky">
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
