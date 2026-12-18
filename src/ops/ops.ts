// The application layer: every action the pages take, built from the engines, saved through the
// store, written to the activity log and queued for the cloud.

import type { AccountBackend } from '../account/backend';
import { uuid } from '../uuid';
import type { Account, Invite, Member, Sites } from '../account/model';
import { deleteShot, deleteShotsBefore } from '../gallery';
import { deleteBlob, putBlob } from './blobs';
import { approves, can, checkPin, findApprover, hashPin, PERMISSIONS, ROLES, seesBranch, setRoleOverrides, type Permission } from './access';
import { MidtransGateway } from './midtrans';
import { boothPrinters, DEFAULT_CAPTURE, DEFAULT_PREVIEW, printImage, printOnBooth, SimulatedGateway, type CameraDriver, type CameraState, type PaymentGateway } from './adapters';
import { StaticQrisGateway } from './static-qris';
import { amountDue, changeFor, formatRupiah, lineNet, orderNumber, priceLines, refundMethod } from './cart';
import { sessionsToPurge } from './fleet';
import type {
  BoothProfile,
  BoothSession,
  CameraProfile,
  FaceRecord,
  Channel,
  HelpRequest,
  Order,
  OrderLine,
  OpsState,
  PaperSize,
  Printer,
  Payment,
  PaymentMethod,
  PaymentSettings,
  Role,
  Rupiah,
  SessionMode,
  Shift,
  Staff,
  Ticket,
  Voucher,
} from './model';
import { PAYMENT_LABELS, PAYMENT_STATUS_LABELS, SESSION_MODES } from './model';
import { cleanName } from './face-tags';
import { advanceHelp, HELP_CATEGORIES, openHelp, requestHelp, type NewHelp } from './help';
import { feeFor, gatewayLabel, isExpired, methodAllowed } from './payments';
import { afterPrint, findPrinter, noPrinterReason, pickPrinter, tally } from './printing';
import { callNext, checkIn, completeTicket, findTicket, issueTicket, moveTicket, reRegister, recallTicket, skipTicket, ticketNumber } from './queue';
import { shiftSlip, type ShiftSlip } from './shift';
import { SaveConflict, type ServerStore } from './server-store';
import type { OpsStore } from './store';
import { reconcileAlerts, routeAlert, wantedAlerts, type BoothRef } from './telemetry';
import { localTimeZone, zonedTime } from './time';
import { activeEvent, checkVoucher, generateCode, normalizeCode, voucherDiscount } from './vouchers';

import { APP_VERSION } from '../version';
export { APP_VERSION };

export interface CartLine {
  kind: OrderLine['kind'];
  refId: string;
  label: string;
  unitPrice: Rupiah;
  qty: number;
  mode?: SessionMode;
  size?: PaperSize;
}

export interface OpsHooks {
  /** The booth screen popup, for alerts and confirmations. */
  toast(message: string, kind?: 'info' | 'warn' | 'error' | 'ok'): void;
  devicePointId(): string | null;
}

const DAY_MS = 86_400_000;
/** Wrong PINs in a row before PIN entry on a device pauses, and for how long. */
const PIN_TRIES = 5;
const PIN_PAUSE_MS = 5 * 60_000;
const ORDER_STATUS: Record<Order['status'], string> = { open: 'masih terbuka', paid: 'sudah lunas', void: 'sudah dibatalkan' };

export class Ops {
  private readonly simulator: SimulatedGateway;
  private readonly midtrans: MidtransGateway;
  private readonly staticQris: StaticQrisGateway;
  sites: Sites = { locations: [], points: [] };
  /** Sign-in for the team. Null on customer screens, which nobody signs in to. */
  accounts: AccountBackend | null = null;
  /** Who signs in to this workspace, kept fresh by the access actions below. */
  members: Member[] = [];
  /** The camera driving this device's booth, set by the camera page once it starts. */
  camera: CameraDriver | null = null;
  /** The booth server this device saves to; null when the records live in this browser. */
  server: Pick<ServerStore, 'status' | 'onStatus'> | null = null;
  private actorKey: string;
  /** Who acts, as the server says; undefined when this device runs without a server (the tests). */
  private serverActor: string | null | undefined = undefined;

  constructor(
    readonly store: OpsStore,
    readonly account: Account,
    readonly hooks: OpsHooks,
  ) {
    const key = store.key;
    this.actorKey = `${key}:actor`;
    this.simulator = new SimulatedGateway(
      () => gatewayLabel(this.state.settings.payments),
      () => ({ name: this.state.branding.brandName || account.business, city: this.sites.locations[0]?.city ?? '' }),
      key,
    );
    this.staticQris = new StaticQrisGateway(
      () => this.payments.gateway,
      () => this.payments.gateway.provider === 'static' && this.state.orders.some((order) => order.status === 'open' && order.payments.some((payment) => payment.method === 'qris' && payment.status === 'pending')),
      key,
    );
    this.midtrans = new MidtransGateway(this.simulator);
    for (const gateway of [this.simulator, this.staticQris, this.midtrans]) gateway.onPaid((reference) => this.qrisPaid(reference));
    // Without a server, role changes live in the settings; with one, /api/me and its events carry them.
    setRoleOverrides(this.state.settings.rolePermissions);
    store.subscribe((state) => {
      if (this.serverActor === undefined) setRoleOverrides(state.settings.rolePermissions);
    });
  }

  /** The shop's static QRIS or Midtrans when Settings choose them; the simulator stands in for the rest. */
  get gateway(): PaymentGateway {
    const { provider } = this.payments.gateway;
    return provider === 'static' ? this.staticQris : provider === 'midtrans' ? this.midtrans : this.simulator;
  }

  get state(): OpsState {
    return this.store.state;
  }

  private now(): number {
    return this.store.now();
  }

  /** Writes a change with its activity entry. `approval` carries a supervisor's PIN check to the server. */
  private commit(kind: string, message: string, change: (draft: OpsState) => void, extra: { amount?: Rupiah; branchId?: string | null; approval?: string } = {}): void {
    this.store.update(change, { kind, message, amount: extra.amount, staffId: this.actor()?.id ?? null, branchId: extra.branchId ?? null }, extra.approval ? { approval: extra.approval } : undefined);
  }

  /** Resolves once the database holds every change so far; rejects with the server's reason if one was refused. */
  saved(): Promise<void> {
    return this.store.kv.saved?.() ?? Promise.resolve();
  }

  /**
   * Runs a step and waits for the server. When another device saved first, the step runs again on
   * the data the server now holds, so order and ticket numbers come out fresh; a step the server
   * already holds never runs twice. Gives up after six tries, about two seconds, with the server's reason.
   */
  async attempt<T>(step: () => T): Promise<T> {
    const progress = () => this.store.kv.progress?.() ?? { queued: 0, confirmed: 0 };
    for (let tries = 1; ; tries += 1) {
      const from = progress().queued;
      const result = step();
      const to = progress().queued;
      try {
        await this.saved();
        return result;
      } catch (error) {
        const held = progress().confirmed;
        // This step's own batches are in; a later change from elsewhere on this device failed.
        if (to > from && held >= to) return result;
        if (!(error instanceof SaveConflict) || held > from || tries === 6) throw error;
        await new Promise((resolve) => setTimeout(resolve, Math.random() * 150 * tries));
      }
    }
  }

  /** Runs against Dusun Bambu's server: it names who acts and what each role may do. */
  useServer(me: { actorId: string | null; overrides: Partial<Record<Role, Permission[]>> }): void {
    this.serverActor = me.actorId;
    setRoleOverrides(me.overrides);
  }

  // ---------- people ----------

  actor(): Staff | null {
    // A screen on the booth server that runs without sign-in, such as the kiosk, acts for nobody.
    if (this.serverActor === null) return null;
    const id = this.serverActor ?? localStorage.getItem(this.actorKey);
    // A device nobody has used yet, such as a kiosk or TV, acts for the owner. A person who was
    // turned off or removed loses their access, instead of handing the device to the owner.
    if (id === null) return this.state.staff.find((person) => person.role === 'owner') ?? null;
    return this.state.staff.find((person) => person.id === id && person.active) ?? null;
  }

  can(permission: Permission): boolean {
    return can(this.actor(), permission);
  }

  require(permission: Permission): void {
    if (!this.can(permission)) throw new Error(`${this.actor()?.name ?? 'Pengguna ini'} tidak punya izin untuk itu.`);
  }

