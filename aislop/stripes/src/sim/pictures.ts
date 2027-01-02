/** What the simulated scanner takes: a label with a barcode on a table, drawn when asked for. */
import { encode128, widths128 } from '../barcode/code128.js';

export interface View {
  width: number;
  height: number;
  subject: string;
  /** The illumination is on. */
  light: boolean;
  aim: boolean;
  grey?: boolean;
}

export async function photograph({ width, height, subject, light, aim, grey = false }: View): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(width, height);
  const draw = canvas.getContext('2d', { willReadFrequently: true })!;
  const unit = width / 320;

  draw.fillStyle = '#8a6440';
  draw.fillRect(0, 0, width, height);
  draw.fillStyle = '#6f4d2f';
  for (let y = 7 * unit; y < height; y += 23 * unit) draw.fillRect(0, y + Math.sin(y) * 5 * unit, width, 2 * unit);

  draw.save();
  draw.translate(width / 2, height / 2);
  draw.rotate(-0.07);
  draw.fillStyle = '#f4f2ea';
  draw.fillRect(-120 * unit, -62 * unit, 240 * unit, 124 * unit);
  const text = subject.replace(/[^ -~]/g, '').slice(0, 16) || 'STRIPES';
  const bars = widths128(encode128(text));
  const module = 210 * unit / bars.reduce((sum, one) => sum + one, 0);
  let x = -105 * unit;
  draw.fillStyle = '#141414';
  bars.forEach((one, index) => {
    if (index % 2 === 0) draw.fillRect(x, -46 * unit, one * module, 76 * unit);
    x += one * module;
  });
  draw.font = `${14 * unit}px monospace`;
  draw.textAlign = 'center';
  draw.fillText(text, 0, 50 * unit);
  draw.restore();

  const image = draw.getImageData(0, 0, width, height);
  const bright = light ? 1 : 0.4;
  for (let at = 0; at < image.data.length; at += 4) {
    const noise = (Math.random() - 0.5) * (light ? 18 : 34);
    for (let channel = 0; channel < 3; channel++) image.data[at + channel] = image.data[at + channel]! * bright + noise;
  }
  if (grey) for (let at = 0; at < image.data.length; at += 4) image.data.fill((image.data[at]! + image.data[at + 1]! + image.data[at + 2]!) / 3, at, at + 3);
  draw.putImageData(image, 0, 0);

  if (aim) {
    draw.fillStyle = '#ff2a1a';
    for (let step = -6; step <= 6; step++) draw.fillRect(width / 2 + step * 12 * unit, height / 2, 4 * unit, 2 * unit);
    draw.beginPath();
    draw.arc(width / 2, height / 2, 4 * unit, 0, 2 * Math.PI);
    draw.fill();
  }
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  return new Uint8Array(await blob.arrayBuffer());
}
