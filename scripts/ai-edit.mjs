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
 * A booth shot is a close wide-angle view, often with a tilted head. Copied as it is onto a body seen
 * from further away, the head looks pasted on and the wrong size, so the model draws both as one.
 */
const BODY = 'Redraw each head and body together as one real person seen by one camera; do not copy or paste the head from the booth photo. Undo its close-up wide-angle distortion, head tilt and camera angle: hold the head upright and level over the shoulders, turned the same way as the chest. Use true adult proportions: a standing adult is eight heads tall, the top of the head to the crotch is four head heights, the top of the head to the knees is six, and the shoulders are more than two head heights wide. When unsure, make the head smaller, never bigger. Children keep the larger heads of their age. The neck has natural length and thickness and runs smoothly into the collar. People standing side by side have heads of similar size. Face, neck, hands and clothes share the same light, sharpness and grain.';

/**
 * Full length from a distance, since the model gets head size right only when it draws down to the
 * shoes. The browser also shrinks a close face on a grey margin before sending it (src/ai-edit.ts).
 */
const FRAME = 'The heads in the booth photo look far too big because the camera was close, so draw them clearly smaller; a plain grey margin around that photo is empty padding. Photograph them from about eight metres away, full length from hair to shoes. This is a photo of the place with the people in it, so they stay small: a standing adult is at most half the picture height, a seated one shorter, and each head is at most one fifteenth of the picture height. The shoes are at least an eighth of the picture height above the bottom edge.';

/** Left to itself the model fills a scene with copies of a lone guest. */
const COUNT = 'Count the people in the booth photo and show exactly that many: one person stays one person. Never duplicate anyone, and add nobody else to the group.';

/**
 * Every place preset: the booth photo gives only the faces. Body, clothes, pose, size and spot are
 * drawn new for the place, so they look like they stood there, not like a cut-out on a backdrop.
 */
const FACES = 'Take only the faces from the booth photo, as a reference for who each person is: same identity, skin tone, facial features and hairstyle. Keep the people in the same order from left to right. Throw away everything else in the booth photo: the body, the clothing or bare skin, the pose, the camera angle, the framing and the whole background. Draw a complete new body for each person, with natural proportions that match the face, its age and its build, and neck and hands in the same skin tone. Dress everyone, children included, in the neat, modest, ordinary clothes of Indonesian weekend visitors that suit the place and its weather, with real fabric folds and no logos or text: each person in a different outfit and colour, such as a polo shirt with chinos, a plain T-shirt with jeans, a blouse with loose trousers, sneakers or sandals; keep a hijab or other religious head covering if the person wears one.';
const STAND = 'Show them standing naturally in that place, as if a friend photographed them there: a relaxed upright posture, feet on the ground at a spot that makes sense in the scene, close together if there is more than one person, facing the camera with a warm, natural smile.';
/** A place photo reads as real when the group uses the place: some sit, some stand, nobody poses alike. */
const POSE = 'Show them as visitors a friend photographed there on a day out. Give each person a different relaxed pose that uses what is already in the scene: in a group of three or more, one or two people must sit on something that is there and can hold them, such as a chair, bench, step, low wall or the soft edge of an inflatable, while the others stand beside them; two people stand side by side, or one sits; one person stands or sits. Feet rest flat on the ground, hands hang loose, rest on the lap or on a rail, or sit in a pocket. Spread the group a little with natural gaps between people, all at a similar distance from the camera, on ground where visitors can walk. Everyone holds the head straight, whatever its tilt in the booth photo, and looks at the camera with an easy, natural smile. Things in front of them, such as a railing, table or plant, cover them correctly.';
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
  'Take only the faces from the booth photo: same face, identity, skin tone and facial features for every person. Throw away everything else in it: their clothing, hats, accessories, bodies, hair and the whole background. Keep the people in the same order from left to right.',
  COUNT,
  'Dress every person in ihram for umrah. Each man wears two plain white unstitched towel-like cloths: one wrapped around the waist down to the shins, the other draped over both shoulders. Each man has a freshly shaved bald head, as after completing umrah, with his own beard or moustache kept. Each woman wears loose plain white modest clothing with a white hijab covering her hair and neck, her face and hands uncovered. Plain white only: no logos, patterns, jewellery or other clothing.',
  'Make the pose natural: a relaxed upright posture, shoulders level, head held straight or turned slightly toward the camera, eyes looking at the camera, and a calm, warm, gentle smile that fits a pilgrim.',
  BODY,
  FRAME,
  'Place them in the courtyard of Masjid al-Haram in Makkah, with the Kaaba and its black kiswah behind them and pilgrims in white far in the background, in soft daylight.',
  'Relight the people to match that place: same sun direction, warm colour temperature and soft shadows on the marble floor, so the photo looks taken there.',
  'Correct the exposure and white balance so faces are bright and skin tones look natural. Photorealistic, like a real photo taken during umrah.',
].join(' ');

