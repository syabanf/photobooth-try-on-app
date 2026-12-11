import { describe, expect, it } from 'vitest';
import { editPrompt } from '../scripts/ai-edit.mjs';

describe('editPrompt', () => {
  it('takes only the faces and draws a new standing pose for a place photo', () => {
    const prompt = editPrompt({ mode: 'background', background: '', note: '', withReference: true });
    expect(prompt).toMatch('Take only the faces');
    expect(prompt).toMatch('second image');
    expect(prompt).toMatch('standing naturally');
    expect(prompt).not.toMatch('same face, identity, expression, pose');
  });

  it('does the same for a typed place and adds the retouch for both', () => {
    const prompt = editPrompt({ mode: 'both', background: 'kebun teh berkabut', note: 'sore hari', withReference: false });
    expect(prompt).toMatch('Take only the faces');
    expect(prompt).toMatch('The place is: kebun teh berkabut.');
    expect(prompt).toMatch('Retouch the people lightly');
    expect(prompt).toMatch('Extra request: sore hari.');
  });

  it('keeps the people as they are for a retouch alone', () => {
    const prompt = editPrompt({ mode: 'retouch', background: '', note: '', withReference: false });
    expect(prompt).toMatch('Keep every person exactly as they are');
    expect(prompt).not.toMatch('Take only the faces');
  });

  it('keeps Makkah as its own face-only edit', () => {
    expect(editPrompt({ mode: 'makkah', background: '', note: '', withReference: false })).toMatch('ihram');
  });
});
