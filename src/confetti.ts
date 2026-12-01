// A short burst of confetti in Dusun Bambu's colours over an element, when a guest's photo is
// ready. It removes itself, and stays still for anyone who asks the device for less motion.

const COLOURS = ['#f2c94c', '#1e4a3c', '#e6deb0', '#c2412d', '#345451'];
const PIECES = 90;
const DURATION_MS = 1800;

export function celebrate(host: HTMLElement): void {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const { width, height } = host.getBoundingClientRect();
  if (!width || !height) return;
  const canvas = document.createElement('canvas');
  canvas.className = 'confetti';
  canvas.width = width * devicePixelRatio;
  canvas.height = height * devicePixelRatio;
  // The canvas sits over the host, so the host has to be a positioning box.
  if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
  host.append(canvas);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(devicePixelRatio, devicePixelRatio);
  const pieces = Array.from({ length: PIECES }, () => ({
    x: width / 2 + (Math.random() - 0.5) * width * 0.3,
    y: height * 0.35,
    vx: (Math.random() - 0.5) * 9,
    vy: -6 - Math.random() * 7,
    size: 6 + Math.random() * 6,
    spin: Math.random() * Math.PI,
    turn: (Math.random() - 0.5) * 0.3,
    colour: COLOURS[Math.floor(Math.random() * COLOURS.length)],
  }));
  const start = performance.now();
  const frame = (now: number) => {
    const elapsed = now - start;
    ctx.clearRect(0, 0, width, height);
    ctx.globalAlpha = Math.max(0, 1 - elapsed / DURATION_MS);
    for (const piece of pieces) {
      piece.vy += 0.28;
      piece.x += piece.vx;
      piece.y += piece.vy;
      piece.spin += piece.turn;
      ctx.save();
      ctx.translate(piece.x, piece.y);
      ctx.rotate(piece.spin);
      ctx.fillStyle = piece.colour;
      ctx.fillRect(-piece.size / 2, -piece.size / 4, piece.size, piece.size / 2);
      ctx.restore();
    }
    if (elapsed < DURATION_MS) requestAnimationFrame(frame);
    else canvas.remove();
  };
  requestAnimationFrame(frame);
}
