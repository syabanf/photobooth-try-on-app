import type { IncomingMessage, ServerResponse } from 'node:http';

export class FaceGenerateError extends Error {
  status: number;
  constructor(status: number, message: string);
}
type Format = '4r_landscape' | '4r_portrait' | '4r_auto';
type SelfieMode = 'pindah_tempat' | 'tempat_retouch' | 'retouch';
export function faceServer(
  baseUrl: string,
  token?: string,
  fetcher?: typeof fetch,
): {
  faces(date?: string): Promise<{ id: string; url: string }[]>;
  face(path: string): Promise<Response>;
  faceDays(): Promise<{ date: string; count: number }[]>;
  clearFaces(date?: string): Promise<number>;
  health(): Promise<{ status: string; providers?: string[]; gpu_available?: boolean }>;
  streamStatus(): Promise<{ running: boolean; source: string; preset: string; fps: number; frames_processed: number; error: string | null; faces_count: number }>;
  streamStart(source: string, preset?: string): Promise<unknown>;
  streamStop(): Promise<unknown>;
  backgrounds(): Promise<{ id: string; category: string; url: string }[]>;
  background(name: string): Promise<Response>;
  scene(image: Uint8Array, type: string): Promise<string>;
  generate(options: { faces?: string[]; image?: Uint8Array; type?: string; background: string; format?: Format; selfie?: { mode: SelfieMode; notes: string } }): Promise<{ png: Buffer; faces: number; elapsedMs: number | undefined }>;
};
export function decodeImage(value: unknown): { type: string; image: Buffer } | null;
type Env = Record<string, string | undefined>;
export function configuredServer(dataDir: string, env?: Env, fetcher?: typeof fetch): ReturnType<typeof faceServer> | null;
export function keepStreamRunning(dataDir: string, every?: number, env?: Env, fetcher?: typeof fetch): () => void;
export function faceGenerateHandler(dataDir: string, env?: Env, fetcher?: typeof fetch): (req: IncomingMessage, res: ServerResponse) => boolean;
