import type { IncomingMessage, ServerResponse } from 'node:http';

export class FaceGenerateError extends Error {
  status: number;
  constructor(status: number, message: string);
}
type Format = '4r' | '4r_portrait' | '4r_landscape' | 'original';
export function faceServer(
  baseUrl: string,
  token?: string,
  fetcher?: typeof fetch,
): {
  faces(date?: string): Promise<{ id: string; url: string }[]>;
  face(path: string): Promise<Response>;
  faceDays(): Promise<{ date: string; count: number }[]>;
  clearFaces(date?: string): Promise<number>;
  streamStatus(): Promise<{ running: boolean; source: string; preset: string; fps: number; frames_processed: number; error: string | null; faces_count: number }>;
  streamStart(source: string, preset?: string): Promise<unknown>;
  streamStop(): Promise<unknown>;
  backgrounds(): Promise<{ id: string; category: string; url: string }[]>;
  background(name: string): Promise<Response>;
  scene(image: Uint8Array, type: string): Promise<string>;
  generate(options: { faces?: string[]; image?: Uint8Array; type?: string; background: string; format?: Format }): Promise<{ png: Buffer; faces: number; elapsedMs: number | undefined }>;
};
export function decodeImage(value: unknown): { type: string; image: Buffer } | null;
export function faceGenerateHandler(env?: Record<string, string | undefined>, fetcher?: typeof fetch): (req: IncomingMessage, res: ServerResponse) => boolean;
