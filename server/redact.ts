// What the screens that run without sign-in (the queue TV, the customer screen, the kiosk) may
// read and write. They get every record, since a list they write must hold every id, but with the
// secrets taken out: staff PIN hashes and contacts, guests' phone numbers and emails, message
// bodies, the links to guests' photo pages. Face photos reach only the kiosk, which shows a
// ticket's party. When the kiosk writes a record back, the fields it never saw come back from the
// saved copy.

import type { KeyWrite } from '../src/account/backend';
import { parseKey } from './authorize';

export type Display = 'queue' | 'customer' | 'kiosk';
export const DISPLAYS: readonly Display[] = ['queue', 'customer', 'kiosk'];

/** Staff fields a screen needs: who is who, never how they sign in or how to reach them. */
const STAFF_KEPT = ['id', 'name', 'role', 'branchIds', 'onDuty', 'active'];

/** Record fields each screen goes without. */
function hidden(field: string, display: Display): string[] {
  if (field === 'tickets') return ['phone', 'email'];
  if (field === 'orders') return ['customerEmail'];
  if (field === 'notifications') return ['to', 'body'];
  // A session's token opens the guest's photo page, so no screen sees it.
  if (field === 'sessions') return ['email', 'token', 'deliveryUrl'];
  if (field === 'faces' && display !== 'kiosk') return ['image', 'name'];
  return [];
}

const blank = (record: Record<string, unknown>, fields: string[]) => {
  const copy = { ...record };
  for (const field of fields) if (field in copy) copy[field] = '';
  return copy;
};

/** One key as a screen sees it. */
export function redact(prefix: string, [key, value]: KeyWrite, display: Display): KeyWrite {
  if (value === null) return [key, value];
  const parsed = parseKey(prefix, key);
  if (parsed?.type === 'doc') {
    const doc = JSON.parse(value) as { staff?: Record<string, unknown>[] };
    const staff = (doc.staff ?? []).map((person) => Object.fromEntries(STAFF_KEPT.filter((field) => field in person).map((field) => [field, person[field]])));
    return [key, JSON.stringify({ ...doc, staff })];
  }
  if (parsed?.type === 'record') {
    const fields = hidden(parsed.field, display);
    return fields.length ? [key, JSON.stringify(blank(JSON.parse(value) as Record<string, unknown>, fields))] : [key, value];
  }
  return [key, value];
}

/** A kiosk's write with the fields it never saw put back from the saved copy. */
export function restore(prefix: string, [key, value]: KeyWrite, before: string | null): KeyWrite {
  if (value === null || before === null) return [key, value];
  const parsed = parseKey(prefix, key);
  if (parsed?.type === 'doc') {
    // The kiosk cannot change the team, so the saved staff list stands as it is.
    return [key, JSON.stringify({ ...(JSON.parse(value) as object), staff: (JSON.parse(before) as { staff?: unknown }).staff })];
  }
  if (parsed?.type === 'record') {
    const fields = hidden(parsed.field, 'kiosk');
    if (!fields.length) return [key, value];
    const now = JSON.parse(value) as Record<string, unknown>;
    const old = JSON.parse(before) as Record<string, unknown>;
    for (const field of fields) if (field in old) now[field] = old[field];
    return [key, JSON.stringify(now)];
  }
  return [key, value];
}
