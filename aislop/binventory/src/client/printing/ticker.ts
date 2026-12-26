addEventListener('message', ({ data: { id, milliseconds } }: MessageEvent<{ id: number; milliseconds: number }>) => {
  setTimeout(() => postMessage(id), milliseconds);
});
