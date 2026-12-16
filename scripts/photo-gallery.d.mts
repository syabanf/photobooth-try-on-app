import type { IncomingMessage, ServerResponse } from 'node:http';

/** One published gallery and what guests did with it. `at` is when the booth published it. */
export interface GalleryStat {
  at: number;
  boothId: string;
  aiPlace: string;
  kinds: string[];
  opens: number;
  downloads: number;
  shares: number;
  contacts: number;
}

/** A guest who left an email and agreed to receive promos. */
export interface GalleryContact {
  at: number;
  email: string;
  boothId: string;
}

export function localAddress(): string;
export function photoGallery(options: { data: string; publicOrigin: string; headers?: Record<string, string> }): (req: IncomingMessage, res: ServerResponse) => Promise<boolean>;
export function galleryStats(data: string): {
  read(): Promise<Record<string, GalleryStat>>;
  published(token: string, entry: Pick<GalleryStat, 'at' | 'boothId' | 'aiPlace' | 'kinds'>): Promise<void>;
  count(token: string, field: 'opens' | 'downloads' | 'shares'): Promise<void>;
  contact(token: string, email: string): Promise<void>;
};
export function galleryContacts(data: string): Promise<GalleryContact[]>;
export function clearGalleries(data: string, before?: number): Promise<number>;
