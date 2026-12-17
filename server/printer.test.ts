import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPrintDriver, findPrinter, linuxUsb, pageSizeFor, parseOptions, parseWindowsPrinters, printsLeft, serialOf, systemFor, type OsPrinter, type Run } from './printer';

const LPOPTIONS = `copies=1 device-uri=gutenprint53+usb://dnp-dsrx1/CB2D67233046 finishings=3 marker-message='37 prints remaining on \\'PC\\' ribbon' printer-info=DNP\\ DS-RX1HS printer-is-accepting-jobs=true printer-make-and-model='DNP DS-RX1 - CUPS+Gutenprint v5.3.4' printer-state=3 printer-state-reasons=none`;
const LISTING = `PageSize/Media Size: *w288h432 w288h432-div2 w252h360 w360h504 w432h576\nStpLaminate/Overcoat: *Glossy Matte`;

describe('booth printers', () => {
  it('picks the print system from the OS', () => {
    expect(systemFor('linux')).toBe('cups');
    expect(systemFor('darwin')).toBe('cups');
    expect(systemFor('win32')).toBe('windows');
    expect(systemFor('aix')).toBe('none');
  });

  it('reads the serial from CUPS device URIs', () => {
    expect(serialOf('gutenprint53+usb://dnp-dsrx1/CB2D67233046')).toBe('CB2D67233046');
    expect(serialOf('usb://DNP/DS-RX1?serial=CB2D67233046&interface=1')).toBe('CB2D67233046');
    expect(serialOf('ipp://192.168.1.9/ipp/print')).toBe('');
  });

  it('reads lpoptions with quoted and escaped values', () => {
    const options = parseOptions(LPOPTIONS);
    expect(options['printer-make-and-model']).toBe('DNP DS-RX1 - CUPS+Gutenprint v5.3.4');
    expect(options['printer-info']).toBe('DNP DS-RX1HS');
    expect(printsLeft(options)).toBe(37);
    // What a DS-RX1HS on Gutenprint 5.3.3 reported on the booth Mac.
    expect(printsLeft({ 'marker-message': '701 native prints remaining on 6x4 (PC) media' })).toBe(701);
    expect(printsLeft({})).toBeNull();
  });

  it('chooses the DNP page size for 4x6, and the cut size for strips', () => {
    expect(pageSizeFor(LISTING, { widthMm: 102, heightMm: 152, cut: false })).toBe('w288h432');
    expect(pageSizeFor(LISTING, { widthMm: 152, heightMm: 102, cut: true })).toBe('w288h432-div2');
    expect(pageSizeFor(LISTING, { widthMm: 210, heightMm: 297, cut: false })).toBeNull();
    expect(pageSizeFor('', { widthMm: 102, heightMm: 152, cut: false })).toBeNull();
  });

  it('finds a printer by serial before its queue name', () => {
    const printers = [
      { queue: 'DNP_old', serial: '' },
      { queue: 'DNP_DS_RX1', serial: 'CB2D67233046' },
    ] as OsPrinter[];
    expect(findPrinter(printers, { serial: 'cb2d67233046', queue: 'DNP_old' })?.queue).toBe('DNP_DS_RX1');
    expect(findPrinter(printers, { serial: 'OTHER', queue: 'DNP_old' })?.queue).toBe('DNP_old');
    expect(findPrinter(printers, { queue: 'missing' })).toBeNull();
  });

  it('lists USB printers from CUPS with state, serial and prints left, and skips network queues', async () => {
    const run: Run = async (command, args) => {
      if (command === 'lpstat') return 'DNP_DS_RX1\nOld_DNP\nOffice\n';
      if (command === 'lpinfo') return 'direct usb://Dai%20Nippon%20Printing/DS-RX1?serial=CB2D67233046\ndirect usb://DNP/DS-RX1?serial=AA11BB22\ndirect usb://Dai%20Nippon%20Printing/DS-RX1?serial=NEW0000001\n';
      if (args[1] === 'Old_DNP') return "device-uri=usb://DNP/DS-RX1?serial=AA11BB22 printer-make-and-model='DNP DS-RX1' printer-state=5 printer-state-reasons=media-empty-error,toner-low-report";
      if (args[1] === 'Office') return "device-uri=ipp://10.0.0.5/ipp printer-make-and-model='HP LaserJet' printer-state=3";
      return LPOPTIONS;
    };
    // No USB listing: this computer's own USB devices must not decide the test.
    const printers = await createPrintDriver('linux', run, async () => null).list();
    expect(printers).toEqual([
      { queue: 'DNP_DS_RX1', model: 'DNP DS-RX1 - CUPS+Gutenprint v5.3.4', serial: 'CB2D67233046', state: 'idle', problem: '', paperLeft: 37 },
      { queue: 'Old_DNP', model: 'DNP DS-RX1', serial: 'AA11BB22', state: 'stopped', problem: 'media-empty-error', paperLeft: null },
      // Plugged in with no queue yet. The other two USB devices already have queues, matched by serial.
      { queue: '', model: 'Dai Nippon Printing DS-RX1', serial: 'NEW0000001', state: 'stopped', problem: 'Belum ada antrean CUPS: pasang driver printer lalu tambahkan printernya', paperLeft: null },
    ]);
  });

  it('cancels every waiting job at start, and runs no cancel when the queues are empty', async () => {
    const calls: string[] = [];
    const queue = (jobs: string): Run => async (command, args) => {
      calls.push([command, ...args].join(' '));
      return command === 'lpstat' ? jobs : '';
    };
    expect(await createPrintDriver('linux', queue('DNP_DS_RX1-12 booth 1024 Thu 18 Dec\nDNP_DS_RX1-13 booth 1024 Thu 18 Dec\n')).cancelAll()).toBe(2);
    expect(calls).toEqual(['lpstat -o', 'cancel -a']);
    calls.length = 0;
    expect(await createPrintDriver('linux', queue('')).cancelAll()).toBe(0);
    expect(calls).toEqual(['lpstat -o']);
  });

  it('shows a DNP the Mac no longer sees on USB as not connected, although CUPS calls it idle', async () => {
    const run: Run = async (command) => (command === 'lpstat' ? 'DNP_DS_RX1\n' : command === 'lpinfo' ? '' : LPOPTIONS);
    const [unplugged] = await createPrintDriver('darwin', run, async () => '+-o Root  <class IOUSBHostDevice>\n  "USB Product Name" = "Magic Keyboard"\n').list();
    expect(unplugged).toMatchObject({ state: 'stopped', paperLeft: null });
    expect(unplugged.problem).toContain('kabel USB');
    const [plugged] = await createPrintDriver('darwin', run, async () => '  "idVendor" = 5202\n  "USB Product Name" = "DS-RX1"\n').list();
    expect(plugged).toMatchObject({ state: 'idle', paperLeft: 37 });
    const [unknown] = await createPrintDriver('darwin', run, async () => null).list();
    expect(unknown.state).toBe('idle');
  });

  it('reads Linux USB devices from sysfs, so an unplugged DNP is not called ready', async () => {
    const root = mkdtempSync(join(tmpdir(), 'usb-'));
    const device = (name: string, files: Record<string, string>) => {
      mkdirSync(join(root, name));
      for (const [file, text] of Object.entries(files)) writeFileSync(join(root, name, file), `${text}\n`);
    };
    device('1-5', { idVendor: '04a9', serial: '' });
    device('1-5:1.0', { bInterfaceClass: '06' });
    const run: Run = async (command) => (command === 'lpstat' ? 'DNP_DSRX1\n' : command === 'lpinfo' ? '' : LPOPTIONS);
    const [unplugged] = await createPrintDriver('linux', run, () => linuxUsb(root)).list();
    expect(unplugged).toMatchObject({ state: 'stopped' });
    expect(unplugged.problem).toContain('kabel USB');
    device('1-6', { idVendor: '1452', serial: 'CB2D67233046' });
    const [plugged] = await createPrintDriver('linux', run, () => linuxUsb(root)).list();
    expect(plugged).toMatchObject({ state: 'idle', paperLeft: 37 });
  });

  it('sends lp the queue, copies and page size', async () => {
    const calls: string[][] = [];
    const run: Run = async (command, args) => {
      calls.push([command, ...args]);
      return command === 'lp' ? 'request id is DNP_DS_RX1-42 (1 file(s))' : LISTING;
    };
    const job = await createPrintDriver('darwin', run).print('DNP_DS_RX1', '/tmp/a.png', { widthMm: 102, heightMm: 152, copies: 2, cut: true });
    expect(job).toBe('DNP_DS_RX1-42');
    expect(calls.at(-1)).toEqual(['lp', '-d', 'DNP_DS_RX1', '-n', '2', '-o', 'print-scaling=fill', '-o', 'PageSize=w288h432-div2', '--', '/tmp/a.png']);
  });

  it('passes Windows values through the environment, never the script', async () => {
    let seen: { args: string[]; env?: Record<string, string> } | null = null;
    const run: Run = async (_command, args, env) => {
      seen = { args, env };
      return 'ok';
    };
    await createPrintDriver('win32', run).print("DNP'; Remove-Item C:\\", 'C:\\t\\a.png', { widthMm: 102, heightMm: 152, copies: 1, cut: false });
    expect(seen!.env).toMatchObject({ PRINT_QUEUE: "DNP'; Remove-Item C:\\", PRINT_FILE: 'C:\\t\\a.png', PRINT_COPIES: '1', PRINT_CUT: '0' });
    expect(seen!.args.join(' ')).not.toContain('Remove-Item');
  });

  it('lists only USB queues on Windows and ties the one DNP queue to the one DNP serial', () => {
    const json = JSON.stringify([
      { queue: 'DS-RX1', model: 'DNP DS-RX1', port: 'USB001', offline: false, status: 3, error: 0, serials: 'CB2D67233046' },
      { queue: 'Microsoft Print to PDF', model: 'Microsoft Print To PDF', port: 'PORTPROMPT:', offline: false, status: 3, error: 0, serials: 'CB2D67233046' },
      { queue: 'Kasir', model: 'EPSON TM-T82', port: 'USB002', offline: true, status: 7, error: 0, serials: 'CB2D67233046' },
    ]);
    const printers = parseWindowsPrinters(json);
    expect(printers.map((printer) => [printer.queue, printer.serial, printer.state, printer.problem])).toEqual([
      ['DS-RX1', 'CB2D67233046', 'idle', ''],
      ['Kasir', '', 'stopped', 'offline'],
    ]);
    expect(parseWindowsPrinters('')).toEqual([]);
  });
});
