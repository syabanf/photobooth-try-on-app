import type { IncomingMessage, ServerResponse } from 'node:http';

export function editPrompt(options: { mode: 'background' | 'retouch' | 'both' | 'makkah' | 'preset'; background: string; note: string; withReference: boolean }): string;
export function sizeFor(model: string, width: number, height: number): string;
export function aiEditHandler(dataDir: string): (req: IncomingMessage, res: ServerResponse) => boolean;
