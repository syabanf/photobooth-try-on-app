// AI edits after a photobooth run: replace the background, retouch faces, or both, through
// OpenAI's image edit API. The key, model and quality come from Akun AI (scripts/ai-config.mjs) and
// the key never reaches the browser. Only the booth computer may call it, a few edits at a time, so a phone on the venue
// Wi-Fi cannot spend the venue's credit. Shared by `pnpm serve` and the Vite dev server.
import { fromBoothNetwork } from './booth-only.mjs';
import { readAiConfig } from './ai-config.mjs';

const MAX_RUNNING = 2;
const MAX_BODY = 15 * 1024 * 1024;
const TIMEOUT_MS = 180_000;
let running = 0;

/** A retouch alone changes nothing about the people but their skin and light. */
const KEEP = 'Keep every person exactly as they are: same face, identity, expression, pose, hair, clothing, body shape, size and position in the frame. Do not shrink, move or add anything to them. Photorealistic.';

/**
 * Every place preset: the booth photo gives only who the people are. Their pose, size and spot are
 * drawn again for the place, so they look like they stood there, not like a cut-out on a backdrop.
 */
const FACES = 'Take only the faces from the first image: same face, identity, skin tone, facial features and hairstyle for every person. Keep the same number of people, side by side in the same order from left to right. Dress them in the same clothes they wear in the first image, redrawn to fit their new pose. Throw away everything else in the first image: the pose, the camera angle, the framing and the whole background.';
const STAND = 'Show them standing naturally in that place, as if a friend photographed them there: a relaxed upright posture, feet on the ground at a spot that makes sense in the scene, close together as a group, facing the camera with a warm, natural smile. Size them to the scenery and the camera distance, about three-quarter body. Join each head to its neck and shoulders at a natural angle and size, so no face looks pasted on.';
const RETOUCH = 'Retouch the people lightly: smooth skin while keeping its texture, reduce blemishes and shine. Do not slim, reshape or beautify beyond a natural studio retouch.';

/** Booth photos come out dim or colour-cast under indoor light, so every edit fixes the light too. */
const LIGHT = 'Adjust the lighting: correct the exposure so faces are bright and clear, fix the white balance so skin tones look natural, lift dark shadows on faces, and tame glare or harsh flash.';
const RELIGHT = 'Light the people the way that place is lit: same light direction, colour temperature and softness, with their shadows falling on the ground where they stand, so they look photographed there.';

/**
 * Makkah: only the faces stay; everyone is dressed in ihram in front of the Ka'bah. Men wear the two
 * plain white unstitched cloths with a freshly shaved head, as after umrah; women wear loose white
 * clothing with a hijab, face uncovered.
 */
const MAKKAH = [
  'Take only the faces from the first image: same face, identity, skin tone and facial features for every person. Throw away everything else in it: their clothing, hats, accessories, bodies, hair and the whole background. Keep the same number of people, side by side in the same order.',
  'Dress every person in ihram for umrah. Each man wears two plain white unstitched towel-like cloths: one wrapped around the waist down to the shins, the other draped over both shoulders. Each man has a freshly shaved bald head, as after completing umrah, with his own beard or moustache kept. Each woman wears loose plain white modest clothing with a white hijab covering her hair and neck, her face and hands uncovered. Plain white only: no logos, patterns, jewellery or other clothing.',
  'Make the pose natural: a relaxed upright posture, shoulders level, head held straight or turned slightly toward the camera, eyes looking at the camera, and a calm, warm, gentle smile that fits a pilgrim. Join each head to its neck and shoulders at a natural angle and size, so no face looks pasted on.',
  'Place them in the courtyard of Masjid al-Haram in Makkah, with the Kaaba and its black kiswah behind them and pilgrims in white far in the background, in soft daylight.',
  'Relight the people to match that place: same sun direction, warm colour temperature and soft shadows on the marble floor, so the photo looks taken there.',
  'Correct the exposure and white balance so faces are bright and skin tones look natural. Photorealistic, like a real photo taken during umrah.',
].join(' ');

/**
 * A Preset AI template: the booth already pasted each guest's face into the design, so the model gets
 * a draft and draws the bodies, pose and light around those faces, leaving the design itself alone.
 */
const PRESET = [
  'The first image is a rough draft of a designed photo: the faces of real people were cut out and pasted into it. Redraw it as one real photograph.',
  'Keep every face: same identity, skin tone, facial features and hairstyle, and keep the same number of people in the same order from left to right. Throw away the pasted look: the hard cut edges, the floating heads and any body that does not fit.',
  'Keep the design exactly as it is: the place or background, every word of text, logo, date, border and frame artwork, in the same position, size and colour. Change only the people.',
].join(' ');

