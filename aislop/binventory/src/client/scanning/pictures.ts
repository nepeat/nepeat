import type { Picture } from './types.js';

const LONGEST_FRAME_SIDE = 1280;
const LONGEST_PHOTO_SIDE = 3000;
const MAX_CANVAS_PIXELS = 16_000_000;

interface Area {
  left: number;
  top: number;
  width: number;
  height: number;
}

function draw(source: CanvasImageSource, area: Area, longest: number, canvas: HTMLCanvasElement): Picture {
  const scale = Math.min(
    1, longest / Math.max(area.width, area.height), Math.sqrt(MAX_CANVAS_PIXELS / (area.width * area.height)),
  );
  canvas.width = Math.round(area.width * scale);
  canvas.height = Math.round(area.height * scale);
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  // What is see-through would count as black.
  context.fillStyle = 'white';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, area.left, area.top, area.width, area.height, 0, 0, canvas.width, canvas.height);
  const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
  return { data, width, height };
}

/** The part of the camera picture that is on the screen. The rest is cut off by the shape of the video box. */
export function visibleArea(video: {
  videoWidth: number;
  videoHeight: number;
  clientWidth: number;
  clientHeight: number;
}): Area {
  const { videoWidth, videoHeight, clientWidth, clientHeight } = video;
  const scale = Math.max(clientWidth / videoWidth, clientHeight / videoHeight);
  const width = Math.min(videoWidth, Math.round(clientWidth / scale));
  const height = Math.min(videoHeight, Math.round(clientHeight / scale));
  return { left: Math.floor((videoWidth - width) / 2), top: Math.floor((videoHeight - height) / 2), width, height };
}

export function grabFrame(video: HTMLVideoElement, canvas: HTMLCanvasElement): Picture | null {
  if (!video.videoWidth || !video.clientWidth || video.paused) return null;
  return draw(video, visibleArea(video), LONGEST_FRAME_SIDE, canvas);
}

export async function openPhoto(photo: Blob, longest = LONGEST_PHOTO_SIDE): Promise<Picture> {
  const image = await createImageBitmap(photo);
  try {
    const area = { left: 0, top: 0, width: image.width, height: image.height };
    return draw(image, area, longest, document.createElement('canvas'));
  } finally {
    image.close();
  }
}