/**
 * A Preset AI template: the booth already pasted each guest's face into the design, so the model gets
 * a draft and draws the bodies, pose and light around those faces, leaving the design itself alone.
 */
const PRESET = [
  'The booth photo is a rough draft of a designed photo: the faces of real people were cut out and pasted into it. Redraw it as one real photograph.',
  'Keep every face: same identity, skin tone, facial features and hairstyle, in the same order from left to right. Throw away the pasted look: the hard cut edges, the floating heads and any body that does not fit.',
  'Keep the design exactly as it is: the place or background, every word of text, logo, date, border and frame artwork, in the same position, size and colour. Change only the people.',
].join(' ');

/** The instruction sent to the model, built here so the browser only picks options. */
export function editPrompt({ mode, background, note, withReference }) {
  if (mode === 'makkah') return note ? `${MAKKAH} Extra request: ${note}.` : MAKKAH;
  if (mode === 'preset')
    return [PRESET, COUNT, BODY, STAND, RELIGHT, LIGHT, note && `Extra request: ${note}.`, 'Photorealistic, like a real photo taken in that place.'].filter(Boolean).join(' ');
  if (mode === 'retouch') return [LIGHT, RETOUCH, 'Leave the background as it is.', note && `Extra request: ${note}.`, KEEP].filter(Boolean).join(' ');
  // The venue photo goes first: the model edits the first image and so leaves the place as it is.
  const place = withReference
    ? 'The first image is a photo of a place and the second image is the booth photo. Edit the first image: add the people from the booth photo and change nothing else. Every building, table, chair, railing, plant, object and lamp stays where it is, with the same size, camera position, framing, light and colours. Do not zoom in, blur, tidy, empty or redesign the place, and invent no furniture or railing. The people fit into the free space that is there. If the place photo already shows people, leave them out.'
    : `The image is the booth photo. The place is: ${background || 'a lush green bamboo forest in soft daylight'}.`;
  return [
    place,
    FACES,
    COUNT,
    BODY,
    POSE,
    FRAME,
    RELIGHT,
    LIGHT,
    mode === 'both' && RETOUCH,
    note && `Extra request: ${note}.`,
    'Photorealistic, like a real photo taken in that place with a good phone: natural skin texture, everything from the people to the background in focus, no beauty filter, no studio look.',
  ].filter(Boolean).join(' ');
}

/**
 * The output size. gpt-image-2 takes any size in steps of 16, so it draws the photo's own shape and
 * nothing gets cropped, at 2048 px so small faces stay sharp. Other models get the closest fixed size.
 */
export function sizeFor(model, width, height) {
  if (model.startsWith('gpt-image-2')) {
    const scale = 2048 / Math.max(width, height);
    const side = (value) => Math.max(1024, Math.round((value * scale) / 16) * 16);
    return `${side(width)}x${side(height)}`;
  }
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
  if (reference) form.append('image[]', ...file(reference, 'place'));
  form.append('image[]', ...file(match, 'shot'));
  form.append('prompt', editPrompt({ mode, background: text(input.background, 300), note: text(input.note, 600), withReference: Boolean(reference) }));
  form.append('size', sizeFor(model, Number(input.width) || 1, Number(input.height) || 1));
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
