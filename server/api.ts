// The booth server's API for Dusun Bambu: sign-in and team access, the business records with their
// permission check, live changes to every device, PIN take-over and approvals, roles, and pictures.
// Every request after sign-in carries the httpOnly session cookie; the server, never the page,
// decides who is acting and what they may do.

import { randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { join } from 'node:path';
import { createLocalBackend, type KeyWrite } from '../src/account/backend';
import { AccountError } from '../src/account/model';
import { checkPin, findApprover, PERMISSIONS, permissionsOf, ROLES, setRoleOverrides, type Permission } from '../src/ops/access';
import type { Branding, Role, Staff, Ticket } from '../src/ops/model';
import { aheadOf, checkIn } from '../src/ops/queue';
import { AccountTables } from './account-tables';
import { authorize, type Actor } from './authorize';
import { DISPLAYS, redact, restore, type Display } from './redact';
import type { Db } from './db';
import { RecordStore } from './records';
// A plain Node module; types in scripts/ai-config.d.mts.
import { aiConfigView, writeAiConfig, writeStream } from '../scripts/ai-config.mjs';
import { fromBoothNetwork, sameSite } from '../scripts/booth-only.mjs';
import { configuredServer, FaceGenerateError } from '../scripts/face-generate.mjs';
import { clearGalleries, galleryContacts, galleryStats, type GalleryStat } from '../scripts/photo-gallery.mjs';
import { createMidtrans, validServerKey, validSignatureKey, type PaymentGateway } from './midtrans';
import { createRemoteGateway } from './payment-remote';
import { createPrintDriver, findPrinter, type PrintDriver } from './printer';

const COOKIE = 'booth_session';
const SESSION_DAYS = 30;
const PIN_TRIES = 5;
const PIN_PAUSE_MS = 5 * 60_000;
const APPROVAL_MS = 60_000;
const MAX_BODY = 16 * 1024 * 1024;
const MAX_BLOB = 15 * 1024 * 1024;

/** Account methods anyone may call, signed in or not; the account rules check the rest themselves. */
const OPEN = new Set(['session', 'current', 'business', 'needsOwner', 'setupOwner', 'signIn', 'signOut', 'inviteFor', 'acceptInvite', 'confirmMember', 'changePassword', 'members', 'sites']);
/** Account methods that also need a permission of the person acting. */
const GUARDED: Record<string, Permission> = {
  invite: 'staff.manage',
  resetAccess: 'staff.manage',
  setPassword: 'staff.manage',
  setAccess: 'staff.manage',
  signInLog: 'staff.manage',
  saveLocation: 'settings.manage',
  deleteLocation: 'settings.manage',
  savePoint: 'settings.manage',
  deletePoint: 'settings.manage',
};

interface Session {
  token: string;
  userId: string;
  actorId: string;
  expires: number;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

/** One lock per area, so two saves never interleave. */
function serial() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>): Promise<T> => {
    const run = tail.then(work, work);
    tail = run.catch(() => undefined);
    return run;
  };
}

async function readBody(req: IncomingMessage, limit = MAX_BODY): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'Terlalu besar.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function json<T>(req: IncomingMessage): Promise<T> {
  const text = (await readBody(req)).toString('utf8') || '{}';
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HttpError(400, 'Isi permintaan bukan JSON yang sah.');
  }
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

/** The ?from= and ?to= of a report, in milliseconds; everything up to now without them. */
const span = (url: URL) => ({ from: Number(url.searchParams.get('from')) || 0, to: Number(url.searchParams.get('to')) || Date.now() });

function cookieOf(req: IncomingMessage): string | null {
  const match = /(?:^|;\s*)booth_session=([a-f0-9]{64})/.exec(req.headers.cookie ?? '');
  return match ? match[1] : null;
}

export interface Api {
  handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean>;
  close(): void;
}

