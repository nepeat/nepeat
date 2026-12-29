export const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

export const isEnter = (event: KeyboardEvent) => event.key === 'Enter' && !event.isComposing && event.keyCode !== 229;
