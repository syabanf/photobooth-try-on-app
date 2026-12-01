// The account layer when Dusun Bambu runs its booth server: every call goes to /api/account and
// runs the same rules (src/account/backend.ts) over Postgres. The session is an httpOnly cookie,
// so a script on the page never sees it. PIN checks and role changes go to their own endpoints.

import type { AccountBackend } from './backend';
import { AccountError } from './model';

/** Throws what the server said, as the error the screens already show next to a field. */
export async function call<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: init.body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      credentials: 'same-origin',
    });
  } catch {
    throw new AccountError('Tidak tersambung ke server booth. Periksa jaringan lalu coba lagi.');
  }
  const body = (await response.json().catch(() => ({}))) as { error?: string; field?: string | null };
  if (!response.ok) throw Object.assign(new AccountError(body.error ?? `Server menjawab ${response.status}.`, body.field ?? undefined), { status: response.status });
  return body as T;
}

const rpc =
  (method: string) =>
  (...args: unknown[]) =>
    call(`/api/account/${method}`, { body: { args } });

/** True when this page is served by the booth server with its database. */
export async function hasServer(): Promise<boolean> {
  try {
    return (await fetch('/api/server', { credentials: 'same-origin' })).ok;
  } catch {
    return false;
  }
}

export function createServerBackend(): AccountBackend {
  const methods = ['session', 'current', 'business', 'needsOwner', 'setupOwner', 'signIn', 'signOut', 'changePassword', 'members', 'invite', 'resetAccess', 'setPassword', 'setAccess', 'inviteFor', 'acceptInvite', 'confirmMember', 'signInLog', 'sites', 'saveLocation', 'deleteLocation', 'savePoint', 'deletePoint'] as const;
  const backend = Object.fromEntries(methods.map((method) => [method, rpc(method)])) as unknown as AccountBackend;
  return {
    ...backend,
    me: () => call('/api/me'),
    switchActor: async (staffId, pin) => void (await call('/api/session/actor', { body: { staffId, pin } })),
    approve: (pin) => call('/api/approvals', { body: { pin } }),
    saveRole: async (role, permissions) => (await call<{ overrides: never }>(`/api/roles/${role}`, { method: 'PUT', body: { permissions } })).overrides,
    resetRole: async (role) => (await call<{ overrides: never }>(`/api/roles/${role}`, { method: 'DELETE' })).overrides,
  };
}