  async switchActor(staffId: string, pin: string): Promise<void> {
    const person = this.state.staff.find((candidate) => candidate.id === staffId && candidate.active);
    if (!person) throw new Error('Orang itu tidak ada di tim.');
    // Without a PIN anyone at the till could become this person, the owner included.
    if (!person.pinHash) throw new Error(`${person.name} belum punya PIN. Masuk dengan kata sandinya, atau atur PIN di halaman Pengguna.`);
    if (this.accounts?.switchActor) {
      // The server checks the PIN, counts wrong ones, and from now on names this person as acting.
      await this.accounts.switchActor(person.id, pin);
      this.serverActor = person.id;
    } else {
      if (!(await this.pinCheck(() => checkPin(person, pin)))) throw new Error('PIN salah.');
      localStorage.setItem(this.actorKey, person.id);
    }
    this.commit('staff.switch', `${person.name} mengambil alih perangkat ini.`, () => {});
  }

  /**
   * A supervisor's approval for a refund or a payment confirmed by hand. On the server the PIN is
   * checked there and the token proves it to the save; on its own the device checks it.
   */
  private async approval(pin: string): Promise<{ approver: Staff; token?: string }> {
    this.requireApprover();
    if (this.accounts?.approve) {
      const { approverId, token } = await this.accounts.approve(pin);
      const approver = this.state.staff.find((person) => person.id === approverId);
      if (!approver) throw new Error('Supervisor itu tidak ada di tim.');
      return { approver, token };
    }
    const approver = await this.pinCheck(() => findApprover(this.state.staff, pin));
    if (!approver) throw new Error('PIN itu bukan milik supervisor.');
    return { approver };
  }

  /** A venue where nobody who approves has a PIN yet cannot approve: say how to fix it instead of "wrong PIN". */
  private requireApprover(): void {
    if (!this.state.staff.some((person) => approves(person) && person.pinHash)) {
      throw new Error('Belum ada pemilik, admin atau supervisor yang punya PIN. Atur PIN di Tim dan akses, Pengguna, lalu ulangi.');
    }
  }

  /**
   * Runs a PIN check and counts the wrong ones. A PIN has as few as 10,000 values, so after
   * PIN_TRIES misses every PIN on this device waits PIN_PAUSE_MS, and the history records it.
   */
  private async pinCheck<T>(check: () => Promise<T>): Promise<T> {
    const key = `${this.store.key}:pin-misses`;
    const read = (): { misses: number; until: number } => {
      try {
        return { misses: 0, until: 0, ...JSON.parse(this.store.kv.getItem(key) ?? '{}') };
      } catch {
        return { misses: 0, until: 0 };
      }
    };
    const wait = read().until - this.now();
    if (wait > 0) throw new Error(`Terlalu banyak PIN salah di perangkat ini. Coba lagi dalam ${Math.ceil(wait / 60_000)} menit.`);
    const result = await check();
    if (result) {
      this.store.kv.removeItem(key);
      return result;
    }
    const misses = read().misses + 1;
    const paused = misses >= PIN_TRIES;
    this.store.kv.setItem(key, JSON.stringify(paused ? { misses: 0, until: this.now() + PIN_PAUSE_MS } : { misses, until: 0 }));
    if (paused) this.commit('auth.pin-locked', `${PIN_TRIES} kali PIN salah berturut-turut. Input PIN di perangkat ini dijeda ${PIN_PAUSE_MS / 60_000} menit.`, () => {});
    return result;
  }

  // ---------- sign-in (IAM) ----------

  /**
   * The person who signed in becomes the person on this device. A new owner's record takes the
   * name and email they registered with.
   */
  adoptSession(member: Member): void {
    const known = this.state.staff.find((person) => person.id === member.userId);
    if (!known && !member.userId.startsWith('owner-')) throw new Error(`${member.name} sudah tidak ada di tim.`);
    if (this.serverActor === undefined) localStorage.setItem(this.actorKey, member.userId);
    const adopt = (draft: OpsState) => {
      const person = draft.staff.find((entry) => entry.id === member.userId);
      if (!person) draft.staff.push({ id: member.userId, name: member.name, role: 'owner', branchIds: [], pinHash: '', pinSalt: '', email: member.email, phone: '', onDuty: true, active: true });
      else {
        if (person.name === 'Owner') person.name = member.name;
        person.email ||= member.email;
      }
    };
    // A reload opens the same session again: only a fresh sign-in goes in the history.
    const seenKey = `${this.actorKey}:signin`;
    const signIn = String(member.lastSignInAt);
    if (localStorage.getItem(seenKey) === signIn) {
      if (!known || known.name === 'Owner' || !known.email) void this.attempt(() => this.store.update(adopt)).catch(() => {});
      return;
    }
    localStorage.setItem(seenKey, signIn);
    // Tablets switched on together all sign in at once; each tries again rather than show a conflict.
    void this.attempt(() => this.commit('auth.signin', `${member.name} masuk.`, adopt)).catch(() => {});
  }

  async refreshMembers(): Promise<Member[]> {
    this.members = (await this.accounts?.members()) ?? [];
    return this.members;
  }

  member(staffId: string): Member | null {
    return this.members.find((entry) => entry.userId === staffId) ?? null;
  }

  private teamMate(staffId: string): Staff {
    this.require('staff.manage');
    if (!this.accounts) throw new Error('Fitur masuk tidak tersedia di layar ini.');
    const person = this.state.staff.find((entry) => entry.id === staffId);
    if (!person) throw new Error('Orang itu tidak ada di tim.');
    // Only an owner changes another owner's access.
    if (person.role === 'owner' && this.actor()?.role !== 'owner') throw new Error('Hanya pemilik yang bisa mengubah akses masuk pemilik.');
    return person;
  }

  /** Gives a role a new set of permissions. The owner role keeps every permission. */
  async saveRole(role: Role, permissions: readonly Permission[]): Promise<void> {
    if (role === 'owner') throw new Error('Pemilik selalu punya semua izin, supaya tidak ada yang terkunci.');
    this.require('staff.manage');
    const allowed = PERMISSIONS.filter((permission) => permissions.includes(permission));
    const message = `${ROLES[role].label} sekarang punya ${allowed.length} dari ${PERMISSIONS.length} izin.`;
    if (this.accounts?.saveRole) {
      setRoleOverrides(await this.accounts.saveRole(role, allowed));
      return this.commit('role.save', message, () => {});
    }
    this.commit('role.save', message, (draft) => {
      draft.settings.rolePermissions = { ...draft.settings.rolePermissions, [role]: allowed };
    });
  }

  async resetRole(role: Role): Promise<void> {
    this.require('staff.manage');
    const message = `${ROLES[role].label} kembali ke izin standar.`;
    if (this.accounts?.resetRole) {
      setRoleOverrides(await this.accounts.resetRole(role));
      return this.commit('role.reset', message, () => {});
    }
    this.commit('role.reset', message, (draft) => {
      const { [role]: _dropped, ...rest } = draft.settings.rolePermissions;
      draft.settings.rolePermissions = rest;
    });
  }

  /** A sign-in code for a team member. The same key, or a code still waiting, gives the same code. */
  async inviteMember(staffId: string, key: string): Promise<Invite> {
    const person = this.teamMate(staffId);
    if (!person.active) throw new Error(`${person.name} sudah tidak aktif. Tandai aktif dulu.`);
    const invite = await this.accounts!.invite({ userId: person.id, name: person.name, email: person.email }, key);
    await this.refreshMembers();
    this.commit('auth.invite', `Mengirim kode masuk ke ${person.name}.`, () => {});
    return invite;
  }

  async resetMember(staffId: string): Promise<Invite> {
    const person = this.teamMate(staffId);
    const invite = await this.accounts!.resetAccess(person.id);
    await this.refreshMembers();
    this.commit('auth.reset', `Mengatur ulang kata sandi ${person.name}. Kata sandi lama tidak berlaku lagi.`, () => {});
    return invite;
  }

  /** Sets a login for a team member: their email as the username and a password chosen for them. */
  async setMemberPassword(staffId: string, password: string): Promise<void> {
    const person = this.teamMate(staffId);
    await this.accounts!.setPassword({ userId: person.id, name: person.name, email: person.email }, password);
    await this.refreshMembers();
    this.commit('auth.reset', `Mengatur username dan kata sandi ${person.name}.`, () => {});
  }

