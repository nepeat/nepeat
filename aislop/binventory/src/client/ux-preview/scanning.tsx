import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { ThingPicker } from '../finder.js';
import { ScanPanel } from '../scanner.js';
import { Camera } from '../scanning/camera.js';
import { Block, nothing } from './block.js';
import { scenes, type Scene } from './quiet.js';

/** A camera that is on. Each asks for its picture in the order in which they stand here. */
function On({ scene, children }: { scene: Scene; children: ComponentChildren }) {
  useState(() => scenes.push(scene));
  return <>{children}</>;
}

const CAMERAS: { name: string; scene: Scene }[] = [
  { name: 'Camera, code found', scene: 'label' }, { name: 'Camera, hold still', scene: 'covered' }, { name: 'Camera, not allowed', scene: 'refused' },
];

export const Scanning = () => (
  <>
    <Block name="Scan or type"><ScanPanel label="Code or name" onCode={nothing} /></Block>
    <Block name="Scan or type, waiting"><ScanPanel label="Code or name" paused onCode={nothing} /></Block>
    {CAMERAS.map(({ name, scene }) => <Block key={name} name={name}><On scene={scene}><Camera report={nothing} onClose={nothing} /></On></Block>)}
    <Block name="Find a place"><ThingPicker label="Code or name of the place" camera places onPick={nothing} /></Block>
    <Block name="Find a thing"><ThingPicker label="Code or name" clearable onPick={nothing} /></Block>
  </>
);
