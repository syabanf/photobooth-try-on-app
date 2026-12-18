// Building blocks the business pages share: a page card with actions, tables, badges, money,
// QR codes and file downloads.

import qrcode from 'qrcode-generator';
import { confirmDialog } from '../../dialogs';
import { actionButton, el } from '../../dom';
import type { IconName } from '../../icons';
import { downloadBlob } from '../../render/overlay';
import { formatRupiah } from '../cart';
import { xlsx } from '../encoders';
import { toCsv } from '../reports';
import { localTimeZone, zonedTime } from '../time';

export { actionButton, el };
export const money = formatRupiah;

/** "1 wajah", "3 wajah": Indonesian has no plural form. */
export const count = (n: number, noun: string) => `${n} ${noun}`;

export function dateTime(time: number | undefined): string {
  return time ? new Date(time).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
}

export interface PageParts {
  root: HTMLElement;
  actions: HTMLElement;
  body: HTMLElement;
}

/** The page card every business page sits in: title, description, actions, then the content. */
export function page(title: string, description: string): PageParts {
  const root = el('div', 'card page-card ops-page');
  // The top bar already shows the page name in big type; the card carries only what it is for.
  root.setAttribute('aria-label', title);
  const head = el('header', 'page-head');
  const text = el('div');
  text.append(el('p', 'card-desc', description));
  const actions = el('div', 'page-actions');
  head.append(text, actions);
  const body = el('div', 'ops-body');
  root.append(head, body);
  return { root, actions, body };
}

export function section(title: string, description = ''): { root: HTMLElement; body: HTMLElement; actions: HTMLElement } {
  const root = el('section', 'ops-section');
  const head = el('div', 'ops-section-head');
  const text = el('div');
  text.append(el('h3', 'ops-section-title', title));
  if (description) text.append(el('p', 'card-desc', description));
  const actions = el('div', 'page-actions');
  head.append(text, actions);
  const body = el('div', 'ops-section-body');
  root.append(head, body);
  return { root, body, actions };
}

export type BadgeKind = 'ok' | 'warn' | 'error' | 'info' | 'muted';

export function badge(text: string, kind: BadgeKind = 'muted'): HTMLElement {
  const span = el('span', 'badge ops-badge', text);
  if (kind !== 'muted') span.dataset.kind = kind;
  return span;
}

export interface Column<T> {
  label: string;
  className?: string;
  cell(row: T): Node | string;
}

/** What a person typed or picked to narrow a table, kept so a redraw from new data keeps it. */
interface TableFilter {
  query: string;
  /** Column label → the value picked in its dropdown. */
  picked: Record<string, string>;
}
const tableFilters = new Map<string, TableFilter>();
/** Tables shorter than this show every row without tools. */
const FILTER_FROM = 6;
/** A column gets a dropdown when it has at most this many different values, such as status or method. */
const PICK_UP_TO = 12;

/**
 * A data table in a scroll box, with an empty line when there are no rows. From six rows on, a
 * search box narrows it by any cell, and each column with a few repeated values gets a dropdown.
 */
export function table<T>(columns: Column<T>[], rows: readonly T[], options: { empty?: string; onRow?: (row: T) => void } = {}): HTMLElement {
  const wrap = el('div', 'table-wrap ops-table');
  const tableEl = el('table', 'data-table');
  const head = tableEl.createTHead().insertRow();
  for (const column of columns) {
    const th = el('th', column.className ?? '', column.label);
    th.scope = 'col';
    head.append(th);
  }
  const body = tableEl.createTBody();
  const emptyRow = (text: string) => {
    const tr = body.insertRow();
    const cell = tr.insertCell();
    cell.colSpan = columns.length;
    cell.className = 'cell-empty';
    cell.textContent = text;
    return tr;
  };
  if (rows.length === 0) emptyRow(options.empty ?? 'Belum ada data.');
  /** Each row's element and the text of its cells, for filtering without drawing again. */
  const drawn: { tr: HTMLTableRowElement; texts: string[] }[] = [];
  for (const row of rows) {
    const tr = body.insertRow();
    if (options.onRow) {
      tr.className = 'point-tr';
      tr.addEventListener('click', (event) => {
        if (!(event.target as Element).closest('button, a, input, select')) options.onRow!(row);
      });
    }
    const texts: string[] = [];
    for (const column of columns) {
      const td = tr.insertCell();
      if (column.className) td.className = column.className;
      const content = column.cell(row);
      td.append(content);
      texts.push(cellText(content));
    }
    drawn.push({ tr, texts });
  }
  if (rows.length >= FILTER_FROM) wrap.append(tableTools(pickLabels(columns), drawn, () => emptyRow('Tidak ada baris yang cocok dengan saringan.')));
  wrap.append(tableEl);
  return wrap;
}

