// The booth business: every record the booth client, the cashier, the queue and the cloud
// dashboard share. Branches are the account's locations and booths are its points.

import type { Permission } from './access';

/** Whole rupiah. Every amount in the app is an integer, so totals never drift. */
export type Rupiah = number;

// ---------- catalogue ----------

export type SessionMode = 'strip' | 'gif' | 'video' | 'live' | 'vintage';

export const SESSION_MODES: Record<SessionMode, { label: string; detail: string }> = {
  strip: { label: 'Photo strip', detail: 'Beberapa foto berjeda, dicetak di satu lembar' },
  gif: { label: 'GIF', detail: 'Rangkaian foto yang berputar ulang' },
  video: { label: 'Video booth', detail: 'Klip 8 detik' },
  live: { label: 'Live photo', detail: 'Foto diam dengan klip 3 detik' },
  vintage: { label: 'Original / vintage', detail: 'Nuansa film hangat, dicetak' },
};

/** A kind of booth (photobox, studio, 360), each with its own price per mode. */
export interface BoothCategory {
  id: string;
  name: string;
  prices: Partial<Record<SessionMode, Rupiah>>;
}

export type PaperSize = '2R' | '3R' | '4R' | '5R' | '6R' | '8R' | 'A4' | 'A3' | 'panoramic' | 'custom';

export interface PrintPrice {
  size: PaperSize;
  price: Rupiah;
}

export interface Product {
  id: string;
  name: string;
  sku: string;
  price: Rupiah;
  stock: number;
}

export interface DiscountPreset {
  id: string;
  name: string;
  kind: 'percent' | 'amount';
  value: number;
}

/** Per-booth settings that the account's point record does not carry. */
export interface BoothProfile {
  pointId: string;
  categoryId: string;
  /** IANA zone, so vouchers and reports follow the booth's own clock overseas. */
  timeZone: string;
  modes: SessionMode[];
}

// ---------- vouchers ----------

export interface HappyHour {
  /** 0 = Sunday, as Date.getDay. */
  days: number[];
  /** "HH:MM" in the booth's time zone. */
  start: string;
  end: string;
}

export interface Voucher {
  id: string;
  code: string;
  kind: 'percent' | 'amount' | 'free';
  value: number;
  /** single: one session anywhere it applies. multi: reusable up to maxUses across booths. */
  scope: 'single' | 'multi';
  /** Empty means every booth. */
  boothIds: string[];
  maxUses: number;
  uses: number;
  /** "YYYY-MM-DD" in the booth's time zone, inclusive. Empty means open-ended. */
  validFrom: string;
  validTo: string;
  happyHour: HappyHour | null;
  /** Frames only this voucher unlocks. */
  frameIds: string[];
  /** Free event mode: every session at the booths is free while the voucher is valid. */
  eventMode: boolean;
  active: boolean;
  /** Set for codes printed on a cashier receipt for one paid session. */
  orderId?: string;
  createdAt: number;
}

// ---------- orders and money ----------

export type LineKind = 'session' | 'print' | 'merch' | 'reprint' | 'preset';

export interface OrderLine {
  id: string;
  kind: LineKind;
  label: string;
  /** Category id for sessions, size for prints, product id for merch, shot id for reprints. */
  refId: string;
  mode?: SessionMode;
  size?: PaperSize;
  unitPrice: Rupiah;
  qty: number;
  /** Discount spread onto this line from presets and vouchers. */
  discount: Rupiah;
  refunded: boolean;
}

export type PaymentMethod = 'cash' | 'qris' | 'card' | 'ewallet';

export const PAYMENT_METHODS: PaymentMethod[] = ['cash', 'qris', 'card', 'ewallet'];

export const PAYMENT_LABELS: Record<PaymentMethod, string> = {
  cash: 'Tunai',
  qris: 'QRIS',
  card: 'Kartu',
  ewallet: 'E-wallet',
};

