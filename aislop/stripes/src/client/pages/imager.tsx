import { useState } from 'preact/hooks';
import { BoxPanel } from '../../imager/box-panel.js';
import { Subtabs } from '../subtabs.js';
import { CameraPanel } from '../../imager/camera-panel.js';
import { Gallery } from '../../imager/gallery.js';
import { useLab } from '../lab.js';
import { useRoute } from '../route.js';

const WAYS = { camera: 'Camera', box: 'Capture box' };

export function Imager() {
  const [, second] = useRoute();
  const { pictures } = useLab();
  const [filming, film] = useState(false);
  const current = second === 'box' ? 'box' : 'camera';
  return <div class="imager-view grid grid-cols-1 gap-4">
    <Subtabs current={current} tabs={Object.entries(WAYS).map(([key, name]) => [key, name, `#imager/${key}`])} />
    {current === 'box' ? <BoxPanel /> : <CameraPanel film={film} />}
    <Gallery pictures={pictures.filter(picture => picture.mode === 'image')} live={filming ? pictures.find(picture => picture.mode === 'video') : undefined} />
  </div>;
}
