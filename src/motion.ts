// Screens and dialogs coming and going. The CSS side is src/motion.css. Both stand still for people
// who ask their device for less motion.

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** How long `.is-leaving` plays in src/motion.css. */
const LEAVE_MS = 220;

/** Slides the nodes in one after another, from x and y pixels away. */
export function enter(nodes: Iterable<Element>, { x = 0, y = 0 }: { x?: number; y?: number }): void {
  if (still()) return;
  [...nodes].forEach((node, index) =>
    node.animate([{ opacity: 0, transform: `translate(${x}px, ${y}px)` }, { opacity: 1, transform: 'none' }], {
      duration: 560,
      delay: index * 60,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      fill: 'backwards',
    }),
  );
}

/** Fades a dialog or wait screen out, then removes it. It takes no more taps meanwhile. */
export function leave(root: HTMLElement): void {
  if (still()) return root.remove();
  root.inert = true;
  root.classList.add('is-leaving');
  setTimeout(() => root.remove(), LEAVE_MS);
}
