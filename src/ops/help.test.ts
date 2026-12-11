import { describe, expect, it } from 'vitest';
import { advanceHelp, requestHelp, type NewHelp } from './help';

const input: NewHelp = { boothId: 'b1', branchId: 'br1', category: 'print', screen: 'Selesai', orderId: 'o1', detail: 'Printer: kertas habis' };

describe('help requests', () => {
  it('opens a waiting request', () => {
    const { helps, help } = requestHelp([], input, 'h1', 100);
    expect(helps).toHaveLength(1);
    expect(help).toMatchObject({ id: 'h1', status: 'waiting', staffId: null, history: [{ at: 100, staffId: null, status: 'waiting' }] });
  });

  it('keeps one open request per booth and kind', () => {
    const first = requestHelp([], input, 'h1', 100);
    const again = requestHelp(first.helps, input, 'h2', 200);
    expect(again.helps).toHaveLength(1);
    expect(again.help.id).toBe('h1');
    const other = requestHelp(first.helps, { ...input, category: 'payment' }, 'h3', 200);
    expect(other.helps).toHaveLength(2);
  });

  it('opens a new request once the last one is done', () => {
    let { helps } = requestHelp([], input, 'h1', 100);
    helps = advanceHelp(advanceHelp(helps, 'h1', 's1', 110), 'h1', 's1', 120);
    expect(requestHelp(helps, input, 'h2', 130).helps).toHaveLength(2);
  });

  it('moves waiting to handling to done and records who did it', () => {
    let { helps } = requestHelp([], input, 'h1', 100);
    helps = advanceHelp(helps, 'h1', 's1', 110);
    expect(helps[0]).toMatchObject({ status: 'handling', staffId: 's1' });
    helps = advanceHelp(helps, 'h1', 's1', 120);
    expect(helps[0].status).toBe('done');
    expect(helps[0].history.map((step) => step.status)).toEqual(['waiting', 'handling', 'done']);
    expect(() => advanceHelp(helps, 'h1', 's1', 130)).toThrow('sudah selesai');
  });

  it('lets only the person handling it close it', () => {
    const { helps } = requestHelp([], input, 'h1', 100);
    const taken = advanceHelp(helps, 'h1', 's1', 110);
    expect(() => advanceHelp(taken, 'h1', 's2', 120)).toThrow('petugas lain');
  });
});
