// Panduan: every task in the admin, with the buttons to click, and a link to its page.

import type { PageContext } from '../router';
import { GUIDES, guideSteps } from '../guide';
import { act, page, section } from '../kit';

export function renderGuide({ nav }: PageContext): HTMLElement {
  const view = page('Panduan', 'Langkah untuk setiap tugas di admin. Tombol yang diklik ditandai.');
  for (const guide of GUIDES) {
    const part = section(guide.title);
    part.actions.append(act('Buka', 'btn btn-outline btn-sm', () => nav(guide.view), 'chevron'));
    part.body.append(guideSteps(guide));
    view.body.append(part.root);
  }
  return view.root;
}
