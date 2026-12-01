import { describe, expect, it } from 'vitest';
import { redact, restore } from './redact';

const P = 'vto:ops:acc';
const doc = JSON.stringify({ format: 2, counters: { order: 4 }, staff: [{ id: 's1', name: 'Sari', role: 'supervisor', pinHash: 'h', pinSalt: 'x', email: 'sari@x.id', phone: '0812', active: true }] });
const read = (key: string, value: unknown, display: 'queue' | 'kiosk' = 'queue') => JSON.parse(redact(P, [key, JSON.stringify(value)], display)[1]!);

describe('redact', () => {
  it('keeps who is on the team and drops how they sign in or how to reach them', () => {
    const staff = JSON.parse(redact(P, [P, doc], 'kiosk')[1]!).staff[0];
    expect(staff).toEqual({ id: 's1', name: 'Sari', role: 'supervisor', active: true });
  });

  it('blanks guest contacts and photo links, and face photos everywhere but the kiosk', () => {
    expect(read(`${P}:rec:tickets:t1`, { id: 't1', number: 'A1', phone: '0812', email: 'a@b.c', token: 't1' })).toMatchObject({ number: 'A1', phone: '', email: '', token: 't1' });
    expect(read(`${P}:rec:sessions:s1`, { id: 's1', token: 'secret', email: 'a@b.c' })).toMatchObject({ token: '', email: '' });
    expect(read(`${P}:rec:faces:f1`, { id: 'f1', image: 'abc', name: 'Budi' })).toMatchObject({ image: '', name: '' });
    expect(read(`${P}:rec:faces:f1`, { id: 'f1', image: 'abc', name: 'Budi' }, 'kiosk')).toMatchObject({ image: 'abc', name: 'Budi' });
  });
});

describe('restore', () => {
  it('puts back what the kiosk never saw when it writes a record or the document', () => {
    const counted = JSON.parse(redact(P, [P, doc], 'kiosk')[1]!);
    counted.counters.order = 5;
    const saved = JSON.parse(restore(P, [P, JSON.stringify(counted)], doc)[1]!);
    expect(saved.counters.order).toBe(5);
    expect(saved.staff[0].pinHash).toBe('h');
    const ticket = restore(P, [`${P}:rec:tickets:t1`, JSON.stringify({ id: 't1', phone: '', status: 'done' })], JSON.stringify({ id: 't1', phone: '0812', status: 'waiting' }))[1]!;
    expect(JSON.parse(ticket)).toEqual({ id: 't1', phone: '0812', status: 'done' });
  });
});
