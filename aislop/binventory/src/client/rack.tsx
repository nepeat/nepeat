import type { Look } from '../shared/types.js';
import './rack.css';

interface RackProps {
  look: Look;
  /** One that moves stands on wheels. */
  portable: boolean;
}

const classOf = ({ look, portable }: RackProps) => `rack rack-${look} ${portable ? 'rack-rolling' : ''}`;

/** A small one with nothing on it. */
export const RackSketch = (props: RackProps) => (
  <span class={`${classOf(props)} rack-sketch`} aria-hidden="true">
    {[4, 3, 2, 1].map((tier) => (
      <i key={tier} class="rack-level" />
    ))}
  </span>
);
