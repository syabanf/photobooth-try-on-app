import { describe, expect, it } from 'vitest';
import type { Totals } from './insights';
import { digestText, weeklyDigest } from './weekly';

const totals = (net: number, orders: number): Totals => ({ orders, gross: net, refunds: 0, net, average: orders ? net / orders : 0, discount: 0, sessions: orders, prints: 0 });
const marketing = { orders: 10, net: 500_000, average: 50_000, printRate: 40, mix: [], channels: [{ key: 'booth', orders: 7, net: 0, share: 70 }], promo: [], emails: 3 };

describe('weeklyDigest', () => {
  it('compares with last week and leaves out parts with nothing to say', () => {
    const input = { business: 'Dusun Bambu', from: '2026-12-01', to: '2026-12-07', now: totals(500_000, 10), was: totals(400_000, 10), marketing, printers: [], uptime: [], digital: null };
    const sections = weeklyDigest(input);
    expect(sections.map((section) => section.title)).toEqual(['Penjualan', 'Pilihan tamu']);
    expect(sections[0].rows[0][1]).toContain('(+25%)');
    expect(sections[0].rows[1][1]).toBe('10 (0%)');
    expect(sections[1].rows[1]).toEqual(['Lewat booth atau kiosk', '70%']);
    expect(digestText(input, sections)).toMatch(/^Ringkasan mingguan Dusun Bambu, 2026-12-01 s.d. 2026-12-07\n\nPenjualan\n- Pendapatan bersih: /);
  });

  it('says new when last week had no sales', () => {
    const input = { business: 'X', from: 'a', to: 'b', now: totals(100, 1), was: totals(0, 0), marketing, printers: [], uptime: [], digital: null };
    expect(weeklyDigest(input)[0].rows[0][1]).toContain('(baru)');
  });
});