  async setMemberAccess(staffId: string, enabled: boolean): Promise<void> {
    const person = this.teamMate(staffId);
    await this.accounts!.setAccess(person.id, enabled);
    await this.refreshMembers();
    this.commit('auth.access', `${enabled ? 'Mengaktifkan' : 'Mematikan'} akses masuk ${person.name}.`, () => {});
  }

  /** Saves a person and returns their id, so a new one can be sent a sign-in code straight away. */
  async saveStaff(input: Omit<Staff, 'pinHash' | 'pinSalt' | 'id'> & { id?: string }, pin: string): Promise<string> {
    this.require('staff.manage');
    if (!input.name.trim()) throw new Error('Isi nama.');
    const secret = pin ? await hashPin(pin) : null;
    const owners = this.state.staff.filter((person) => person.role === 'owner' && person.active && person.id !== input.id);
    if (owners.length === 0 && (input.role !== 'owner' || !input.active)) throw new Error('Harus ada pemilik yang aktif.');
    const id = input.id ?? this.store.id();
    const email = input.email.trim().toLowerCase();
    if (email && this.state.staff.some((person) => person.id !== id && person.email.toLowerCase() === email)) throw new Error(`${email} sudah dipakai orang lain di tim.`);
    this.commit('staff.save', `${input.id ? 'Mengubah' : 'Menambah'} ${input.name.trim()} (${ROLES[input.role].label}).`, (draft) => {
      const existing = draft.staff.find((person) => person.id === input.id);
      const fields = { ...input, email, name: input.name.trim(), ...(secret ?? {}) };
      if (existing) Object.assign(existing, fields);
      else {
        if ((input.role === 'supervisor' || input.role === 'admin') && !secret) throw new Error('Supervisor dan admin butuh PIN untuk menyetujui refund.');
        draft.staff.push({ pinHash: '', pinSalt: '', ...fields, id });
      }
    });
    // Someone who left keeps their history and loses sign-in.
    if (input.id && !input.active && this.member(input.id)?.status === 'active') await this.setMemberAccess(input.id, false);
    return id;
  }

  /** Branches the person on this device may see. */
  visibleBranches(): Sites['locations'] {
    return this.sites.locations.filter((location) => seesBranch(this.actor(), location.id));
  }

  visibleBooths(): Sites['points'] {
    const branches = new Set(this.visibleBranches().map((location) => location.id));
    return this.sites.points.filter((point) => branches.has(point.locationId));
  }

  // ---------- booths ----------

  boothName(boothId: string | null): string {
    if (!boothId) return 'Kasir';
    return this.sites.points.find((point) => point.id === boothId)?.name ?? 'Booth terhapus';
  }

  branchOf(boothId: string | null): string | null {
    return this.sites.points.find((point) => point.id === boothId)?.locationId ?? null;
  }

  branchName(branchId: string | null): string {
    return this.sites.locations.find((location) => location.id === branchId)?.name ?? 'Tanpa cabang';
  }

  profile(boothId: string): BoothProfile {
    return (
      this.state.booths.find((profile) => profile.pointId === boothId) ?? {
        pointId: boothId,
        categoryId: this.state.categories[0]?.id ?? '',
        timeZone: localTimeZone(),
        modes: ['strip', 'gif', 'video', 'live', 'vintage'],
      }
    );
  }

  saveProfile(profile: BoothProfile): void {
    this.require('settings.manage');
    this.commit('booth.profile', `Mengubah pengaturan ${this.boothName(profile.pointId)}.`, (draft) => {
      draft.booths = [...draft.booths.filter((entry) => entry.pointId !== profile.pointId), profile];
    });
  }

  /** Today's date, "YYYY-MM-DD", where the booth stands. */
  private dateAt(boothId: string | null): string {
    return zonedTime(this.now(), this.timeZoneOf(boothId)).date;
  }

  timeZoneOf(boothId: string | null): string {
    return boothId ? this.profile(boothId).timeZone : localTimeZone();
  }

  /** Price of a mode at a booth, from its category. Free while an event voucher runs there. */
  modePrice(boothId: string, mode: SessionMode): { price: Rupiah; event: Voucher | null } {
    const event = activeEvent(this.state.vouchers, { now: this.now(), boothId, timeZone: this.timeZoneOf(boothId) });
    const category = this.state.categories.find((entry) => entry.id === this.profile(boothId).categoryId);
    return { price: event ? 0 : (category?.prices[mode] ?? 0), event };
  }

  /** Booths selling a booth category, for the cashier's session codes and queue tickets. */
  boothsOfCategory(categoryId: string): string[] {
    return this.sites.points.filter((point) => point.active && this.profile(point.id).categoryId === categoryId).map((point) => point.id);
  }

  // ---------- vouchers ----------

  checkVoucher(code: string, boothId: string | null) {
    return checkVoucher(this.state.vouchers, code, { now: this.now(), boothId, timeZone: this.timeZoneOf(boothId) });
  }

  saveVoucher(voucher: Omit<Voucher, 'id' | 'uses' | 'createdAt'> & { id?: string }): void {
    this.require('vouchers.manage');
    const code = normalizeCode(voucher.code);
    if (!code) throw new Error('Isi kode.');
    if (this.state.vouchers.some((other) => other.code === code && other.id !== voucher.id)) throw new Error(`${code} sudah ada.`);
    if (voucher.kind !== 'free' && voucher.value <= 0) throw new Error('Isi diskon di atas nol.');
    this.commit('voucher.save', `${voucher.id ? 'Mengubah' : 'Membuat'} voucher ${code}.`, (draft) => {
      const existing = draft.vouchers.find((entry) => entry.id === voucher.id);
      if (existing) Object.assign(existing, { ...voucher, code });
      else draft.vouchers.unshift({ ...voucher, code, id: this.store.id(), uses: 0, createdAt: this.now() });
    });
  }

  deleteVoucher(id: string): void {
    this.require('vouchers.manage');
    const voucher = this.state.vouchers.find((entry) => entry.id === id);
    this.commit('voucher.delete', `Menghapus voucher ${voucher?.code ?? ''}.`, (draft) => {
      draft.vouchers = draft.vouchers.filter((entry) => entry.id !== id);
    });
  }

  // ---------- shifts ----------

  openShiftFor(branchId: string | null): Shift | null {
    return this.state.shifts.find((shift) => !shift.closedAt && shift.branchId === branchId) ?? null;
  }

  openShift(branchId: string, openingCash: Rupiah): void {
    this.require('shift.run');
    if (this.openShiftFor(branchId)) throw new Error('Shift di cabang ini sudah dibuka.');
    if (openingCash < 0) throw new Error('Modal awal tidak boleh negatif.');
    const shift: Shift = { id: this.store.id(), branchId, staffId: this.actor()?.id ?? null, openedAt: this.now(), openingCash };
    this.commit('shift.open', `Membuka shift di ${this.branchName(branchId)}.`, (draft) => draft.shifts.unshift(shift), { amount: openingCash, branchId });
  }

  closeShift(shiftId: string, countedCash: Rupiah): ShiftSlip {
    this.require('shift.run');
    const shift = this.state.shifts.find((entry) => entry.id === shiftId);
    if (!shift || shift.closedAt) throw new Error('Shift itu tidak sedang dibuka.');
    const closed = { ...shift, closedAt: this.now(), countedCash };
    const slip = shiftSlip(closed, this.state.orders, this.state.refunds);
    this.commit(
      'shift.close',
      `Menutup shift di ${this.branchName(shift.branchId)}. Uang di laci ${slip.variance === 0 ? 'pas' : slip.variance! < 0 ? 'kurang' : 'lebih'}.`,
      (draft) => Object.assign(draft.shifts.find((entry) => entry.id === shiftId)!, closed),
      { amount: countedCash, branchId: shift.branchId },
    );
    return slip;
  }

  // ---------- orders ----------

  /** Prices a cart without saving it, for the live total on the till. */
  quote(lines: readonly CartLine[], presetId: string | null, voucherCode: string, boothId: string | null) {
    const orderLines = lines.map((line, index): OrderLine => ({ ...line, id: String(index), discount: 0, refunded: false }));
    const preset = this.state.presets.find((entry) => entry.id === presetId) ?? null;
    const check = voucherCode.trim() ? this.checkVoucher(voucherCode, boothId) : null;
    const voucher = check?.ok ? check.voucher : null;
    return { ...priceLines(orderLines, preset, voucher), voucher, voucherError: check && !check.ok ? check.reason : '' };
  }

