export interface AiConfigView {
  url: string;
  source: 'saved' | 'env' | null;
  updatedAt: number | null;
  updatedBy: string | null;
  hasToken: boolean;
}

type Env = Record<string, string | undefined>;
export function readAiConfig(dataDir: string, env?: Env): Omit<AiConfigView, 'hasToken'> & { token: string };
export function aiConfigView(dataDir: string, env?: Env): AiConfigView;
export function writeAiConfig(dataDir: string, change: { url: string; token?: string }, by: string): Promise<AiConfigView>;

export interface SavedStream {
  source: string;
  preset: string;
}
export function savedStream(dataDir: string): SavedStream | null;
export function writeStream(dataDir: string, stream: SavedStream | null): Promise<void>;