export type PaymentStatus = 'pending' | 'paid' | 'expired' | 'failed' | 'cancelled';

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  pending: 'Menunggu',
  paid: 'Lunas',
  expired: 'Kedaluwarsa',
  failed: 'Gagal',
  cancelled: 'Dibatalkan',
};

export interface Payment {
  id: string;
  method: PaymentMethod;
  amount: Rupiah;
  status: PaymentStatus;
  /** Gateway order id, EDC approval code or e-wallet reference. */
  reference: string;
  gateway?: string;
  qrString?: string;
  /** Rupiah the customer pays on top of `amount`, so the bank notification names one order. */
  uniqueCode?: Rupiah;
  /** When a pending QR stops being valid. */
  expiresAt?: number;
  tendered?: Rupiah;
  /** The e-wallet brand, or the EDC terminal, the payment went through. */
  wallet?: string;
  terminalId?: string;
  /** The processing fee (MDR) at the rate set when the payment was made. */
  fee?: Rupiah;
  /** Why it was cancelled, or who confirmed it by hand. */
  note?: string;
  createdAt: number;
  paidAt?: number;
}

export interface PaymentMethodRule {
  enabled: boolean;
  /** Where the method is offered. */
  cashier: boolean;
  booth: boolean;
  /** Processing fee as a percentage, such as 0.7 for QRIS MDR. */
  feePercent: number;
}

export interface GatewaySettings {
  /** `static` is the shop's own QRIS: no gateway, the booth computer matches bank notifications. */
  provider: 'midtrans' | 'xendit' | 'doku' | 'static';
  mode: 'sandbox' | 'production';
  merchantId: string;
  /** The browser-safe client key. The server key never belongs in the app. */
  clientKey: string;
  qrExpiryMinutes: number;
  /** The shop's static QRIS string, for the `static` provider. */
  staticQris: string;
  /** Add a unique code to every QR, or only when two waiting QRs would ask for the same total. */
  uniqueCode: 'collision' | 'always';
  /** Off for acquirers that only notify on a typed amount (GoPay Merchant): the customer types it. */
  lockAmount: boolean;
}

export interface Terminal {
  id: string;
  name: string;
  branchId: string;
  provider: string;
}

export interface PaymentSettings {
  gateway: GatewaySettings;
  methods: Record<PaymentMethod, PaymentMethodRule>;
  /** E-wallet brands the till can record, such as GoPay or OVO. */
  wallets: string[];
  terminals: Terminal[];
}

export type Channel = 'cashier' | 'booth';

export interface Order {
  id: string;
  number: string;
  channel: Channel;
  branchId: string;
  boothId: string | null;
  staffId: string | null;
  shiftId: string | null;
  lines: OrderLine[];
  presetId: string | null;
  voucherCode: string | null;
  subtotal: Rupiah;
  discount: Rupiah;
  total: Rupiah;
  payments: Payment[];
  status: 'open' | 'paid' | 'void';
  /** Codes printed on the receipt, one per session line, that unlock the session at a booth. */
  sessionVouchers: string[];
  ticketNumbers: string[];
  customerEmail: string;
  createdAt: number;
  paidAt?: number;
}

export interface Refund {
  id: string;
  orderId: string;
  lineId: string;
  amount: Rupiah;
  reason: string;
  staffId: string | null;
  supervisorId: string;
  method: PaymentMethod;
  at: number;
}

export interface Shift {
  id: string;
  branchId: string;
  staffId: string | null;
  openedAt: number;
  openingCash: Rupiah;
  closedAt?: number;
  countedCash?: Rupiah;
}

// ---------- booth sessions and delivery ----------

export interface Effects {
  filter: 'none' | 'mono' | 'warm' | 'cool' | 'vintage' | 'vivid';
  mirror: boolean;
  zoom: number;
  brightness: number;
  contrast: number;
  saturation: number;
}

export const NO_EFFECTS: Effects = { filter: 'none', mirror: true, zoom: 1, brightness: 100, contrast: 100, saturation: 100 };