  createOrder(input: { lines: CartLine[]; presetId: string | null; voucherCode: string; channel: Channel; branchId: string; boothId: string | null; customerEmail?: string }): Order {
    if (input.lines.length === 0) throw new Error('Keranjang kosong.');
    if (input.channel === 'cashier') this.require('pos.sell');
    if (input.presetId) this.require('pos.discount');
    const shift = this.openShiftFor(input.branchId);
    if (input.channel === 'cashier' && this.state.settings.shiftsEnabled && !shift) throw new Error('Buka shift sebelum berjualan.');
    for (const line of input.lines.filter((entry) => entry.kind === 'merch')) {
      const product = this.state.products.find((entry) => entry.id === line.refId);
      const inCart = input.lines.filter((entry) => entry.refId === line.refId).reduce((sum, entry) => sum + entry.qty, 0);
      if (!product || product.stock < inCart) throw new Error(`Stok ${line.label} tinggal ${product?.stock ?? 0}.`);
    }
    const quote = this.quote(input.lines, input.presetId, input.voucherCode, input.boothId);
    if (quote.voucherError) throw new Error(quote.voucherError);

    const date = zonedTime(this.now(), this.timeZoneOf(input.boothId)).date;
    const counter = this.state.counters.order + 1;
    const order: Order = {
      id: this.store.id(),
      number: orderNumber(input.channel === 'booth' ? 'BTH' : 'INV', date, counter),
      channel: input.channel,
      branchId: input.branchId,
      boothId: input.boothId,
      staffId: input.channel === 'cashier' ? (this.actor()?.id ?? null) : null,
      shiftId: input.channel === 'cashier' ? (shift?.id ?? null) : null,
      lines: quote.lines.map((line) => ({ ...line, id: this.store.id() })),
      presetId: input.presetId,
      voucherCode: quote.voucher?.code ?? null,
      subtotal: quote.subtotal,
      discount: quote.discount,
      total: quote.total,
      payments: [],
      status: 'open',
      sessionVouchers: [],
      ticketNumbers: [],
      customerEmail: input.customerEmail ?? '',
      createdAt: this.now(),
    };
    this.store.update((draft) => {
      draft.counters.order = counter;
      draft.orders.unshift(order);
    });
    if (order.total === 0) this.finalize(order.id);
    return this.order(order.id);
  }

  order(id: string): Order {
    const order = this.state.orders.find((entry) => entry.id === id);
    if (!order) throw new Error('Pesanan itu sudah tidak ada.');
    return order;
  }

  get payments(): PaymentSettings {
    return this.state.settings.payments;
  }

  private requireMethod(order: Order, method: PaymentMethod): void {
    if (order.status !== 'open') throw new Error(`Pesanan ${order.number} ${ORDER_STATUS[order.status]}.`);
    if (!methodAllowed(this.payments, method, order.channel)) {
      throw new Error(`${PAYMENT_LABELS[method]} dimatikan untuk ${order.channel === 'booth' ? 'booth' : 'kasir'}. Ubah di halaman Pembayaran.`);
    }
  }

  /** Cash, card or e-wallet: paid on the spot. Returns the change for cash. */
  pay(orderId: string, method: Exclude<PaymentMethod, 'qris'>, amount: Rupiah, reference = '', via: { wallet?: string; terminalId?: string } = {}): Rupiah {
    const order = this.order(orderId);
    this.requireMethod(order, method);
    const due = amountDue(order);
    if (method === 'cash' && amount <= 0) throw new Error('Isi uang diterima.');
    if (method !== 'cash' && !reference.trim()) throw new Error('Isi kode approval atau nomor referensi.');
    if (method === 'ewallet' && this.payments.wallets.length && !via.wallet) throw new Error('Pilih e-wallet.');
    const applied = method === 'cash' ? Math.min(amount, due) : Math.min(amount || due, due);
    const payment: Payment = {
      id: this.store.id(),
      method,
      amount: applied,
      status: 'paid',
      reference: reference.trim(),
      tendered: method === 'cash' ? amount : undefined,
      wallet: via.wallet,
      terminalId: via.terminalId,
      fee: feeFor(this.payments, method, applied),
      createdAt: this.now(),
      paidAt: this.now(),
    };
    this.settle(orderId, (order) => void order.payments.push(payment));
    return method === 'cash' ? changeFor(amount, due) : 0;
  }

  /** Starts a dynamic QRIS charge for what is due. The gateway callback finishes it. */
  /** QR charges being created, by order, so a double tap shares one charge. */
  private charging = new Map<string, Promise<Payment>>();

  /**
   * A QRIS charge for what the order still owes. Safe to repeat: a second tap while the first is
   * on its way gets the same charge, and a QR still waiting for that amount is shown again rather
   * than replaced, since the customer may have scanned it already.
   */
  chargeQris(orderId: string): Promise<Payment> {
    let charge = this.charging.get(orderId);
    if (!charge) {
      charge = this.createQrisCharge(orderId).finally(() => this.charging.delete(orderId));
      this.charging.set(orderId, charge);
    }
    return charge;
  }

  private async createQrisCharge(orderId: string): Promise<Payment> {
    const order = this.order(orderId);
    this.requireMethod(order, 'qris');
    const due = amountDue(order);
    if (due <= 0) throw new Error('Tidak ada tagihan.');
    const waiting = order.payments.find((payment) => payment.method === 'qris' && payment.status === 'pending' && payment.amount === due && (payment.expiresAt ?? 0) > this.now());
    if (waiting) return waiting;
    // Midtrans takes an order id once, even when its answer never arrived or the booth's data was
    // reset, so every try gets its own ending.
    const reference = `${order.number}-${order.payments.length + 1}-${this.store.id().slice(0, 6)}`;
    const expiresInMs = this.payments.gateway.qrExpiryMinutes * 60_000;
    const charge = await this.gateway.createQris(due, reference, expiresInMs);
    // An earlier QR for a different amount gives its total back to the gateway.
    for (const old of order.payments) if (old.status === 'pending') this.gateway.release?.(old.reference);
    const payment: Payment = {
      id: this.store.id(),
      method: 'qris',
      amount: due,
      status: 'pending',
      reference,
      gateway: this.gateway.label,
      qrString: charge.qrString,
      ...(charge.uniqueCode ? { uniqueCode: charge.uniqueCode } : {}),
      expiresAt: this.now() + expiresInMs,
      fee: feeFor(this.payments, 'qris', due),
      createdAt: this.now(),
    };
    // The customer may scan this QR at once, so the payment must reach the server for the gateway's answer to find it.
    await this.attempt(() =>
      this.store.update((draft) => {
        const target = draft.orders.find((entry) => entry.id === orderId)!;
        // A new QR replaces any earlier one still waiting.
        for (const old of target.payments) if (old.status === 'pending') old.status = 'expired';
        target.payments.push(payment);
      }),
    );
    return payment;
  }

  /**
   * Closes the order's waiting QR at the gateway, so the next chargeQris makes a new one. False when
   * the customer had paid it first: the order then settles as usual.
   */
  async dropQris(orderId: string): Promise<boolean> {
    const waiting = this.order(orderId).payments.filter((payment) => payment.method === 'qris' && payment.status === 'pending');
    for (const { id, reference } of waiting) {
      if (await this.gateway.cancel?.(reference)) return false;
      this.store.update((draft) => {
        const payment = draft.orders.find((entry) => entry.id === orderId)!.payments.find((entry) => entry.id === id)!;
        if (payment.status === 'pending') payment.status = 'expired';
      });
    }
    return this.order(orderId).status === 'open';
  }

  /** The gateway callback: marks the QRIS payment paid and unlocks whatever waited on it. */
  /**
   * The gateway says a QR was paid. A repeat callback finds the payment paid and does nothing. A
   * late one for a QR this device already expired or replaced still settles an open order, since
   * the customer's money has moved; once the order is closed the payment stays as it was.
   */
  private qrisPaid(reference: string): void {
    // The gateway reports a payment once; losing this save to another device would leave the guest's money unrecorded.
    const settle = () => {
      const order = this.state.orders.find((entry) => entry.status === 'open' && entry.payments.some((payment) => payment.reference === reference && (payment.status === 'pending' || payment.status === 'expired')));
      if (order && amountDue(order) > 0) this.settlePending(order.id, reference, '');
    };
    this.attempt(settle).catch((error: Error) => this.hooks.toast(`Pembayaran QRIS ${reference} lunas, tapi belum tersimpan: ${error.message}`, 'error'));
  }