export async function createApi(db: Db, dataDir: string, version: string, printDriver: PrintDriver = createPrintDriver()): Promise<Api> {
  const accountLock = serial();
  const recordLock = serial();
  const sessions = new Map<string, Session>();
  const approvals = new Map<string, { approverId: string; until: number }>();
  /** Open event streams, and the screen each belongs to; null for a signed-in person. */
  const streams = new Map<ServerResponse, Display | null>();
  let records: RecordStore | null = null;
  // With a cloud payment service the booth keeps no Midtrans key (server/payment-service.ts).
  const midtrans: PaymentGateway = process.env.PAYMENT_SERVICE_URL
    ? createRemoteGateway(process.env.PAYMENT_SERVICE_URL, process.env.PAYMENT_SERVICE_TOKEN ?? '')
    : createMidtrans(dataDir);

  const roleOf = (userId: string) => records?.staff().find((person) => person.id === userId)?.role ?? (userId.startsWith('owner-') ? 'owner' : 'operator');
  const tables = await AccountTables.load(db, roleOf);
  const workspaceId = async () => (await db.query('select id from workspace limit 1')).rows[0]?.id as string | undefined;
  const loadRecords = async () => {
    const id = await workspaceId();
    if (!id || records?.prefix === `vto:ops:${id}`) return;
    records = await RecordStore.load(db, id);
    records.onChange((change) => {
      const line = `event: change\ndata: ${JSON.stringify(change)}\n\n`;
      for (const [stream, display] of streams) {
        stream.write(display ? `event: change\ndata: ${JSON.stringify({ ...change, writes: change.writes.map((write) => redact(records!.prefix, write, display)) })}\n\n` : line);
      }
    });
  };
  await loadRecords();

  // Roles: the defaults ship with the app, and the owner's changes live in role_permissions.
  async function loadRoles(): Promise<Partial<Record<Role, Permission[]>>> {
    const rows = (await db.query('select role_id, permission from role_permissions')).rows;
    if (rows.length === 0) {
      await db.tx(async (query) => {
        for (const [role, entry] of Object.entries(ROLES)) {
          await query('insert into roles (id, label, detail) values ($1, $2, $3) on conflict (id) do nothing', [role, entry.label, entry.detail]);
          for (const permission of entry.can) await query('insert into role_permissions (role_id, permission) values ($1, $2) on conflict do nothing', [role, permission]);
        }
      });
      return loadRoles();
    }
    const byRole: Partial<Record<Role, Permission[]>> = {};
    for (const row of rows) (byRole[row.role_id as Role] ??= []).push(row.permission as Permission);
    const overrides = Object.fromEntries(Object.entries(byRole).filter(([role]) => role !== 'owner')) as Partial<Record<Role, Permission[]>>;
    setRoleOverrides(overrides);
    return overrides;
  }
  let overrides = await loadRoles();

  async function sessionOf(req: IncomingMessage): Promise<Session | null> {
    const token = cookieOf(req);
    if (!token) return null;
    let session = sessions.get(token);
    if (!session) {
      const row = (await db.query('select user_id, actor_id, extract(epoch from expires_at) * 1000 as expires from sessions where token = $1', [token])).rows[0];
      if (!row) return null;
      session = { token, userId: row.user_id, actorId: row.actor_id, expires: Number(row.expires) };
      sessions.set(token, session);
    }
    if (session.expires < Date.now()) {
      sessions.delete(token);
      await db.query('delete from sessions where token = $1', [token]);
      return null;
    }
    return session;
  }

  function actorOf(session: Session): Actor & { staff: Staff | null } {
    const staff = (records?.staff().find((person) => person.id === session.actorId) as Staff | undefined) ?? null;
    const role = (staff?.active === false ? null : (staff?.role ?? (session.actorId.startsWith('owner-') ? 'owner' : null))) as Role | null;
    return { id: session.actorId, staff, permissions: new Set(role ? permissionsOf(role) : []) };
  }

  async function signedIn(req: IncomingMessage): Promise<Session> {
    const session = await sessionOf(req);
    if (!session) throw new HttpError(401, 'Masuk lagi untuk melanjutkan.');
    return session;
  }

  function demand(session: Session, permission: Permission): void {
    if (!actorOf(session).permissions.has(permission)) throw new HttpError(403, 'Anda tidak punya izin untuk ini.');
  }

  /** The account rules, run for one request over the tables, with this request's session. */
  async function account(req: IncomingMessage, res: ServerResponse, method: string, args: unknown[]): Promise<unknown> {
    const session = await sessionOf(req);
    if (!OPEN.has(method) && !GUARDED[method]) throw new HttpError(404, 'Tidak ada.');
    if (GUARDED[method]) demand(session ?? (await signedIn(req)), GUARDED[method]);
    const id = await workspaceId();
    const box: { current: { accountId: string; userId: string } | null; opened?: { accountId: string; userId: string }; closed?: boolean } = { current: session && id ? { accountId: id, userId: session.userId } : null };
    const backend = createLocalBackend(tables.store(box), Date.now, req.headers['user-agent'] ?? '') as unknown as Record<string, (...input: unknown[]) => Promise<unknown>>;
    const result = await accountLock(async () => {
      const value = await backend[method](...args);
      await tables.flush();
      return value;
    });
    if (box.opened) {
      const token = randomBytes(32).toString('hex');
      const expires = Date.now() + SESSION_DAYS * 86_400_000;
      await db.query('insert into sessions (token, user_id, actor_id, expires_at) values ($1, $2, $2, to_timestamp($3 / 1000.0))', [token, box.opened.userId, expires]);
      sessions.set(token, { token, userId: box.opened.userId, actorId: box.opened.userId, expires });
      res.setHeader('Set-Cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86_400}`);
      await loadRecords();
    }
    if (box.closed && session) {
      sessions.delete(session.token);
      await db.query('delete from sessions where token = $1', [session.token]);
      res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
    }
    return result ?? null;
  }

  /** Counts a wrong PIN on this device; throws once it has to wait. */
  async function pinCheck<T>(device: string, check: () => Promise<T | null>): Promise<T> {
    const row = (await db.query('select misses, paused_until from pin_attempts where device = $1', [device])).rows[0];
    const wait = Number(row?.paused_until ?? 0) - Date.now();
    if (wait > 0) throw new HttpError(429, `Terlalu banyak PIN salah di perangkat ini. Coba lagi dalam ${Math.ceil(wait / 60_000)} menit.`);
    const result = await check();
    if (result) {
      await db.query('delete from pin_attempts where device = $1', [device]);
      return result;
    }
    const misses = Number(row?.misses ?? 0) + 1;
    const paused = misses >= PIN_TRIES;
    await db.query('insert into pin_attempts (device, misses, paused_until) values ($1, $2, $3) on conflict (device) do update set misses = excluded.misses, paused_until = excluded.paused_until', [device, paused ? 0 : misses, paused ? Date.now() + PIN_PAUSE_MS : 0]);
    throw new HttpError(403, paused ? `PIN salah ${PIN_TRIES} kali. Isian PIN di perangkat ini dijeda ${PIN_PAUSE_MS / 60_000} menit.` : 'PIN salah.');
  }

  /**
   * The screen a request without a session comes from: the queue TV, the customer screen or the
   * kiosk, named in its link. They run with no sign-in and see the records with secrets taken out.
   */
  async function displayOf(req: IncomingMessage, url: URL): Promise<Display | null> {
    if (await sessionOf(req)) return null;
    const display = url.searchParams.get('display') as Display;
    if (!DISPLAYS.includes(display)) throw new HttpError(401, 'Masuk lagi untuk melanjutkan.');
    return display;
  }

  /** Saves a change from a signed-in person, or from the kiosk, which acts for nobody and may only sell at its booth. */
  async function saveRecords(req: IncomingMessage, url: URL): Promise<unknown> {
    const session = await sessionOf(req);
    if (!session && url.searchParams.get('display') !== 'kiosk') throw new HttpError(401, 'Masuk lagi untuk melanjutkan.');
    const actor: Actor = session ? actorOf(session) : { id: null, permissions: new Set() };
    const body = await json<{ base: string | null; writes: KeyWrite[]; approval?: string; origin?: string }>(req);
    if (!records) throw new HttpError(409, 'Atur pemilik dulu.');
    if (!Array.isArray(body.writes)) throw new HttpError(400, 'Perubahan tanpa isi.');
    const store = records;
    return recordLock(async () => {
      if (store.rev !== body.base) throw new HttpError(409, 'Data berubah di perangkat lain. Ulangi langkah ini.', { rev: store.rev });
      if (!body.writes.some(([key]) => key === `${store.prefix}:rev`)) throw new HttpError(400, 'Perubahan tanpa revisi.');
      // The kiosk never saw the secrets, so what it sends back gets them from the saved copy.
      const writes = session ? body.writes : body.writes.map((write) => restore(store.prefix, write, store.keys.get(write[0]) ?? null));
      const ticket = body.approval ? approvals.get(body.approval) : undefined;
      const approval = ticket && ticket.until > Date.now() ? { approverId: ticket.approverId } : null;
      const reason = authorize({ prefix: store.prefix, writes, before: (key) => store.keys.get(key) ?? null, actor, approval, voucher: (code) => store.voucher(code) });
      if (reason) throw new HttpError(403, reason);
      if (body.approval) approvals.delete(body.approval);
      const staffBefore = JSON.stringify(store.staff());
      await store.apply(writes, session?.actorId ?? 'kiosk', body.origin ?? '');
      if (JSON.stringify(store.staff()) !== staffBefore) {
        for (const person of store.staff()) tables.syncRole(person.id);
        await tables.flush();
      }
      return { rev: store.rev };
    });
  }

  /**
   * A guest's own ticket, opened from the QR on it with no sign-in. The token in the link is the
   * ticket's random id, so only the person holding the ticket can read or check it in.
   */
  async function guestTicket(token: string, method: string): Promise<unknown> {
    const store = records;
    const key = store && `${store.prefix}:rec:tickets:${token}`;
    const read = () => {
      const raw = store && key ? store.keys.get(key) : undefined;
      if (!raw) throw new HttpError(404, 'Tiket tidak ditemukan. Minta bantuan kasir.');
      return JSON.parse(raw) as Ticket;
    };
    if (method === 'POST') {
      await recordLock(async () => {
        const ticket = read();
        if (ticket.checkedIn) return;
        let updated: Ticket;
        try {
          [updated] = checkIn([ticket], token);
        } catch (error) {
          throw new HttpError(409, (error as Error).message);
        }
        await store!.apply([[key!, JSON.stringify(updated)], [`${store!.prefix}:rev`, randomUUID()]], 'tamu', 'guest');
      });
    }
    const ticket = read();
    const booth = ticket.calledBoothId ? ((await db.query('select name from points where id = $1', [ticket.calledBoothId])).rows[0]?.name as string | undefined) : undefined;
    const branding = (store!.document().branding ?? {}) as Partial<Branding>;
    return {
      number: ticket.number,
      status: ticket.status,
      checkedIn: ticket.checkedIn,
      ahead: aheadOf(store!.list<Ticket>('tickets'), ticket.id),
      booth: booth ?? null,
      brand: { name: branding.brandName ?? '', accent: branding.accent ?? '', ink: branding.ink ?? '', background: branding.background ?? '', logo: branding.logo ?? '' },
    };
  }

  async function saveBlob(req: IncomingMessage, session: Session): Promise<unknown> {
    const bytes = await readBody(req, MAX_BLOB);
    const type = String(req.headers['content-type'] ?? 'application/octet-stream');
    if (!/^(image|video)\//.test(type)) throw new HttpError(415, 'Hanya gambar atau video.');
    const id = randomBytes(16).toString('hex');
    mkdirSync(join(dataDir, 'blobs'), { recursive: true });
    await writeFile(join(dataDir, 'blobs', id), bytes, { mode: 0o600 });
    await db.query('insert into blobs (id, type, size, created_by) values ($1, $2, $3, $4)', [id, type, bytes.length, session.actorId]);
    return { id };
  }

  /** Asks the local AI server whether it answers, and on what hardware, without generating anything. */
  async function testAiServer(): Promise<{ ok: boolean; message: string; gpu: boolean; backgrounds: number; faces: number }> {
    const server = configuredServer(dataDir);
    if (!server) return { ok: false, message: 'Alamat server AI belum diisi.', gpu: false, backgrounds: 0, faces: 0 };
    try {
      const [health, backgrounds, status] = await Promise.all([server.health(), server.backgrounds(), server.streamStatus()]);
      const gpu = Boolean(health.gpu_available);
      return { ok: true, message: gpu ? 'Server AI menjawab dan memakai GPU.' : 'Server AI menjawab, tapi tanpa GPU: foto akan lama.', gpu, backgrounds: backgrounds.length, faces: status.faces_count };
    } catch (error) {
      return { ok: false, message: error instanceof FaceGenerateError ? error.message : 'Server AI tidak menjawab.', gpu: false, backgrounds: 0, faces: 0 };
    }
  }

  /** The configured face server, or a 503 that says where to set it. */
  function aiServer() {
    const server = configuredServer(dataDir);
    if (!server) throw new HttpError(503, 'Server AI belum diatur: isi alamatnya di Data wajah CCTV.');
    return server;
  }

  /** One picture to the booth printer a record names: ?serial=&queue=&w=&h=&copies=&cut=1, the image as the body. */
  async function printJob(req: IncomingMessage, url: URL): Promise<{ job: string; queue: string }> {
    const query = url.searchParams;
    const widthMm = Number(query.get('w'));
    const heightMm = Number(query.get('h'));
    const copies = Number(query.get('copies') ?? 1);
    if (!(widthMm > 0 && heightMm > 0 && Number.isInteger(copies) && copies >= 1 && copies <= 20)) throw new HttpError(400, 'Ukuran atau jumlah cetak tidak sah.');
    const type = req.headers['content-type'] ?? '';
    const extension = type === 'image/png' ? 'png' : type === 'image/jpeg' ? 'jpg' : null;
    if (!extension) throw new HttpError(415, 'Kirim gambar PNG atau JPEG.');
    const target = findPrinter(await printDriver.list(), { serial: query.get('serial') ?? '', queue: query.get('queue') ?? '' });
    if (!target) throw new HttpError(404, `Printer ${query.get('serial') || query.get('queue')} tidak terpasang di komputer booth.`);
    if (target.state === 'stopped') throw new HttpError(409, `${target.queue}: ${target.problem || 'berhenti'}.`);
    const file = join(tmpdir(), `booth-print-${randomUUID()}.${extension}`);
    await writeFile(file, await readBody(req, 40 * 1024 * 1024));
    try {
      return { job: await printDriver.print(target.queue, file, { widthMm, heightMm, copies, cut: query.get('cut') === '1' }), queue: target.queue };
    } catch (error) {
      throw new HttpError(502, `Printer menolak cetakan: ${(error as Error).message}`);
    } finally {
      await rm(file, { force: true });
    }
  }

  async function route(req: IncomingMessage, res: ServerResponse, url: URL): Promise<unknown> {
    const path = url.pathname;
    const method = req.method ?? 'GET';
    const rpc = /^\/api\/account\/([a-zA-Z]+)$/.exec(path);
    if (rpc && method === 'POST') return account(req, res, rpc[1], (await json<{ args?: unknown[] }>(req)).args ?? []);

    if (path === '/api/server' && method === 'GET') return { version };

    const guest = /^\/api\/public\/checkin\/([A-Za-z0-9-]{8,64})$/.exec(path);
    if (guest && (method === 'GET' || method === 'POST')) return guestTicket(guest[1], method);

    if (path === '/api/me' && method === 'GET') {
      const session = await signedIn(req);
      return { userId: session.userId, actorId: session.actorId, overrides, version };
    }

    if (path === '/api/session/actor' && method === 'POST') {
      const session = await signedIn(req);
      const { staffId, pin } = await json<{ staffId: string; pin: string }>(req);
      if (staffId !== session.userId) {
        const person = records?.staff().find((entry) => entry.id === staffId && entry.active);
        if (!person) throw new HttpError(404, 'Orang itu tidak ada di tim.');
        if (!person.pinHash) throw new HttpError(400, `${person.name} belum punya PIN. Masuk dengan kata sandinya, atau atur PIN di Pengguna.`);
        await pinCheck(session.token, async () => ((await checkPin(person, String(pin))) ? person : null));
      }
      await db.query('update sessions set actor_id = $2 where token = $1', [session.token, staffId]);
      session.actorId = staffId;
      return { actorId: staffId };
    }

    if (path === '/api/approvals' && method === 'POST') {
      const session = await signedIn(req);
      const { pin } = await json<{ pin: string }>(req);
      const staff = (records?.staff() ?? []) as unknown as Staff[];
      if (!staff.some((person) => person.active && ['owner', 'admin', 'supervisor'].includes(person.role) && person.pinHash)) {
        throw new HttpError(400, 'Belum ada pemilik, admin atau supervisor yang punya PIN. Atur PIN di Tim dan akses, Pengguna, lalu ulangi.');
      }
      const approver = await pinCheck(session.token, () => findApprover(staff, String(pin)));
      const token = randomBytes(24).toString('hex');
      approvals.set(token, { approverId: approver.id, until: Date.now() + APPROVAL_MS });
      return { approverId: approver.id, name: approver.name, token };
    }

    const roleMatch = /^\/api\/roles\/([a-z]+)$/.exec(path);
    if (roleMatch && (method === 'PUT' || method === 'DELETE')) {
      const session = await signedIn(req);
      demand(session, 'staff.manage');
      const role = roleMatch[1] as Role;
      if (!ROLES[role] || role === 'owner') throw new HttpError(400, 'Peran pemilik selalu boleh semuanya.');
      const wanted = method === 'DELETE' ? ROLES[role].can : (await json<{ permissions: Permission[] }>(req)).permissions.filter((permission) => PERMISSIONS.includes(permission));
      await db.tx(async (query) => {
        await query('delete from role_permissions where role_id = $1', [role]);
        for (const permission of wanted) await query('insert into role_permissions (role_id, permission) values ($1, $2)', [role, permission]);
      });
      overrides = await loadRoles();
      for (const stream of streams.keys()) stream.write(`event: roles\ndata: ${JSON.stringify(overrides)}\n\n`);
      return { overrides };
    }

    // The printers on the booth computer's USB ports. The owner chose remote printing from anywhere,
    // signed in or not: any booth screen, on any network, prints to them. Only a page of another
    // website open in someone's browser is refused, so a stranger's site cannot print through it.
    if (path === '/api/printers' || path === '/api/printers/jobs') {
      if (!sameSite(req)) throw new HttpError(403, 'Printer booth hanya dipakai dari halaman booth ini.');
      if (method === 'GET' && path === '/api/printers') return { system: printDriver.system, printers: await printDriver.list() };
      if (method === 'POST' && path === '/api/printers/jobs') return printJob(req, url);
    }

    // What guests did with their QR pages, for Laporan. Emails go only to people who manage settings.
    if (path === '/api/reports/galleries' && method === 'GET') {
      demand(await signedIn(req), 'reports.view');
      const { from, to } = span(url);
      const all = await galleryStats(dataDir).read();
      return { galleries: Object.values(all).filter((entry: GalleryStat) => entry.at >= from && entry.at <= to) };
    }
    if (path === '/api/reports/contacts' && method === 'GET') {
      demand(await signedIn(req), 'settings.manage');
      return { contacts: await galleryContacts(dataDir) };
    }

    // Guests' taps on a service, beside `since`: the first tap ever counted, before which nothing compares.
    if (path === '/api/reports/taps' && method === 'GET') {
      demand(await signedIn(req), 'reports.view');
      const { from, to } = span(url);
      const taps = (await db.query('select at, booth_id, service from booth_taps where at between $1 and $2 order by at', [from, to])).rows;
      const first = (await db.query('select min(at) as at from booth_taps')).rows[0]?.at;
      return { since: first ? Number(first) : null, taps: taps.map((row) => ({ at: Number(row.at), boothId: row.booth_id, service: row.service })) };
    }

    if (path === '/api/records' && method === 'GET') {
      const display = await displayOf(req, url);
      const entries = records ? [...records.keys] : [];
      return { rev: records?.rev ?? null, entries: display ? entries.map((entry) => redact(records!.prefix, entry, display)) : entries };
    }
    if (path === '/api/records' && method === 'POST') return saveRecords(req, url);

    // Midtrans: the server key goes in on Pembayaran and never comes back out. The booth and kiosk
    // create QRs and ask what was paid, from a signed-in browser or from the booth network.
    if (path.startsWith('/api/midtrans/')) {
      if (path === '/api/midtrans/ready' && method === 'GET') {
        const { hasKey, mode } = await midtrans.view();
        return { ready: hasKey, mode };
      }
      const gateway = async <T>(run: () => Promise<T>) => {
        try {
          return await run();
        } catch (error) {
          throw new HttpError(502, (error as Error).message);
        }
      };
      // Midtrans posts here from the internet, so no session: the signature and Get Status decide.
      // Any answer but 2xx makes Midtrans try again later, which is what a 502 from Get Status wants.
      if (path === '/api/midtrans/notifications' && method === 'POST') {
        const body = await json<Record<string, unknown>>(req);
        const result = await gateway(() => midtrans.notify(body));
        if (!result.trusted) throw new HttpError(403, 'Tanda tangan notifikasi tidak cocok.');
        return { ok: true };
      }
      const pay = /^\/api\/midtrans\/(charges|paid)(?:\/([A-Za-z0-9_-]{1,40}))?$/.exec(path);
      if (pay) {
        if (!(await sessionOf(req)) && !fromBoothNetwork(req)) throw new HttpError(403, 'QRIS Midtrans hanya dibuat dari perangkat booth.');
        if (pay[1] === 'charges' && !pay[2] && method === 'POST') {
          const { reference, amount, expiresInMs } = await json<{ reference: string; amount: number; expiresInMs: number }>(req);
          return gateway(() => midtrans.charge(String(reference), Number(amount), Number(expiresInMs)));
        }
        if (pay[1] === 'charges' && pay[2] && method === 'DELETE') return gateway(async () => ({ paid: await midtrans.release(pay[2]) }));
        if (pay[1] === 'paid' && method === 'GET') return gateway(async () => ({ paid: await midtrans.paid((url.searchParams.get('refs') ?? '').split(',').filter(Boolean)) }));
      }
      const session = await signedIn(req);
      demand(session, 'settings.manage');
      const by = actorOf(session).staff?.name ?? 'Pemilik';
      if (path === '/api/midtrans/config' && method === 'GET') return await midtrans.view();
      if (path === '/api/midtrans/config' && method === 'PUT') {
        const body = await json<{ serverKey?: string; signatureKey?: string }>(req);
        const serverKey = body.serverKey === undefined ? undefined : String(body.serverKey).trim();
        const signatureKey = body.signatureKey === undefined ? undefined : String(body.signatureKey).trim();
        if (serverKey === undefined && signatureKey === undefined) throw new HttpError(400, 'Tidak ada key yang dikirim.');
        if (serverKey !== undefined && !validServerKey(serverKey)) throw new HttpError(400, 'Server key Midtrans diawali "SB-Mid-server-" (sandbox) atau "Mid-server-" (produksi).');
        if (signatureKey !== undefined && !validSignatureKey(signatureKey)) throw new HttpError(400, 'Signature secret key tidak dikenal. Salin ulang dari dashboard Midtrans, Settings, Access Keys.');
        return gateway(() => midtrans.save({ serverKey, signatureKey }, by));
      }
      if (path === '/api/midtrans/config/key' && method === 'DELETE') return gateway(() => midtrans.save({ serverKey: null }, by));
      if (path === '/api/midtrans/config/signature-key' && method === 'DELETE') return gateway(() => midtrans.save({ signatureKey: null }, by));
      const lookup = /^\/api\/midtrans\/transactions\/([A-Za-z0-9_-]{1,40})$/.exec(path);
      if (lookup && method === 'GET') return gateway(() => midtrans.transaction(lookup[1]));
      if (path === '/api/midtrans/refunds' && method === 'POST') {
        const { reference, amount, reason } = await json<{ reference: string; amount: number; reason?: string }>(req);
        return gateway(() => midtrans.refund(String(reference), Number(amount), String(reason ?? 'Refund photobooth')));
      }
      if (path === '/api/midtrans/test' && method === 'POST') {
        try {
          return await midtrans.test();
        } catch (error) {
          return { ok: false, message: (error as Error).message };
        }
      }
      throw new HttpError(404, 'Tidak ada.');
    }

    // Server AI: the address of the local face-generate server every AI on the booth goes to. The
    // token goes in and never comes back out.
    if (path.startsWith('/api/ai/')) {
      const session = await signedIn(req);
      demand(session, 'settings.manage');
      if (path === '/api/ai/config' && method === 'GET') return aiConfigView(dataDir);
      if (path === '/api/ai/config' && method === 'PUT') {
        const body = await json<{ url?: string; token?: string }>(req);
        const address = String(body.url ?? '').trim().replace(/\/+$/, '');
        if (address && !/^https?:\/\/[^\s/]+(:\d+)?$/.test(address)) throw new HttpError(400, 'Isi alamat server, misalnya http://192.168.10.91:8000.');
        const token = body.token === undefined ? undefined : String(body.token).trim();
        return writeAiConfig(dataDir, { url: address, token }, actorOf(session).staff?.name ?? 'Pemilik');
      }
      if (path === '/api/ai/test' && method === 'POST') return testAiServer();
      throw new HttpError(404, 'Tidak ada.');
    }

    // Data wajah CCTV: the faces the face-generate server's cameras caught, counted per day, and
    // deleted per day or all at once. Only someone who manages settings may see or delete them.
    // Kamera CCTV: the RTSP camera the face-generate server reads faces from. Staff start it with
    // the camera's address and stop it; the booth keeps the address and starts the stream again when
    // it stops on its own (keepStreamRunning); the address carries the camera's password, so the
    // status shown back hides it.
    if (path === '/api/cctv-stream') {
      const session = await signedIn(req);
      demand(session, 'settings.manage');
      const faces = aiServer();
      // Every address in the text, since the AI server's error messages quote the address too.
      const hide = (source: string) => source.replace(/\/\/[^/@\s'"]*@/g, '//•••@');
      try {
        if (method === 'POST') {
          const body = await json<{ source?: unknown; preset?: unknown }>(req);
          const source = String(body.source ?? '').trim();
          if (!/^(rtsps?|https?):\/\/\S+$/.test(source)) throw new HttpError(400, 'Isi alamat kamera, misalnya rtsp://user:sandi@192.168.1.20:554/stream1.');
          const preset = ['fast', 'balanced', 'accurate', 'crowd-ultra'].includes(String(body.preset)) ? String(body.preset) : 'accurate';
          await faces.streamStart(source, preset);
          await writeStream(dataDir, { source, preset });
          console.info(`CCTV stream started by ${actorOf(session).staff?.name ?? 'Pemilik'}: ${hide(source)}`);
        } else if (method === 'DELETE') {
          await writeStream(dataDir, null);
          await faces.streamStop();
        }
        else if (method !== 'GET') throw new HttpError(405, 'Method not allowed.');
        const status = await faces.streamStatus();
        return { running: status.running, source: hide(status.source), preset: status.preset, fps: status.fps, frames: status.frames_processed, faces: status.faces_count, error: status.error ? hide(status.error) : status.error };
      } catch (error) {
        if (error instanceof FaceGenerateError) throw new HttpError(error.status, error.message);
        throw error;
      }
    }

    // Hapus foto: guests' softcopy pages on this server, all of them or those older than ?days=.
    if (path === '/api/gallery-clear' && method === 'DELETE') {
      const session = await signedIn(req);
      demand(session, 'settings.manage');
      const days = Number(url.searchParams.get('days') ?? 0);
      if (!Number.isSafeInteger(days) || days < 0 || days > 3650) throw new HttpError(400, 'Jumlah hari tidak sah.');
      const deleted = await clearGalleries(dataDir, days ? Date.now() - days * 86_400_000 : Infinity);
      console.info(`Gallery cleared by ${actorOf(session).staff?.name ?? 'Pemilik'}: ${deleted} (${days ? `lebih dari ${days} hari` : 'semua'})`);
      return { deleted };
    }

    if (path === '/api/cctv-faces') {
      const session = await signedIn(req);
      demand(session, 'settings.manage');
      const faces = aiServer();
      const date = url.searchParams.get('date') ?? '';
      if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'Tanggal tidak dikenal.');
      try {
        if (method === 'GET') return { days: await faces.faceDays() };
        if (method === 'DELETE') {
          const deleted = await faces.clearFaces(date || undefined);
          console.info(`CCTV faces deleted by ${actorOf(session).staff?.name ?? 'Pemilik'}: ${deleted} (${date || 'semua tanggal'})`);
          return { deleted };
        }
      } catch (error) {
        if (error instanceof FaceGenerateError) throw new HttpError(error.status, error.message);
        throw error;
      }
      throw new HttpError(405, 'Method not allowed.');
    }

    // A guest tapped a service on the first screen. Only the booth's own screens are counted.
    if (path === '/api/public/taps' && method === 'POST') {
      if (!(await sessionOf(req)) && !fromBoothNetwork(req)) throw new HttpError(403, 'Klik hanya dicatat dari perangkat booth.');
      const { boothId, service } = await json<{ boothId?: unknown; service?: unknown }>(req);
      if (service !== 'biasa' && service !== 'ai') throw new HttpError(400, 'Layanan tidak dikenal.');
      const saved = await db.query('insert into booth_taps (at, booth_id, service) select $1, id, $3 from points where id = $2', [Date.now(), String(boothId ?? ''), service]);
      if (!saved.rowCount) throw new HttpError(400, 'Booth tidak dikenal.');
      return { ok: true };
    }

    // What the photobooth offers guests (src/ops/booth-content.ts): switches and place names, nothing private.
    if (path === '/api/public/booth-content' && method === 'GET') return records?.document().boothContent ?? null;

    // Booth names for the screens that run without sign-in.
    if (path === '/api/public/sites' && method === 'GET') {
      const locations = (await db.query('select id, name, city, address, created_at from locations order by created_at')).rows.map((row) => ({ id: row.id, name: row.name, city: row.city, address: row.address, createdAt: Number(row.created_at) }));
      const points = (await db.query('select id, location_id, name, code, active, created_at from points order by created_at')).rows.map((row) => ({ id: row.id, locationId: row.location_id, name: row.name, code: row.code, active: row.active, createdAt: Number(row.created_at) }));
      return { locations, points };
    }

    if (path === '/api/events' && method === 'GET') {
      const display = await displayOf(req, url);
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`event: hello\ndata: ${JSON.stringify({ version, rev: records?.rev ?? null })}\n\n`);
      streams.set(res, display);
      const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
      req.on('close', () => {
        clearInterval(ping);
        streams.delete(res);
      });
      return undefined;
    }

    if (path === '/api/blobs' && method === 'PUT') return saveBlob(req, await signedIn(req));
    const blob = /^\/api\/blobs\/([a-f0-9]{32})$/.exec(path);
    if (blob && method === 'GET') {
      const row = (await db.query('select type from blobs where id = $1', [blob[1]])).rows[0];
      const file = join(dataDir, 'blobs', blob[1]);
      if (!row || !existsSync(file)) throw new HttpError(404, 'Tidak ada.');
      res.writeHead(200, { 'Content-Type': row.type, 'Cache-Control': 'private, max-age=31536000, immutable' });
      createReadStream(file).pipe(res);
      return undefined;
    }
    if (blob && method === 'DELETE') {
      await signedIn(req);
      await db.query('delete from blobs where id = $1', [blob[1]]);
      await rm(join(dataDir, 'blobs', blob[1]), { force: true });
      return { ok: true };
    }
    throw new HttpError(404, 'Tidak ada.');
  }

  return {
    async handle(req, res, url) {
      if (!/^\/api\/(server|public|account|me|session|approvals|roles|records|events|blobs|ai|midtrans|printers|reports|cctv-faces|cctv-stream|gallery-clear)\b/.test(url.pathname)) return false;
      try {
        const result = await route(req, res, url);
        if (result !== undefined) send(res, 200, result);
      } catch (error) {
        if (res.headersSent) return true;
        if (error instanceof AccountError) send(res, 400, { error: error.message, field: error.field ?? null });
        else if (error instanceof HttpError) send(res, error.status, { error: error.message, ...error.extra });
        else {
          console.error(error);
          send(res, 500, { error: 'Server gagal menyimpan. Coba lagi.' });
        }
      }
      return true;
    },
    close() {
      for (const stream of streams.keys()) stream.end();
    },
  };
}