export interface BoothSession {
  id: string;
  boothId: string;
  branchId: string;
  mode: SessionMode;
  orderId: string | null;
  voucherCode: string | null;
  frameId: string | null;
  eventId: string | null;
  price: Rupiah;
  startedAt: number;
  endedAt?: number;
  /** The public photo-server link, set only after every customer file is uploaded. */
  deliveryUrl?: string;
  /** Set when a capture could not be completed and staff closed the session. */
  failureReason?: string;
  /** Gallery shot ids: photos, GIF, clips and the BTS recording. */
  shotIds: string[];
  prints: number;
  /** Opens the customer's soft-file page. */
  token: string;
  consent: boolean;
  email: string;
  purgedAt?: number;
}

export interface GalleryEvent {
  id: string;
  name: string;
  boothIds: string[];
  from: string;
  to: string;
}

// ---------- queue ----------

export type TicketStatus = 'waiting' | 'called' | 'done' | 'skipped';

export interface Ticket {
  id: string;
  number: string;
  token: string;
  /** Booths this customer is waiting for; the first one free calls them. */
  boothIds: string[];
  status: TicketStatus;
  /** Sort key; lower is served first. */
  position: number;
  checkedIn: boolean;
  calledBoothId: string | null;
  calledAt?: number;
  recalls: number;
  name: string;
  phone: string;
  email: string;
  orderId: string | null;
  createdAt: number;
}

// ---------- printing and devices ----------

export interface Printer {
  id: string;
  name: string;
  /** DNP reports paper left through its SDK; other brands count down from a manual count. */
  brand: 'dnp' | 'other';
  boothIds: string[];
  sizes: PaperSize[];
  paperLeft: number;
  lowThreshold: number;
  status: 'ok' | 'error' | 'offline';
  error: string;
  /** The USB serial on the printer's label. With it, or the queue, jobs go to the booth computer's print system. */
  serial?: string;
  /** The OS print queue on the booth computer. Neither set: the browser's print dialog. */
  queue?: string;
  /** Sheets printed and jobs that failed, by "YYYY-MM-DD" at the booth, the last 120 days. */
  printed?: Record<string, number>;
  failed?: Record<string, number>;
  /** What one sheet costs in paper and ribbon, for the cost per print in Laporan. */
  sheetCost?: Rupiah;
}

export interface CameraSettings {
  iso: number;
  aperture: number;
  shutter: string;
  whiteBalance: 'auto' | 'daylight' | 'cloudy' | 'tungsten' | 'fluorescent' | 'flash';
  exposureComp: number;
  pictureStyle: 'standard' | 'portrait' | 'landscape' | 'neutral' | 'faithful' | 'monochrome';
}

/** How the booth reaches a DSLR: Canon's network API on the camera, or digiCamControl over USB. */
export type DslrProtocol = 'ccapi' | 'digicam';

export interface DslrLink {
  protocol: DslrProtocol;
  /** The camera's address on the venue network (CCAPI), or the PC running digiCamControl. */
  host: string;
  port: number;
}

/** What the booth uses the DSLR for. Each one the camera cannot do stays off. */
export interface DslrFeatures {
  /** The camera's live view is the booth's preview. */
  liveView: boolean;
  /** Photos come from the DSLR at full resolution instead of the preview frame. */
  capture: boolean;
  /** The preview and capture profiles (ISO, aperture, shutter, white balance) go to the camera. */
  settings: boolean;
  /** Focus before each shot. */
  autofocus: boolean;
  /** The battery level shows on Devices and raises an alert when it runs low. */
  battery: boolean;
}

export interface DslrSetup {
  link: DslrLink;
  features: DslrFeatures;
  /** The model the camera reported when the booth tested the connection. */
  model: string;
}

