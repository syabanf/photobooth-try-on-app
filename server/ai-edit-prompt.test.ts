import { describe, expect, it } from 'vitest';
import { editPrompt, sizeFor } from '../scripts/ai-edit.mjs';

describe('editPrompt', () => {
  it('edits the place photo and draws new people in it from the faces', () => {
    const prompt = editPrompt({ mode: 'background', background: '', note: '', withReference: true });
    expect(prompt).toMatch('Take only the faces');
    expect(prompt).toMatch('Edit the first image');
    expect(prompt).toMatch('must sit on something');
    expect(prompt).toMatch('Draw a complete new body');
    expect(prompt).not.toMatch('same clothes');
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

  it('redraws a Preset AI draft around its faces and leaves the design alone', () => {
    const prompt = editPrompt({ mode: 'preset', background: '', note: 'golden hour', withReference: false });
    expect(prompt).toMatch('faces of real people were cut out and pasted');
    expect(prompt).toMatch('every word of text, logo');
    expect(prompt).toMatch('standing naturally');
    expect(prompt).toMatch('Extra request: golden hour.');
  });

  it('never multiplies the guests or pastes a head on a body', () => {
    for (const mode of ['background', 'both', 'makkah', 'preset'] as const) {
      const prompt = editPrompt({ mode, background: '', note: '', withReference: false });
      expect(prompt).toMatch('one person stays one person');
      expect(prompt).toMatch('Redraw each head and body together');
    }
  });

  it('steps back to full length for a place, but leaves a template as it was framed', () => {
    const prompt = (mode: 'both' | 'makkah' | 'preset') => editPrompt({ mode, background: '', note: '', withReference: false });
    expect(prompt('both')).toMatch('full length from hair to shoes');
    expect(prompt('makkah')).toMatch('full length from hair to shoes');
    expect(prompt('preset')).not.toMatch('full length from hair to shoes');
  });

  it('draws in the shape of the photo when the model can', () => {
    expect(sizeFor('gpt-image-2', 1280, 720)).toBe('2048x1152');
    expect(sizeFor('gpt-image-2', 720, 1280)).toBe('1152x2048');
    expect(sizeFor('gpt-image-1', 1280, 720)).toBe('1536x1024');
  });

  it('keeps Makkah as its own face-only edit', () => {
    expect(editPrompt({ mode: 'makkah', background: '', note: '', withReference: false })).toMatch('ihram');
  });
});