  private settlePending(orderId: string, reference: string, note: string): void {
    this.settle(orderId, (order) => {
      const payment = order.payments.find((entry) => entry.reference === reference)!;
      payment.status = 'paid';
      payment.paidAt = this.now();
      if (note) payment.note = note;
      // Paid in full: any other QR still showing for this order closes, so nobody pays twice.
      if (amountDue(order) === 0) for (const other of order.payments) if (other.status === 'pending') other.status = 'expired';
    });
  }

  /**
   * Records a payment on an order. The payment that clears the order saves together with the order
   * turning paid, so a refused save can never keep the money and leave the order open.
   */
  private settle(orderId: string, change: (order: Order) => void): void {
    const after = structuredClone(this.order(orderId));
    change(after);
    if (amountDue(after) === 0 && after.status !== 'paid') this.finalize(orderId, change);
    else this.store.update((draft) => change(draft.orders.find((entry) => entry.id === orderId)!));
  }

  private findPayment(orderId: string, paymentId: string): { order: Order; payment: Payment } {
    const order = this.order(orderId);
    const payment = order.payments.find((entry) => entry.id === paymentId);
    if (!payment) throw new Error('Pembayaran itu sudah tidak ada.');
    return { order, payment };
  }

  /**
   * The bank app says paid but the callback never came: a supervisor confirms it by hand, with
   * the bank's reference, and the audit log keeps who did it.
   */
  async confirmPayment(orderId: string, paymentId: string, bankReference: string, pin: string): Promise<void> {
    const { order, payment } = this.findPayment(orderId, paymentId);
    if (payment.status !== 'pending') throw new Error(`Pembayaran ini ${PAYMENT_STATUS_LABELS[payment.status].toLowerCase()}.`);
    if (!bankReference.trim()) throw new Error('Isi nomor referensi dari aplikasi bank atau e-wallet.');
    const { approver, token } = await this.approval(pin);
    // The gateway, or a second tap, may have settled it during the PIN check.
    const now = this.findPayment(orderId, paymentId).payment.status;
    if (now !== 'pending') throw new Error(`Pembayaran ini ${PAYMENT_STATUS_LABELS[now].toLowerCase()}.`);
    const note = `Dikonfirmasi oleh ${approver.name} dari ${bankReference.trim()}`;
    this.settlePending(orderId, payment.reference, note);
    this.commit('payment.confirm', `${order.number}: QRIS ${payment.reference} ditandai lunas manual. ${note}.`, () => {}, { amount: payment.amount, branchId: order.branchId, approval: token });
    await this.saved();
  }

  /** Stops a QR that is still waiting, for a customer who walked away or paid another way. */
  cancelPayment(orderId: string, paymentId: string, reason: string): void {
    const { order, payment } = this.findPayment(orderId, paymentId);
    if (payment.status !== 'pending') throw new Error(`Pembayaran ini ${PAYMENT_STATUS_LABELS[payment.status].toLowerCase()}.`);
    if (!reason.trim()) throw new Error('Isi alasan.');
    this.commit(
      'payment.cancel',
      `${order.number}: QRIS ${payment.reference} dibatalkan. ${reason.trim()}.`,
      (draft) => {
        const target = draft.orders.find((entry) => entry.id === orderId)!.payments.find((entry) => entry.id === paymentId)!;
        target.status = 'cancelled';
        target.note = reason.trim();
      },
      { branchId: order.branchId },
    );
    this.gateway.release?.(payment.reference);
  }

  /** Marks every QR past its time as expired. Runs on the telemetry tick and when a page opens. */
  expirePayments(): number {
    const now = this.now();
    const stale = this.state.orders.flatMap((order) => order.payments.filter((payment) => isExpired(payment, now)).map((payment) => ({ order, payment })));
    if (stale.length === 0) return 0;
    this.store.update((draft) => {
      for (const order of draft.orders) for (const payment of order.payments) if (isExpired(payment, now)) payment.status = 'expired';
    });
    return stale.length;
  }

  savePaymentSettings(change: (draft: PaymentSettings) => void, message: string): void {
    this.edit('settings.manage', 'payments.settings', message, (draft) => change(draft.settings.payments));
  }

  cancelOrder(orderId: string): void {
    const order = this.order(orderId);
    if (order.status !== 'open') return;
    if (order.payments.some((payment) => payment.status === 'paid')) throw new Error('Sebagian pesanan ini sudah dibayar. Lakukan refund.');
    for (const payment of order.payments) if (payment.status === 'pending') this.gateway.release?.(payment.reference);
    this.commit('order.void', `Membatalkan ${order.number}.`, (draft) => {
      const target = draft.orders.find((entry) => entry.id === orderId)!;
      target.status = 'void';
      for (const payment of target.payments) if (payment.status === 'pending') payment.status = 'expired';
    }, { branchId: order.branchId });
  }

  /** Paid in full: stock, vouchers, session codes, queue tickets, log and sync. */
  private finalize(orderId: string, change?: (order: Order) => void): void {
    const order = structuredClone(this.order(orderId));
    change?.(order);
    if (order.status === 'paid') return;
    const now = this.now();
    const sessionLines = order.lines.filter((line) => line.kind === 'session');
    const codes: Voucher[] = [];
    if (order.channel === 'cashier') {
      const until = zonedTime(now + 30 * DAY_MS, this.timeZoneOf(null)).date;
      for (const line of sessionLines) {
        for (let i = 0; i < line.qty; i++) {
          codes.push({
            id: this.store.id(),
            code: generateCode('S'),
            kind: 'free',
            value: 0,
            scope: 'single',
            boothIds: this.boothsOfCategory(line.refId),
            maxUses: 1,
            uses: 0,
            validFrom: '',
            validTo: until,
            happyHour: null,
            frameIds: [],
            eventMode: false,
            active: true,
            orderId,
            createdAt: now,
          });
        }
      }
    }
    let tickets = this.state.tickets;
    const numbers: string[] = [];
    let ticketCounter = this.state.counters.ticket;
    if (order.channel === 'cashier' && sessionLines.length) {
      const booths = [...new Set(sessionLines.flatMap((line) => this.boothsOfCategory(line.refId)))];
      if (booths.length) {
        ticketCounter += 1;
        const number = ticketNumber(this.state.settings.queuePrefix, ticketCounter);
        tickets = issueTicket(tickets, { boothIds: booths, checkedIn: true, orderId, email: order.customerEmail }, number, this.store.id(), now);
        numbers.push(number);
      }
    }
    const paid = { ...order, status: 'paid' as const, paidAt: now, sessionVouchers: codes.map((code) => code.code), ticketNumbers: numbers };
    this.commit(
      'order.paid',
      `${order.number} lunas, ${order.lines.map((line) => `${line.qty}× ${line.label}`).join(', ')}.`,
      (draft) => {
        Object.assign(draft.orders.find((entry) => entry.id === orderId)!, paid);
        for (const line of order.lines.filter((entry) => entry.kind === 'merch')) {
          const product = draft.products.find((entry) => entry.id === line.refId);
          if (product) product.stock = Math.max(0, product.stock - line.qty);
        }
        const used = draft.vouchers.find((voucher) => voucher.code === order.voucherCode);
        if (used) used.uses += 1;
        draft.vouchers.unshift(...codes);
        draft.tickets = tickets;
        draft.counters.ticket = ticketCounter;
      },
      { amount: order.total, branchId: order.branchId },
    );
  }

