// Panduan as a walk-through: the Panduan button in the top bar runs the steps of the page on screen
// (guide.ts) one at a time. Each [word] in a step is a button, tab, field or menu item; the tour
// rings it on the page and dims the rest. Clicking the ringed control moves to the next step, so
// staff practise on the real page.

import { GUIDES } from './guide';
import { el } from './kit';
import type { View } from '../../ui';

const CLICKABLE = 'button, a, summary, select, input, [role="tab"], .pill-tab';

const visible = (node: HTMLElement) => {
  const box = node.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && !node.closest('[hidden]');
};

/** The control a step names: by its text, its aria-label or placeholder, or a select that offers it. */
function controlFor(label: string): HTMLElement | null {
  const want = label.trim().toLowerCase();
  const nodes = [...document.querySelectorAll<HTMLElement>(CLICKABLE)].filter(visible);
  // A dialog on top owns the screen, so its controls come first.
  nodes.sort((a, b) => Number(!!b.closest('dialog[open]')) - Number(!!a.closest('dialog[open]')));
  return (
    nodes.find((node) => {
      const text = (node.textContent ?? '').trim().toLowerCase();
      const name = (node.getAttribute('aria-label') ?? (node as HTMLInputElement).placeholder ?? '').toLowerCase();
      return text === want || name === want;
    }) ??
    nodes.find((node) => node instanceof HTMLSelectElement && [...node.options].some((option) => option.text.toLowerCase() === want)) ??
    nodes.find((node) => (node.textContent ?? '').trim().toLowerCase().startsWith(want)) ??
    null
  );
}

const labelsOf = (step: string) => [...step.matchAll(/\[([^\]]+)\]/g)].map((match) => match[1]);

let running: (() => void) | null = null;

/** Starts the walk-through for `view`. Returns false when that page has no guide. */
export function startTour(view: View): boolean {
  const guide = GUIDES.find((entry) => entry.view === view);
  if (!guide) return false;
  running?.();

  const layer = el('div', 'tour-layer');
  const tip = el('div', 'tour-tip');
  document.body.append(layer, tip);
  let at = 0;
  let rings: HTMLElement[] = [];
  let targets: HTMLElement[] = [];

  const onTarget = (event: Event) => {
    if (!targets.some((target) => target.contains(event.target as Node))) return;
    // The page reacts to the click first; the next step looks for its control afterwards.
    setTimeout(() => (at < guide.steps.length - 1 ? go(at + 1) : stop()), 350);
  };

  function place(): void {
    rings.forEach((ring) => ring.remove());
    rings = targets.map((target) => {
      const box = target.getBoundingClientRect();
      const ring = el('div', 'tour-ring');
      Object.assign(ring.style, { top: `${box.top - 6}px`, left: `${box.left - 6}px`, width: `${box.width + 12}px`, height: `${box.height + 12}px` });
      document.body.append(ring);
      return ring;
    });
    layer.classList.toggle('is-dim', rings.length === 0);
    const first = targets[0]?.getBoundingClientRect();
    const width = Math.min(360, window.innerWidth - 32);
    if (!first) {
      Object.assign(tip.style, { top: '50%', left: '50%', transform: 'translate(-50%, -50%)', width: `${width}px` });
      return;
    }
    const below = first.bottom + 16 + tip.offsetHeight < window.innerHeight;
    const top = below ? first.bottom + 16 : Math.max(16, first.top - 16 - tip.offsetHeight);
    const left = Math.min(Math.max(16, first.left), window.innerWidth - width - 16);
    Object.assign(tip.style, { top: `${top}px`, left: `${left}px`, transform: 'none', width: `${width}px` });
  }

  function go(index: number): void {
    at = index;
    const step = guide!.steps[at];
    targets = labelsOf(step).map(controlFor).filter((node): node is HTMLElement => !!node);
    targets[0]?.scrollIntoView({ block: 'center', behavior: 'instant' });

    const text = el('p', 'tour-text');
    for (const [part, words] of step.split(/\[([^\]]+)\]/).entries()) text.append(part % 2 ? el('b', 'guide-click', words) : words);
    const missing = labelsOf(step).length > 0 && targets.length === 0 ? el('p', 'tour-hint', 'Tombolnya muncul setelah langkah sebelumnya, atau belum ada di layar ini.') : null;
    const back = el('button', 'btn btn-outline btn-sm', 'Kembali');
    back.type = 'button';
    back.disabled = at === 0;
    back.addEventListener('click', () => go(at - 1));
    const next = el('button', 'btn btn-primary btn-sm', at === guide!.steps.length - 1 ? 'Selesai' : 'Lanjut');
    next.type = 'button';
    next.addEventListener('click', () => (at < guide!.steps.length - 1 ? go(at + 1) : stop()));
    const close = el('button', 'btn btn-ghost btn-sm', 'Tutup');
    close.type = 'button';
    close.addEventListener('click', stop);
    const row = el('div', 'tour-actions');
    row.append(close, back, next);
    tip.replaceChildren(el('span', 'tour-count', `Panduan: ${guide!.title} · ${at + 1}/${guide!.steps.length}`), text, ...(missing ? [missing] : []), row);
    place();
  }

  function stop(): void {
    rings.forEach((ring) => ring.remove());
    layer.remove();
    tip.remove();
    document.removeEventListener('click', onTarget, true);
    window.removeEventListener('resize', place);
    window.removeEventListener('scroll', place, true);
    running = null;
  }

  document.addEventListener('click', onTarget, true);
  window.addEventListener('resize', place);
  window.addEventListener('scroll', place, true);
  running = stop;
  go(0);
  return true;
}