/** The instruction sent to the model, built here so the browser only picks options. */
export function editPrompt({ mode, background, note, withReference }) {
  if (mode === 'makkah') return note ? `${MAKKAH} Extra request: ${note}.` : MAKKAH;
  if (mode === 'preset')
    return [PRESET, STAND, RELIGHT, LIGHT, note && `Extra request: ${note}.`, 'Photorealistic, like a real photo taken in that place.'].filter(Boolean).join(' ');
  if (mode === 'retouch') return [LIGHT, RETOUCH, 'Leave the background as it is.', note && `Extra request: ${note}.`, KEEP].filter(Boolean).join(' ');
  const place = withReference
    ? 'The place is the one shown in the second image: use it as the whole scene, with its scenery, light and colours. Leave out any people in the second image.'
    : `The place is: ${background || 'a lush green bamboo forest in soft daylight'}.`;
  return [
    FACES,
    place,
    STAND,
    RELIGHT,
    LIGHT,
    mode === 'both' && RETOUCH,
    note && `Extra request: ${note}.`,
    'Photorealistic, like a real photo taken in that place.',
  ].filter(Boolean).join(' ');
}

/** The output size closest to the photo's shape. */
function sizeFor(width, height) {
  if (width > height * 1.15) return '1536x1024';
  if (height > width * 1.15) return '1024x1536';
  return '1024x1024';
}

const reply = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};

async function readJson(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** Handles /api/ai/status and /api/ai/edit; returns false to let the server go on. */
export const aiEditHandler = (dataDir) => (req, res) => {
  const { pathname } = new URL(req.url || '/', 'http://localhost');
  if (pathname !== '/api/ai/status' && pathname !== '/api/ai/edit') return false;
  if (!fromBoothNetwork(req)) return reply(res, 403, { error: 'Edit AI hanya dari komputer booth.' }), true;
  const config = readAiConfig(dataDir);
  const key = config.apiKey;
  if (pathname === '/api/ai/status') return reply(res, 200, { enabled: Boolean(key) }), true;
  if (req.method !== 'POST') return reply(res, 405, { error: 'Method not allowed.' }), true;
  if (!key) return reply(res, 503, { error: 'Edit AI belum aktif: isi key OpenAI di Akun AI.' }), true;
  if (running >= MAX_RUNNING) return reply(res, 429, { error: 'Edit AI sedang sibuk. Coba lagi sebentar.' }), true;
  running += 1;
  void edit(req, res, config).finally(() => (running -= 1));
  return true;
};

async function edit(req, res, { apiKey: key, model, quality }) {
  let input;
  try {
    input = await readJson(req);
  } catch {
    return reply(res, 400, { error: 'Foto terlalu besar atau rusak.' });
  }
  const mode = ['background', 'retouch', 'both', 'makkah', 'preset'].includes(input.mode) ? input.mode : 'both';
  const dataUrl = (value) => /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(value || ''));
  const match = dataUrl(input.image);
  if (!match) return reply(res, 400, { error: 'Kirim foto sebagai data URL JPEG, PNG atau WebP.' });
  // The venue photo the people go into, when staff picked one instead of describing a place.
  const reference = mode === 'background' || mode === 'both' ? dataUrl(input.reference) : null;
  const file = ([, type, b64], name) => [new Blob([Buffer.from(b64, 'base64')], { type: `image/${type}` }), `${name}.${type === 'jpeg' ? 'jpg' : type}`];
  const text = (value, max) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);

  const form = new FormData();
  form.append('model', model);
  form.append('image[]', ...file(match, 'shot'));
  if (reference) form.append('image[]', ...file(reference, 'place'));
  form.append('prompt', editPrompt({ mode, background: text(input.background, 300), note: text(input.note, 600), withReference: Boolean(reference) }));
  form.append('size', sizeFor(Number(input.width) || 1, Number(input.height) || 1));
  form.append('quality', quality);
  form.append('output_format', 'jpeg');

  try {
    const response = await fetch('https://api.openai.com/v1/images/edits', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      // The provider's message helps staff (quota, safety refusal) and carries no secret.
      console.warn('AI edit refused', response.status, body?.error?.message);
      return reply(res, 502, { error: `OpenAI menolak: ${body?.error?.message || response.status}` });
    }
    const b64 = body?.data?.[0]?.b64_json;
    if (!b64) return reply(res, 502, { error: 'OpenAI tidak mengirim gambar.' });
    res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
    res.end(Buffer.from(b64, 'base64'));
  } catch (error) {
    console.warn('AI edit failed', error?.message);
    reply(res, 504, { error: 'OpenAI tidak menjawab. Cek internet komputer booth.' });
  }
}
