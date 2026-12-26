import { buffer } from 'node:stream/consumers';
import { removeLabelFont, saveLabelFont } from './label-font.js';
import { openFiles } from './open.js';
import { readStorageSettings } from './settings.js';

const store = openFiles(readStorageSettings(process.env).files);
if (process.argv[2] === 'remove') {
  await removeLabelFont(store);
  console.log('The label font was removed');
} else {
  const font = await buffer(process.stdin);
  await saveLabelFont(store, new Uint8Array(font));
  console.log(`The label font was saved, ${font.length} bytes`);
}
