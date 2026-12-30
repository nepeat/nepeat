import { BoxPanel } from '../../imager/box-panel.js';
import { CameraPanel } from '../../imager/camera-panel.js';
import { Gallery } from '../../imager/gallery.js';
import { useLab } from '../lab.js';
import { useRoute } from '../route.js';
import './imager.css';

const WAYS = { camera: 'Camera', box: 'Capture box' };

export function Imager() {
  const [, second] = useRoute();
  const { pictures } = useLab();
  const current = second === 'box' ? 'box' : 'camera';
  return <div class="imager">
    <nav class="subtabs">
      {Object.entries(WAYS).map(([key, name]) => <a key={key} href={`#imager/${key}`} aria-current={key === current ? 'page' : undefined}>{name}</a>)}
    </nav>
    {current === 'box' ? <BoxPanel /> : <CameraPanel />}
    <Gallery pictures={pictures.filter(picture => picture.mode === 'image')} />
  </div>;
}