const cellText = (content: string | Node) => (typeof content === 'string' ? content : (content.textContent ?? '')).trim();
/** Labels of the columns to offer a picker for; null for number columns, which the search box covers. */
const pickLabels = <T>(columns: readonly Column<T>[]) => columns.map((column) => (column.className?.includes('num') ? null : column.label));

/** Whether a row's cell texts pass the search box and the pickers. */
function passes(filter: TableFilter, labels: readonly (string | null)[], texts: readonly string[]): boolean {
  const line = texts.join(' ').toLowerCase();
  return filter.query.toLowerCase().split(/\s+/).every((word) => line.includes(word)) && labels.every((label, at) => label === null || !filter.picked[label] || texts[at] === filter.picked[label]);
}

/** The rows a table's own search box and pickers keep, for an export of more rows than the table draws. */
export function filteredRows<T>(columns: readonly Column<T>[], rows: readonly T[]): readonly T[] {
  const labels = pickLabels(columns);
  const filter = tableFilters.get(labels.join('|'));
  if (!filter || rows.length < FILTER_FROM) return rows;
  return rows.filter((row) => passes(filter, labels, columns.map((column) => cellText(column.cell(row)))));
}

function tableTools(labels: (string | null)[], drawn: { tr: HTMLTableRowElement; texts: string[] }[], noMatch: () => HTMLTableRowElement): HTMLElement {
  const key = labels.join('|');
  const filter = tableFilters.get(key) ?? { query: '', picked: {} };
  tableFilters.set(key, filter);
  const tools = el('div', 'table-tools');
  const search = el('input', 'input table-search');
  search.type = 'search';
  search.placeholder = 'Saring tabel ini';
  search.setAttribute('aria-label', 'Saring tabel ini');
  search.value = filter.query;
  tools.append(search);

  const picks: HTMLSelectElement[] = [];
  labels.forEach((label, at) => {
    if (label === null) return;
    const values = [...new Set(drawn.map((entry) => entry.texts[at]).filter(Boolean))];
    // A column of mostly different values (numbers, times, names of orders) is for the search box.
    if (values.length < 2 || values.length > PICK_UP_TO || values.length === drawn.length) {
      delete filter.picked[label];
      return;
    }
    const select = el('select', 'input select table-pick');
    select.setAttribute('aria-label', `Saring ${label}`);
    select.add(new Option(`Semua ${label.toLowerCase()}`, ''));
    for (const value of values.sort((a, b) => a.localeCompare(b, 'id'))) select.add(new Option(value, value, false, value === filter.picked[label]));
    if (!values.includes(filter.picked[label] ?? '')) delete filter.picked[label];
    picks.push(select);
    tools.append(select);
    select.addEventListener('change', () => {
      if (select.value) filter.picked[label] = select.value;
      else delete filter.picked[label];
      apply();
    });
  });

  const count = el('span', 'table-count');
  const clear = actionButton('Hapus saringan', 'btn btn-ghost btn-sm');
  clear.addEventListener('click', () => {
    filter.query = '';
    filter.picked = {};
    search.value = '';
    for (const select of picks) select.value = '';
    apply();
  });
  tools.append(count, clear);

  let none: HTMLTableRowElement | null = null;
  function apply(): void {
    let shown = 0;
    for (const { tr, texts } of drawn) {
      const keep = passes(filter, labels, texts);
      tr.hidden = !keep;
      if (keep) shown += 1;
    }
    const narrowed = shown < drawn.length;
    count.textContent = narrowed ? `${shown.toLocaleString('id-ID')} dari ${drawn.length.toLocaleString('id-ID')} baris` : `${drawn.length.toLocaleString('id-ID')} baris`;
    clear.hidden = !filter.query && picks.every((select) => !select.value);
    if (shown === 0 && !none) none = noMatch();
    if (none) none.hidden = shown > 0;
  }
  search.addEventListener('input', () => {
    filter.query = search.value;
    apply();
  });
  apply();
  return tools;
}