export interface CameraProfile {
  boothId: string;
  /** webcam: the browser camera; dslr: a real DSLR; edsdk: the simulator that stands in for one. */
  driver: 'webcam' | 'edsdk' | 'dslr';
  dslr?: DslrSetup;
  preview: CameraSettings;
  capture: CameraSettings;
  secondaryDeviceId: string;
}

export interface BoothHealth {
  boothId: string;
  lastHeartbeat: number;
  version: string;
  cameraConnected: boolean;
  cameraBattery: number | null;
  online: boolean;
  /** Heartbeats by "YYYY-MM-DDTHH" at the booth, the last 35 days. One every 30 seconds fills an hour at 120. */
  seen?: Record<string, number>;
}

export type AlertKind = 'low-paper' | 'printer-error' | 'camera-disconnected' | 'camera-battery' | 'booth-offline';

export const ALERT_LABELS: Record<AlertKind, string> = {
  'low-paper': 'Kertas menipis',
  'printer-error': 'Printer bermasalah',
  'camera-disconnected': 'Kamera terputus',
  'camera-battery': 'Baterai kamera lemah',
  'booth-offline': 'Booth offline',
};

export interface Alert {
  id: string;
  kind: AlertKind;
  /** What the alert is about, so the same problem is never raised twice while open. */
  subject: string;
  branchId: string | null;
  boothId: string | null;
  message: string;
  openedAt: number;
  resolvedAt?: number;
}

export type NotifyChannel = 'popup' | 'email' | 'whatsapp';

export interface RoutingRule {
  id: string;
  /** null = every branch. */
  branchId: string | null;
  kinds: AlertKind[];
  channels: NotifyChannel[];
  /** 'owner', 'on-duty' or a staff id. */
  recipients: string[];
}

export interface Notification {
  id: string;
  channel: 'email' | 'whatsapp';
  to: string;
  subject: string;
  body: string;
  at: number;
}

// ---------- staff assistance ----------

export type HelpCategory = 'screen' | 'payment' | 'photo' | 'print';
export type HelpStatus = 'waiting' | 'handling' | 'done';

/** A guest at a booth asked for a staff member, or the booth asked for them after an error. */
export interface HelpRequest {
  id: string;
  at: number;
  boothId: string | null;
  branchId: string | null;
  category: HelpCategory;
  /** The guest screen the request came from, in words. */
  screen: string;
  orderId: string | null;
  /** What the booth knew: payment, printer, camera, the last error. */
  detail: string;
  status: HelpStatus;
  /** Who took it. */
  staffId: string | null;
  history: { at: number; staffId: string | null; status: HelpStatus }[];
}

// ---------- people ----------

export type Role = 'owner' | 'admin' | 'supervisor' | 'cashier' | 'operator';

export interface Staff {
  id: string;
  name: string;
  role: Role;
  /** Branches this person sees. Empty means all. */
  branchIds: string[];
  pinHash: string;
  pinSalt: string;
  email: string;
  phone: string;
  onDuty: boolean;
  active: boolean;
}

// ---------- content ----------

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Frame {
  id: string;
  name: string;
  category: string;
  size: PaperSize;
  /** PNG with transparent holes where the photos go. */
  image: string;
  width: number;
  height: number;
  slots: Rect[];
  active: boolean;
}

export interface Branding {
  brandName: string;
  logo: string;
  accent: string;
  ink: string;
  background: string;
  welcome: string;
  thanks: string;
  instagram: string;
  tiktok: string;
  website: string;
  customDomain: string;
}

/** A face cropped from the camera for AI presets, kept until the retention window ends. */
export interface FaceRecord {
  id: string;
  /** Blob id of the JPEG crop. */
  image: string;
  boothId: string | null;
  /** The queue ticket scanned when the entrance camera took this face, so a group finds its own. */
  ticketId: string | null;
  /** Who this is, typed by staff or by the customer. Empty until someone names it. */
  name: string;
  createdAt: number;
}

export type PresetLayout = 'scene' | 'cover' | 'polaroid' | 'poster' | 'pass' | 'squad' | 'frame';

