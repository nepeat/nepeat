import { createCanvas } from '@napi-rs/canvas';
import { encode } from 'uqr';

export function uniFiLabel(qr: boolean) {
  const canvas = createCanvas(1000, 720);
  const pen = canvas.getContext('2d');
  pen.fillStyle = 'white';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.fillStyle = 'black';
  pen.font = '44px sans-serif';
  pen.fillText('M/N: U7-Pro-Wall', 100, 100);
  pen.fillText('Ubiquiti Inc.', 100, 180);
  pen.fillText('245A4C123 456', 100, 275);
  pen.fillText('aBcD12', 100, 355);
  if (qr) encode('245A4C123456-aBcD12').data.forEach((row, y) => row.forEach((black, x) => {
    if (black) pen.fillRect(550 + x * 10, 240 + y * 10, 10, 10);
  }));
  return canvas.encode('jpeg', 90);
}