/** A row of pill buttons. */
export function pills<T extends string>(options: readonly { value: T; label: string }[], active: T, onPick: (value: T) => void): HTMLElement {
  const group = el('div', 'pill-tabs');
  for (const option of options) {
    const button = el('button', `pill-tab${option.value === active ? ' is-active' : ''}`, option.label);
    button.type = 'button';
    button.addEventListener('click', () => onPick(option.value));
    group.append(button);
  }
  return group;
}

/** A button that runs an action and shows its error in a toast-like line under the page title. */
export function act(label: string, className: string, run: () => unknown | Promise<unknown>, iconName?: IconName): HTMLButtonElement {
  const button = actionButton(label, className, iconName);
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      await run();
    } catch (error) {
      notice((error as Error)?.message ?? String(error), 'error');
    } finally {
      button.disabled = false;
    }
  });
  return button;
}

/** Asks before a destructive action, then runs it. */
export function confirmAct(label: string, className: string, question: string, detail: string, run: () => unknown, iconName?: IconName): HTMLButtonElement {
  const button = actionButton(label, className, iconName);
  button.addEventListener('click', () =>
    confirmDialog({ title: question, message: detail, confirmLabel: label, run: async () => void (await run()) }),
  );
  return button;
}

let noticeTimer = 0;

/** A short message at the bottom of the screen: confirmations, errors, alerts. */
export function notice(message: string, kind: 'info' | 'ok' | 'warn' | 'error' = 'info'): void {
  let box = document.querySelector<HTMLElement>('#opsNotice');
  if (!box) {
    box = el('div', 'ops-notice');
    box.id = 'opsNotice';
    box.setAttribute('role', 'status');
    box.title = 'Ketuk untuk menutup';
    box.addEventListener('click', () => (box!.hidden = true));
    document.body.append(box);
  }
  box.textContent = message;
  box.dataset.kind = kind;
  box.hidden = false;
  clearTimeout(noticeTimer);
  // A problem stays until someone taps it away; good news fades on its own.
  if (kind !== 'error' && kind !== 'warn') noticeTimer = window.setTimeout(() => (box!.hidden = true), 3500);
}

/** A QR code as a crisp canvas. */
/** Midtrans Snap's payment page, which a payment carries in place of a QR when the booth uses Snap. */
export function isCheckoutPage(code: string): boolean {
  return /^https:\/\/app\.(sandbox\.)?midtrans\.com\/snap\//.test(code);
}

/**
 * What the guest scans to pay: the QRIS code, or Midtrans's own Snap page, which draws the QR
 * itself (accounts where QRIS runs through Snap's other_qris channel).
 */
export function payCode(code: string, size = 220): HTMLElement {
  if (!isCheckoutPage(code)) return qrCanvas(code, size);
  const frame = el('iframe', 'pay-checkout');
  frame.src = code;
  frame.title = 'Pembayaran QRIS Midtrans';
  frame.setAttribute('allow', 'clipboard-write');
  frame.style.setProperty('--pay-size', `${size}px`);
  return frame;
}