/** A template the captured faces fill, drawn on the device. */
export interface Preset {
  id: string;
  name: string;
  layout: PresetLayout;
  /** Kept from templates made for the former AI redraw; nothing reads it now. */
  prompt: string;
  /** For the scene layout: the Dusun Bambu photo behind the faces. */
  scene?: string;
  /** For the frame layout: the uploaded frame whose windows hold the faces. */
  frameId: string | null;
  active: boolean;
  builtIn: boolean;
}

/** A place Edit AI can put people in: a backdrop photo sent along as a reference, or words. */
export interface AiPlace {
  id: string;
  label: string;
  /** A backdrop id from src/backgrounds.ts whose photo goes to the model; null for a described place. */
  backgroundId: string | null;
  /** The place in words, used when there is no photo. */
  prompt: string;
  active: boolean;
  /** A photo on the face-generate server (/api/facegen/backgrounds/...), the same list Photobooth AI shows. */
  photoUrl?: string;
}

/** One booth's own choices, set in the booth wizard. Lists hold what is switched off, so new items start on. */
export interface BoothSetup {
  hiddenLayouts: string[];
  hiddenBackgrounds: string[];
  aiEnabled: boolean;
  hiddenAiPlaces: string[];
}

/**
 * What the photobooth offers guests. The top-level lists are the default for booths without a setup of
 * their own; `booths` holds each booth's own, by point id. `aiPlaces` is the library every booth picks from.
 */
export interface BoothContent {
  hiddenLayouts: string[];
  hiddenBackgrounds: string[];
  aiEnabled: boolean;
  aiPlaces: AiPlace[];
  booths: Record<string, BoothSetup>;
}

export interface AdItem {
  id: string;
  name: string;
  kind: 'image' | 'video';
  src: string;
  seconds: number;
  active: boolean;
}

export interface ActivityEntry {
  id: string;
  at: number;
  staffId: string | null;
  branchId: string | null;
  kind: string;
  message: string;
  amount?: Rupiah;
}

/** A CCTV or IP camera watched from the Kamera & CCTV page, by its MJPEG or video link. */
export interface CctvCamera {
  id: string;
  name: string;
  /** The booth it watches, or null for a general view of the place. */
  boothId: string | null;
  url: string;
  format: 'mjpeg' | 'video';
}

export interface Settings {
  shiftsEnabled: boolean;
  retentionDays: number;
  payments: PaymentSettings;
  idleSeconds: number;
  adsEnabled: boolean;
  receiptFooter: string;
  queuePrefix: string;
  /** Which faces the booth's face page lists: every face kept, or only this customer's. */
  faceLibrary: 'all' | 'visit';
  /** What a printed AI preset costs at the booth. 0 makes them free. */
  presetPrice: Rupiah;
  /** Roles the owner gave different permissions on the Roles page. */
  rolePermissions: Partial<Record<Role, Permission[]>>;
}

/** Everything the business keeps, stored per workspace. */
export interface OpsState {
  version: 1;
  categories: BoothCategory[];
  printPrices: PrintPrice[];
  products: Product[];
  presets: DiscountPreset[];
  booths: BoothProfile[];
  vouchers: Voucher[];
  orders: Order[];
  refunds: Refund[];
  shifts: Shift[];
  sessions: BoothSession[];
  events: GalleryEvent[];
  tickets: Ticket[];
  printers: Printer[];
  cameras: CameraProfile[];
  cctv: CctvCamera[];
  health: BoothHealth[];
  alerts: Alert[];
  rules: RoutingRule[];
  notifications: Notification[];
  helps: HelpRequest[];
  staff: Staff[];
  frames: Frame[];
  faces: FaceRecord[];
  aiPresets: Preset[];
  boothContent: BoothContent;
  branding: Branding;
  ads: AdItem[];
  activity: ActivityEntry[];
  settings: Settings;
  counters: { order: number; ticket: number };
}