  /** Refunds one line. A supervisor's PIN approves it, and the reason goes on the audit log. */
  async refund(orderId: string, lineId: string, reason: string, pin: string): Promise<Rupiah> {
    this.require('pos.sell');
    const order = this.order(orderId);
    const line = order.lines.find((entry) => entry.id === lineId);
    if (order.status !== 'paid' || !line) throw new Error('Hanya item yang sudah lunas yang bisa di-refund.');
    if (line.refunded) throw new Error('Item itu sudah di-refund.');
    if (!reason.trim()) throw new Error('Isi alasan.');
    const { approver, token } = await this.approval(pin);
    // Checked again after the slow PIN check, so a double tap refunds the line once.
    if (this.order(orderId).lines.find((entry) => entry.id === lineId)?.refunded) throw new Error('Item itu sudah di-refund.');
    const amount = lineNet(line);
    const method = refundMethod(order);
    const refund = { id: this.store.id(), orderId, lineId, amount, reason: reason.trim(), staffId: this.actor()?.id ?? null, supervisorId: approver.id, method, at: this.now() };
    this.commit(
      'order.refund',
      `Refund ${line.label} di ${order.number}: ${reason.trim()}. Disetujui oleh ${approver.name}.`,
      (draft) => {
        const target = draft.orders.find((entry) => entry.id === orderId)!;
        target.lines.find((entry) => entry.id === lineId)!.refunded = true;
        draft.refunds.unshift(refund);
        if (line.kind === 'merch') {
          const product = draft.products.find((entry) => entry.id === line.refId);
          if (product) product.stock += line.qty;
        }
        // A refunded session must not be playable with its receipt code.
        if (line.kind === 'session') {
          let left = line.qty;
          for (const voucher of draft.vouchers) {
            if (left > 0 && voucher.orderId === orderId && voucher.uses === 0 && voucher.active) {
              voucher.active = false;
              left -= 1;
            }
          }
        }
      },
      { amount: -amount, branchId: order.branchId, approval: token },
    );
    await this.saved();
    return amount;
  }

  // ---------- queue ----------

  private queueChange(kind: string, message: string, change: (tickets: Ticket[]) => Ticket[]): void {
    this.require('queue.run');
    this.commit(kind, message, (draft) => {
      draft.tickets = change(draft.tickets);
    });
  }

  issueTicket(input: { boothIds: string[]; name: string; phone: string; email: string; checkedIn: boolean }): Ticket {
    this.require('queue.run');
    const counter = this.state.counters.ticket + 1;
    const number = ticketNumber(this.state.settings.queuePrefix, counter);
    const id = this.store.id();
    this.commit(`queue.issue`, `Menerbitkan tiket ${number}.`, (draft) => {
      draft.tickets = issueTicket(draft.tickets, input, number, id, this.now());
      draft.counters.ticket = counter;
    });
    return this.state.tickets.find((ticket) => ticket.id === id)!;
  }

  callNext(boothId: string): Ticket | null {
    this.require('queue.run');
    const result = callNext(this.state.tickets, boothId, this.now());
    if (!result.called) return null;
    this.commit('queue.call', `${this.boothName(boothId)} memanggil ${result.called.number}.`, (draft) => {
      draft.tickets = callNext(draft.tickets, boothId, this.now()).tickets;
    });
    this.announce(result.called, boothId);
    return result.called;
  }

  recall(ticketId: string): void {
    const ticket = this.state.tickets.find((entry) => entry.id === ticketId)!;
    this.queueChange('queue.recall', `Memanggil ulang ${ticket.number}.`, (tickets) => recallTicket(tickets, ticketId, this.now()));
    this.announce(ticket, ticket.calledBoothId!);
  }

  completeTicket(ticketId: string): void {
    this.queueChange('queue.done', 'Menyelesaikan satu tiket.', (tickets) => completeTicket(tickets, ticketId));
  }

  skipTicket(ticketId: string): void {
    this.queueChange('queue.skip', 'Menandai tiket tidak hadir.', (tickets) => skipTicket(tickets, ticketId));
  }

  reRegister(ticketId: string, place: 'front' | 'back'): void {
    this.queueChange('queue.reregister', `Mengembalikan pelanggan terlambat ke ${place === 'front' ? 'depan' : 'belakang'} antrean.`, (tickets) => reRegister(tickets, ticketId, place));
  }

  moveTicket(ticketId: string, beforeId: string | null): void {
    this.queueChange('queue.move', 'Mengubah urutan antrean.', (tickets) => moveTicket(tickets, ticketId, beforeId));
  }

  checkIn(token: string): Ticket {
    const ticket = this.state.tickets.find((entry) => entry.token === token);
    this.commit('queue.checkin', `${ticket?.number ?? 'Tiket'} sudah check-in.`, (draft) => {
      draft.tickets = checkIn(draft.tickets, token);
    });
    return this.state.tickets.find((entry) => entry.token === token)!;
  }

  /** A ticket scanned at the entrance or typed at a booth: by number, token or check-in link. */
  findTicket(code: string): Ticket {
    return findTicket(this.state.tickets, code);
  }

  /** The entrance scan: a waiting ticket checks in; one already in is left as it is. */
  arrive(code: string): Ticket {
    const ticket = this.findTicket(code);
    return ticket.status === 'waiting' && !ticket.checkedIn ? this.checkIn(ticket.token) : ticket;
  }

  /** The ticket this booth is serving right now, if the queue called one here. */
  servingAt(boothId: string | null): Ticket | null {
    return this.state.tickets.find((ticket) => ticket.status === 'called' && ticket.calledBoothId === boothId) ?? null;
  }

  /** Tells a called customer by WhatsApp or email when they left a contact. */
  private announce(ticket: Ticket, boothId: string): void {
    const body = `Tiket ${ticket.number}: giliran Anda di ${this.boothName(boothId)}.`;
    this.store.update((draft) => {
      if (ticket.phone) draft.notifications.unshift({ id: this.store.id(), channel: 'whatsapp', to: ticket.phone, subject: 'Giliran Anda', body, at: this.now() });
      if (ticket.email) draft.notifications.unshift({ id: this.store.id(), channel: 'email', to: ticket.email, subject: 'Giliran Anda', body, at: this.now() });
    });
  }

  // ---------- booth sessions ----------

  eventAt(boothId: string): string | null {
    const today = zonedTime(this.now(), this.timeZoneOf(boothId)).date;
    return (
      this.state.events.find((event) => (event.boothIds.length === 0 || event.boothIds.includes(boothId)) && (!event.from || event.from <= today) && (!event.to || event.to >= today))?.id ?? null
    );
  }

  /** Redeems a receipt or promo code at a booth, returning the discount it gives on the price. */
  redeemAtBooth(code: string, boothId: string, price: Rupiah): { voucher: Voucher; discount: Rupiah } {
    const check = this.checkVoucher(code, boothId);
    if (!check.ok) throw new Error(check.reason);
    return { voucher: check.voucher, discount: voucherDiscount(check.voucher, price) };
  }

  startSession(input: { boothId: string; mode: SessionMode; price: Rupiah; orderId: string | null; voucherCode: string | null; frameId: string | null }): BoothSession {
    const session: BoothSession = {
      id: this.store.id(),
      boothId: input.boothId,
      branchId: this.branchOf(input.boothId) ?? '',
      mode: input.mode,
      orderId: input.orderId,
      voucherCode: input.voucherCode,
      frameId: input.frameId,
      eventId: this.eventAt(input.boothId),
      price: input.price,
      startedAt: this.now(),
      shotIds: [],
      prints: 0,
      token: uuid().replaceAll('-', ''),
      consent: false,
      email: '',
    };
    this.commit('session.start', `${this.boothName(input.boothId)} memulai sesi ${SESSION_MODES[input.mode].label}.`, (draft) => {
      draft.sessions.unshift(session);
      if (input.voucherCode) {
        const voucher = draft.vouchers.find((entry) => entry.code === input.voucherCode);
        if (voucher) voucher.uses += 1;
      }
    }, { branchId: session.branchId });
    return session;
  }

  attachShot(sessionId: string, shotId: string): void {
    this.store.update((draft) => draft.sessions.find((entry) => entry.id === sessionId)?.shotIds.push(shotId));
  }

  /** Discards incomplete capture files before a customer retries the same paid session. */
  async clearSessionShots(sessionId: string): Promise<void> {
    const session = this.state.sessions.find((entry) => entry.id === sessionId);
    if (!session) return;
    for (const id of session.shotIds) await deleteShot(id);
    this.store.update((draft) => {
      const current = draft.sessions.find((entry) => entry.id === sessionId);
      if (current) current.shotIds = [];
    });
  }

  /** Closes a session with the customer's sharing choice, and emails the link when asked. */
  endSession(sessionId: string, consent: boolean, email: string, deliveryUrl?: string, failureReason?: string): BoothSession {
    const session = this.state.sessions.find((entry) => entry.id === sessionId)!;
    const ended = { ...session, consent, email: deliveryUrl ? email.trim() : '', deliveryUrl, failureReason, endedAt: this.now() };
    this.commit('session.end', `${this.boothName(session.boothId)} ${failureReason ? `menutup sesi gagal: ${failureReason}` : `menyelesaikan sesi${consent ? ', boleh dibagikan' : ''}`}.`, (draft) => {
      Object.assign(draft.sessions.find((entry) => entry.id === sessionId)!, ended);
      if (ended.email) {
        draft.notifications.unshift({
          id: this.store.id(),
          channel: 'email',
          to: ended.email,
          subject: `Foto Anda dari ${this.state.branding.brandName || this.account.business}`,
          body: `Unduh foto Anda: ${this.galleryLink(ended)}`,
          at: this.now(),
        });
      }
    }, { branchId: session.branchId });
    return ended;
  }