export function qrCanvas(text: string, size = 220): HTMLCanvasElement {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const count = qr.getModuleCount();
  const quiet = 4;
  const scale = Math.max(1, Math.floor(size / (count + quiet * 2)));
  const canvas = el('canvas', 'qr');
  canvas.width = canvas.height = (count + quiet * 2) * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  for (let r = 0; r < count; r++) for (let c = 0; c < count; c++) if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Kode QR');
  return canvas;
}

export function downloadText(text: string, name: string, type = 'text/csv'): void {
  downloadBlob(new Blob([`﻿${text}`], { type: `${type};charset=utf-8` }), name);
}

export function downloadBytes(bytes: Uint8Array, name: string, type: string): void {
  downloadBlob(new Blob([bytes as BlobPart], { type }), name);
}

/** CSV and, with a sheet name, XLSX buttons for one table's rows, read when a button is pressed. */
export function exportButtons(actions: HTMLElement, file: string, headers: readonly string[], rows: () => readonly (readonly (string | number)[])[], sheet?: string): void {
  actions.append(act('CSV', 'btn btn-outline btn-sm', () => downloadText(toCsv(headers, rows()), `${file}.csv`), 'download'));
  if (sheet) actions.append(act('XLSX', 'btn btn-outline btn-sm', () => downloadBytes(xlsx(sheet, headers, rows()), `${file}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), 'download'));
}

export function fileInput(accept: string, onFile: (file: File) => void): HTMLInputElement {
  const input = el('input');
  input.type = 'file';
  input.accept = accept;
  input.hidden = true;
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) onFile(file);
    input.value = '';
  });
  return input;
}

/** A tile, a row or a bar that opens the records behind it, by mouse, keyboard or screen reader. */
export function drillable<T extends HTMLElement>(element: T, open: () => void, what: string): T {
  element.classList.add('is-drill');
  element.tabIndex = 0;
  element.setAttribute('role', 'button');
  element.setAttribute('aria-label', `${what}. Buka datanya.`);
  element.addEventListener('click', open);
  element.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    open();
  });
  return element;
}

/** A number on a page. With `onClick` the tile opens the records behind it. */
export interface Stat {
  label: string;
  value: string;
  hint?: string;
  onClick?: () => void;
}

export function statRow(stats: Stat[]): HTMLElement {
  const row = el('div', 'stat-row ops-stats');
  for (const stat of stats) {
    const card = el('div', 'stat');
    if (stat.onClick) drillable(card, stat.onClick, `${stat.label}: ${stat.value}`);
    const text = el('div', 'stat-text');
    text.append(el('p', 'stat-label', stat.label), el('p', 'stat-value', stat.value));
    if (stat.hint) text.append(el('p', 'stat-hint', stat.hint));
    card.append(text);
    row.append(card);
  }
  return row;
}

/** Reads a whole-rupiah amount typed with or without separators. */
export function parseAmount(text: string): number {
  const digits = String(text).replace(/[^\d-]/g, '');
  return digits ? Number(digits) : 0;
}

/** A from–to day pick, kept in `range` so a redraw keeps it. */
export interface DayRange {
  from: string;
  to: string;
}

/** Two date fields, Dari tanggal and Sampai tanggal; each change redraws the page. */
export function dateRange(range: DayRange, redraw: () => void): HTMLElement {
  const dates = el('div', 'date-range');
  for (const [key, label] of [['from', 'Dari tanggal'], ['to', 'Sampai tanggal']] as const) {
    const input = el('input', 'input');
    input.type = 'date';
    input.value = range[key];
    input.setAttribute('aria-label', label);
    input.addEventListener('change', () => {
      range[key] = input.value;
      redraw();
    });
    dates.append(input);
  }
  return dates;
}

const zone = localTimeZone();

/** Whether a time, or a YYYY-MM-DD day, falls inside the range, in the venue's time zone. */
export function inRange(range: DayRange, when: number | string): boolean {
  const day = typeof when === 'string' ? when : zonedTime(when, zone).date;
  return (!range.from || day >= range.from) && (!range.to || day <= range.to);
}
