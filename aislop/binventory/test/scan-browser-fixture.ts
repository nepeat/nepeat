import type { Browser, Page } from 'playwright-core';
import { serveBrowserApp } from './browser-app.js';

const WATCH_CAMERA = `
  const tracks = [];
  const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  window.camera = { asked: 0, live: () => tracks.filter((track) => track.readyState === 'live').length };
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    camera.asked++;
    const stream = await getUserMedia(constraints);
    tracks.push(...stream.getTracks());
    return stream;
  };`;

export const fakeCamera = '--use-fake-device-for-media-stream';

export async function serveScanApp(site: string) {
  const app = await serveBrowserApp(site);
  try {
    const shelf = await app.running.add({ type: 'location', name: 'Shelf' });
    const bin = await app.running.add({ type: 'bin', name: 'Tote', parent: shelf.code });
    return { ...app, shelf, bin };
  } catch (error) {
    await app.close();
    throw error;
  }
}

export async function visitScanner(page: Page, path: string) {
  await page.goto(path);
  await page.getByRole('button', { name: 'Open camera' }).waitFor();
}

export async function openScanner(browser: Browser, address: string, path: string) {
  const page = await browser.newPage({ baseURL: address, viewport: { width: 390, height: 844 } });
  const requests: string[] = [];
  try {
    page.on('request', (request) => requests.push(new URL(request.url()).pathname));
    await page.addInitScript({ content: WATCH_CAMERA });
    await visitScanner(page, path);
    return { page, decoderRequests: () => requests.filter((each) => /zxing|worker/.test(each)) };
  } catch (error) {
    await page.close();
    throw error;
  }
}
