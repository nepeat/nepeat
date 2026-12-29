import type { BinColor, Standing } from '../shared/types.js';
import { describeCount } from './format.js';
import { Name } from './ui.js';
import './ammo.css';

export const AmmoSketch = ({ binColor }: { binColor?: BinColor | null | undefined }) => (
  <svg class="ammo" data-bin-color={binColor} viewBox="0 0 320 222" preserveAspectRatio="none" aria-hidden="true" stroke-linejoin="round">
    <path fill="#15191a" d="M20 205h32v15H24q-4 0-4-4zm205 0h34v11q0 4-4 4h-30zm50-15h21v11l-21 7z" />
    <path d="M8 66h264l34-10-10 141-36 17H25q-6 0-6-6z" stroke="#10131480" stroke-width="2" />
    <path d="M272 66l34-10-10 141-36 17z" fill="#0004" />
    <path d="M11 80h258l-1 10H12z" fill="#0003" />
    <path d="M17 90l8 113q0 6 5 6h224" fill="none" stroke="#fff3" stroke-width="3" />
    <path d="M9 57l27-14h259l15 8v20l-36 13H8z" stroke="#12161585" stroke-width="2" />
    <path d="M10 57l26-14h259l15 8-36 13H10z" fill="#fff3" />
    <path d="M83 59V18Q83 3 98 3h103q15 0 15 15v41h-19V28q0-6-6-6q-9-4-18 0t-18 0t-18 0t-18 0q-17-4-17 6v31z"
      class="ammo-grip" fill="#121517" stroke="#989fa0" stroke-width="2" />
    <path d="M87 55V19Q87 7 99 7h98q13 0 13 13v34M102 50h94" fill="none" stroke="#fff3" stroke-width="3" />
    <path d="M7 58l5-10q2-5 9-5h34l4-5h14l18 20h109l8-20h16l5 5h47q9 0 14 6l7 9z" stroke="#191c1b99" stroke-width="2" />
    <path d="M14 48l5-3h37l4-5h12l14 15m118 0 6-15h13l5 5h48l8 3" fill="none" stroke="#ffffff63" stroke-width="3" />
    <path d="M3 68v-5q0-7 7-7h259l36-9q7-1 7 6v6l-38 11z" stroke="#11171688" stroke-width="2" />
    <path d="M8 59h261l34-9" fill="none" stroke="#fff6" stroke-width="3" />
    <path d="M272 58l39-10v23l-37 13z" fill="#0004" />
    <path d="M5 69h268l39-11" fill="none" stroke="#111414" stroke-width="3" />
    <path d="M8 81h265" stroke="#fff3" stroke-width="2" />
    <path d="M278 51l31-9 7 6-1 43-6 18-30 10-6-6z" fill="#101315" stroke="#777c7e" stroke-width="1.5" />
    <path d="M280 69l30-9-1 16-26 9z" fill="#43484a" />
    <path d="M281 96q-6 2-6-4l2-32q0-6 6-7l23-7q8-2 8 5l-2 33q0 5-6 7"
      fill="none" stroke="#e6e8e5" stroke-width="3.5" />
    <path d="M282 51l26-8v17l-27 9z" fill="#24282a" />
    <path d="M283 92l22-7m-22 13 22-7m-23 13 22-7m-22 13 21-7" stroke="#626769" stroke-width="2.5" />
    {binColor === 'clear' && <path d="M35 208l68-117h17L52 208zm26 0 68-117h6L67 208z" fill="#fff6" />}
  </svg>
);

export const AmmoCase = ({ bin }: { bin: Standing }) => (
  <div class="ammo-case" data-bin-color={bin.binColor} role="group" aria-label={`${bin.name} from the front`}>
    <AmmoSketch binColor={bin.binColor} />
    <span class="ammo-front">
      <Name of={bin} />
      <small>{describeCount(bin.contentCount)}</small>
    </span>
  </div>
);
