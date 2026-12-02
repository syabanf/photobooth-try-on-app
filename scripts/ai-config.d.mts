export type AiQuality = 'low' | 'medium' | 'high';

export interface AiConfigView {
  source: 'saved' | 'env' | null;
  model: string;
  quality: AiQuality;
  updatedAt: number | null;
  updatedBy: string | null;
  hasKey: boolean;
  keyHint: string;
}

export const QUALITIES: AiQuality[];
export const DEFAULT_MODEL: string;
export function readAiConfig(dataDir: string): Omit<AiConfigView, 'hasKey' | 'keyHint'> & { apiKey: string };
export function aiConfigView(dataDir: string): AiConfigView;
export function writeAiConfig(dataDir: string, change: { apiKey?: string | null; model?: string; quality?: string }, by: string): Promise<AiConfigView>;