  /** Records a phone link restored by staff after the customer has left the booth flow. */
  setSessionDelivery(sessionId: string, deliveryUrl: string): void {
    const session = this.state.sessions.find((entry) => entry.id === sessionId);
    if (!session?.endedAt || session.purgedAt || !session.shotIds.length) throw new Error('Sesi ini tidak bisa dipulihkan.');
    this.commit('session.delivery', `Memulihkan link ponsel untuk sesi ${this.boothName(session.boothId)}.`, (draft) => {
      draft.sessions.find((entry) => entry.id === sessionId)!.deliveryUrl = deliveryUrl;
    }, { branchId: session.branchId });
  }

  private customDomain(): string {
    return this.state.branding.customDomain.trim().replace(/^https?:\/\//, '').replace(/\/$/, '');
  }

  /** The customer's soft-file page, on the client's own domain when one is set. */
  galleryLink(session: Pick<BoothSession, 'token'> & { deliveryUrl?: string }): string {
    if (session.deliveryUrl) return session.deliveryUrl;
    const domain = this.customDomain();
    return domain ? `https://${domain}/g/${session.token}` : `${location.origin}${location.pathname}#g=${session.token}`;
  }

  eventLink(eventId: string): string {
    const domain = this.customDomain();
    return domain ? `https://${domain}/e/${eventId}` : `${location.origin}${location.pathname}#event=${eventId}`;
  }

  // ---------- printing ----------

  /** The first priced size a printer at the booth takes, so a print never goes to a size it lacks. */
  printSizeFor(boothId: string | null): PaperSize {
    const takes = new Set(this.state.printers.filter((printer) => boothId && printer.boothIds.includes(boothId)).flatMap((printer) => printer.sizes));
    const { printPrices } = this.state;
    return (printPrices.find((entry) => takes.has(entry.size)) ?? printPrices.find((entry) => entry.size === '4R') ?? printPrices[0])?.size ?? '4R';
  }

  /**
   * Sends a picture to the booth's printer and counts the paper down. A printer with a serial or a
   * queue prints through the booth computer; when it refuses, the printer is marked in error so the
   * next job goes elsewhere and Devices shows why. `cut` asks for two strips cut from one sheet.
   */
  async print(boothId: string, image: Blob, size: PaperSize, copies: number, sessionId: string | null = null, cut = false): Promise<string> {
    let printer = pickPrinter(this.state.printers, boothId, size);
    if (!printer) {
      const live = await this.printerOnBooth(boothId, size);
      printer = live.printer;
      if (!printer) throw new Error(live.reason || noPrinterReason(this.state.printers, boothId, size));
    }
    if (printer.serial || printer.queue) {
      try {
        await printOnBooth(printer, image, { size, copies, cut });
      } catch (error) {
        const message = (error as Error).message.replace(/\.$/, '');
        // Its own kind, which a booth with no one signed in may record, so the printer log can mark it.
        this.commit('print.failed', `${printer.name} gagal mencetak ${copies}× ${size} untuk ${this.boothName(boothId)}: ${message}`, (draft) => {
          const target = draft.printers.find((entry) => entry.id === printer.id)!;
          Object.assign(target, { status: 'error', error: message, failed: tally(target.failed, this.dateAt(boothId), 1) });
        }, { branchId: this.branchOf(boothId) });
        this.checkAlerts();
        throw error;
      }
    } else {
      await printImage(image, { size, copies });
    }
    this.commit('print', `${printer.name} mencetak ${copies}× ${size} untuk ${this.boothName(boothId)}.`, (draft) => {
      const target = draft.printers.find((entry) => entry.id === printer.id)!;
      // A job that went through proves the printer works, whatever an earlier check stored.
      Object.assign(target, afterPrint(target, copies, this.dateAt(boothId)), { status: 'ok', error: '' });
      const session = draft.sessions.find((entry) => entry.id === sessionId);
      if (session) session.prints += copies;
    }, { branchId: this.branchOf(boothId) });
    this.checkAlerts();
    return printer.name;
  }

  /**
   * The printer the records call offline or in error but the booth computer reports ready. Its status
   * is stored only when staff open Perangkat, so a printer plugged back in stays "error" there until then.
   */
  async printerOnBooth(boothId: string, size: PaperSize): Promise<{ printer: Printer | null; reason: string }> {
    const candidates = this.state.printers.filter((printer) => printer.boothIds.includes(boothId) && printer.sizes.includes(size) && printer.paperLeft > 0 && (printer.serial || printer.queue));
    if (candidates.length === 0) return { printer: null, reason: '' };
    let detected: Awaited<ReturnType<typeof boothPrinters>>;
    try {
      detected = await boothPrinters();
    } catch (error) {
      return { printer: null, reason: `Server booth tidak bisa membaca printer: ${(error as Error).message.replace(/\.$/, '')}` };
    }
    // What the booth computer says now, which names the real cause when the stored status is stale.
    const now = candidates.map((printer) => ({ printer, os: findPrinter(detected.printers, printer) }));
    const ready = now.filter(({ os }) => os && os.state !== 'stopped').sort((a, b) => b.printer.paperLeft - a.printer.paperLeft)[0];
    if (ready) return { printer: ready.printer, reason: '' };
    const { printer, os } = now[0];
    return { printer: null, reason: `${printer.name}: ${os ? os.problem || 'berhenti' : 'tidak terpasang di komputer booth'} (dicek barusan)` };
  }

  /**
   * Reads the booth computer's printers into the records: a stopped printer turns to error, a ready
   * one clears an error the booth computer set, and a DNP takes the prints its driver reports left.
   * Each change goes into the log with its reason. Returns what the booth computer found.
   */
  async syncPrinters(): Promise<Awaited<ReturnType<typeof boothPrinters>>> {
    const detected = await boothPrinters();
    const readings = this.state.printers.flatMap((printer) => {
      if (!(printer.serial || printer.queue)) return [];
      const os = findPrinter(detected.printers, printer);
      const status: 'ok' | 'error' | 'offline' = !os ? 'offline' : os.state === 'stopped' ? 'error' : 'ok';
      const error = !os ? 'Tidak terpasang di komputer booth' : os.problem;
      const paperLeft = printer.brand === 'dnp' && os?.paperLeft != null ? os.paperLeft : printer.paperLeft;
      if (status === printer.status && error === printer.error && paperLeft === printer.paperLeft) return [];
      const what = status !== printer.status || error !== printer.error ? (status === 'ok' ? 'siap' : `${status === 'offline' ? 'offline' : 'error'}: ${error}`) : '';
      const paper = paperLeft !== printer.paperLeft ? `sisa ${paperLeft} lembar` : '';
      return [{ id: printer.id, status, error, paperLeft, note: `${printer.name} ${[what, paper].filter(Boolean).join(', ')}` }];
    });
    if (readings.length > 0) {
      this.commit('printer.status', `${readings.map((reading) => reading.note).join('; ')}.`, (draft) => {
        for (const { note: _note, ...reading } of readings) Object.assign(draft.printers.find((entry) => entry.id === reading.id)!, reading);
      });
      this.checkAlerts();
    }
    return detected;
  }

  // ---------- cameras ----------

  cameraProfile(boothId: string): CameraProfile {
    return this.state.cameras.find((entry) => entry.boothId === boothId) ?? { boothId, driver: 'webcam', preview: { ...DEFAULT_PREVIEW }, capture: { ...DEFAULT_CAPTURE }, secondaryDeviceId: '' };
  }

  /** Saves a booth's camera profiles; this device's camera takes the preview profile at once. */
  saveCameraProfile(profile: CameraProfile): void {
    this.require('devices.manage');
    this.commit('camera.profile', `Menyimpan pengaturan kamera ${this.boothName(profile.boothId)}.`, (draft) => {
      draft.cameras = [...draft.cameras.filter((entry) => entry.boothId !== profile.boothId), profile];
    });
    if (profile.boothId === this.hooks.devicePointId()) void this.camera?.apply('preview', profile.preview).catch(() => {});
  }

  // ---------- telemetry ----------

  heartbeat(boothId: string, camera: CameraState): void {
    const before = this.state.health.find((entry) => entry.boothId === boothId);
    const version = before?.version ?? APP_VERSION;
    const at = zonedTime(this.now(), this.timeZoneOf(boothId));
    const hour = `${at.date}T${String(Math.floor(at.minutes / 60)).padStart(2, '0')}`;
    // At most 120 a hour: a second tab on the same booth must not push it past full.
    const seen = (before?.seen?.[hour] ?? 0) < 120 ? tally(before?.seen, hour, 1, 35 * 24) : before!.seen!;
    this.store.update((draft) => {
      draft.health = [
        ...draft.health.filter((entry) => entry.boothId !== boothId),
        { boothId, lastHeartbeat: this.now(), version, cameraConnected: camera.connected, cameraBattery: camera.battery, online: true, seen },
      ];
    });
    this.checkAlerts();
  }

  boothRefs(): BoothRef[] {
    return this.sites.points.map((point) => ({ id: point.id, name: point.name, branchId: point.locationId }));
  }

  /** Opens and resolves alerts, and notifies the people each new one is routed to. */
  checkAlerts(): void {
    const wanted = wantedAlerts(this.state.printers, this.state.health, this.boothRefs(), this.now());
    const result = reconcileAlerts(this.state.alerts, wanted, this.now(), () => this.store.id());
    const reworded = result.alerts.some((alert, index) => this.state.alerts[index] && alert.message !== this.state.alerts[index].message);
    if (result.opened.length === 0 && result.resolved.length === 0 && !reworded) return;
    const device = this.hooks.devicePointId();
    this.store.update((draft) => {
      draft.alerts = result.alerts.slice(-500);
      for (const alert of result.opened) {
        for (const delivery of routeAlert(alert, draft.rules, draft.staff)) {
          if (delivery.channel === 'popup') continue;
          draft.notifications.unshift({ id: this.store.id(), channel: delivery.channel, to: delivery.to, subject: alert.message, body: `${alert.message} (${this.branchName(alert.branchId)})`, at: this.now() });
        }
        draft.activity.unshift({ id: this.store.id(), at: this.now(), staffId: null, branchId: alert.branchId, kind: `alert.${alert.kind}`, message: alert.message });
      }
      draft.notifications.length = Math.min(draft.notifications.length, 500);
    });
    for (const alert of result.opened) {
      // The popup shows on the booth the alert is about, or on every device for branch-wide ones.
      const popup = routeAlert(alert, this.state.rules, this.state.staff).some((delivery) => delivery.channel === 'popup');
      if (popup && (!alert.boothId || alert.boothId === device || !device)) this.hooks.toast(alert.message, 'warn');
    }
  }

  // ---------- staff assistance ----------

  /** A guest or the booth asks for staff. A request of the same kind still open is returned as is. */
  askForHelp(input: NewHelp): HelpRequest {
    const open = openHelp(this.state.helps, input.boothId, input.category);
    if (open) return open;
    const id = this.store.id();
    this.commit('help.request', `${this.boothName(input.boothId)} minta bantuan: ${HELP_CATEGORIES[input.category]}.`, (draft) => {
      draft.helps = requestHelp(draft.helps, input, id, this.now()).helps;
    }, { branchId: input.branchId });
    return this.state.helps.find((help) => help.id === id)!;
  }

  /** Staff take a waiting request, or close the one they are handling. */
  advanceHelp(id: string): void {
    this.require('booth.run');
    const help = this.state.helps.find((entry) => entry.id === id);
    const actor = this.actor();
    if (!help || !actor) throw new Error('Permintaan bantuan tidak ditemukan.');
    const taking = help.status === 'waiting';
    const what = `${HELP_CATEGORIES[help.category]} di ${this.boothName(help.boothId)}`;
    this.commit(taking ? 'help.accept' : 'help.finish', `${actor.name} ${taking ? 'menangani' : 'menyelesaikan'} permintaan bantuan: ${what}.`, (draft) => {
      draft.helps = advanceHelp(draft.helps, id, actor.id, this.now());
    }, { branchId: help.branchId });
  }

  // ---------- devices ----------

  installedVersion(boothId: string): string {
    return this.state.health.find((entry) => entry.boothId === boothId)?.version ?? APP_VERSION;
  }

  // ---------- faces ----------

  /** Keeps a face crop for AI presets. It follows the photo retention window like every capture. */
  async addFace(image: Blob, boothId: string | null, ticketId: string | null = null): Promise<FaceRecord> {
    const face: FaceRecord = { id: this.store.id(), image: await putBlob(image), boothId, ticketId, name: '', createdAt: this.now() };
    const ticket = this.state.tickets.find((entry) => entry.id === ticketId);
    this.commit('face.capture', `${this.boothName(boothId)} mengambil foto wajah${ticket ? ` untuk tiket ${ticket.number}` : ' untuk preset AI'}.`, (draft) => draft.faces.unshift(face), { branchId: this.branchOf(boothId) });
    return face;
  }

  savePresetPrice(price: Rupiah): void {
    this.edit('settings.manage', 'preset.price', price ? `Preset AI yang dicetak seharga ${formatRupiah(price)}.` : 'Preset AI gratis.', (draft) => {
      draft.settings.presetPrice = price;
    });
  }

  /**
   * Names a face. Anyone can, with no PIN: customers name their own party at the booth. An empty
   * name removes it.
   */
  tagFace(id: string, name: string): void {
    const face = this.state.faces.find((entry) => entry.id === id);
    if (!face) throw new Error('Wajah itu sudah tidak ada.');
    const clean = cleanName(name);
    if (clean === face.name) return;
    this.commit('face.tag', clean ? `Memberi nama wajah ${clean}.` : 'Menghapus nama dari wajah.', (draft) => {
      draft.faces.find((entry) => entry.id === id)!.name = clean;
    }, { branchId: this.branchOf(face.boothId) });
  }

  /** The faces the entrance camera took for one ticket, newest first. */
  facesForTicket(ticketId: string): FaceRecord[] {
    return this.state.faces.filter((face) => face.ticketId === ticketId);
  }

  async deleteFace(id: string): Promise<void> {
    const face = this.state.faces.find((entry) => entry.id === id);
    if (!face) return;
    await deleteBlob(face.image);
    this.commit('face.delete', 'Menghapus satu wajah.', (draft) => {
      draft.faces = draft.faces.filter((entry) => entry.id !== id);
    });
  }

  // ---------- retention ----------

  /** Deletes the files of sessions past the retention window, keeping the sales record. */
  async purgeExpired(): Promise<number> {
    await this.purgeFaces();
    // Shots without a session (Photobooth AI, Edit AI) follow the same window.
    if (this.state.settings.retentionDays > 0) await deleteShotsBefore(this.now() - this.state.settings.retentionDays * DAY_MS);
    const expired = sessionsToPurge(this.state.sessions, this.state.settings.retentionDays, this.now());
    if (expired.length === 0) return 0;
    for (const session of expired) for (const shotId of session.shotIds) await deleteShot(shotId);
    const ids = new Set(expired.map((session) => session.id));
    this.commit('retention.purge', `Menghapus foto ${expired.length} sesi yang lebih lama dari ${this.state.settings.retentionDays} hari.`, (draft) => {
      for (const session of draft.sessions) {
        if (ids.has(session.id)) {
          session.purgedAt = this.now();
          session.shotIds = [];
        }
      }
    });
    return expired.length;
  }

  /** Faces are personal data too: they go when the photos would. */
  private async purgeFaces(): Promise<void> {
    const days = this.state.settings.retentionDays;
    if (days <= 0) return;
    const cutoff = this.now() - days * DAY_MS;
    const old = this.state.faces.filter((face) => face.createdAt < cutoff);
    if (old.length === 0) return;
    for (const face of old) await deleteBlob(face.image);
    const ids = new Set(old.map((face) => face.id));
    this.commit('retention.faces', `Menghapus ${old.length} wajah yang lebih lama dari ${days} hari.`, (draft) => {
      draft.faces = draft.faces.filter((face) => !ids.has(face.id));
    });
  }

  // ---------- generic edits ----------

  /** Small configuration edits (catalogue, printers, frames, ads …) behind one permission check. */
  edit(permission: Permission, kind: string, message: string, change: (draft: OpsState) => void): void {
    this.require(permission);
    this.commit(kind, message, change);
  }
}
