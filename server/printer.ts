// The print agent: the booth server runs on the computer the printer's USB cable plugs into and
// prints through that computer's own print system, CUPS on Linux and macOS (lpstat, lpoptions, lp)
// or the Windows spooler through PowerShell. Only USB printers are listed; network printing is
// not used.
//
// A booth printer is found by its USB serial number first, the one on the label (a DNP DS-RX1HS
// reads like CB2D67233046), and by its queue name second, so a queue renamed or added again after
// a driver reinstall still finds the same machine. DNP's CUPS backend (Gutenprint) reports the
// prints left on the ribbon; the Windows driver does not, so there the app keeps counting down.

import { execFile } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';

export { findPrinter } from '../src/ops/printing';

export type PrintSystem = 'cups' | 'windows' | 'none';

export interface OsPrinter {
  queue: string;
  model: string;
  serial: string;
  state: 'idle' | 'printing' | 'stopped';
  /** The OS's reason when the printer is not ready, such as "media-empty". Empty when fine. */
  problem: string;
  /** Prints left on the ribbon and paper, when the driver reports them. */
  paperLeft: number | null;
}

export interface PrintJob {
  widthMm: number;
  heightMm: number;
  copies: number;
  /** Two 2x6 strips side by side on one 4x6 sheet, cut in half by the printer. */
  cut: boolean;
}

export type Run = (command: string, args: string[], env?: Record<string, string>) => Promise<string>;

export interface PrintDriver {
  readonly system: PrintSystem;
  list(): Promise<OsPrinter[]>;
  /** Sends an image file to the queue and returns the OS's job id. */
  print(queue: string, file: string, job: PrintJob): Promise<string>;
  /** Cancels every job waiting in every queue and returns how many there were. */
  cancelAll(): Promise<number>;
}

const execRun: Run = (command, args, env) =>
  new Promise((resolve, reject) => {
    execFile(command, args, { env: { ...process.env, ...env }, timeout: 30_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (error) reject(new Error(String(stderr || error.message).trim()));
      else resolve(String(stdout));
    });
  });

export function systemFor(platform: NodeJS.Platform): PrintSystem {
  if (platform === 'win32') return 'windows';
  return platform === 'linux' || platform === 'darwin' ? 'cups' : 'none';
}

/**
 * The USB devices this computer sees, as `ioreg -p IOUSB -l -w0` prints them on a Mac, or null when
 * it cannot tell. CUPS keeps an unplugged printer "idle" (on a Mac, and on Linux with Gutenprint's
 * backend), so the list is what shows it gone. On Linux it is read from sysfs in the same form.
 * In Docker on a Mac the booth asks deploy/mac-usb.mjs on the host (USB_PROBE_URL) instead.
 */
export type UsbProbe = () => Promise<string | null>;

function usbProbeFor(platform: NodeJS.Platform, run: Run): UsbProbe {
  const url = process.env.USB_PROBE_URL;
  if (url) return () => fetch(url, { signal: AbortSignal.timeout(3000) }).then((response) => (response.ok ? response.text() : null), () => null);
  if (platform === 'darwin') return () => run('ioreg', ['-p', 'IOUSB', '-l', '-w0']).catch(() => null);
  if (platform === 'linux') return () => linuxUsb().catch(() => null);
  return async () => null;
}

/** Linux's USB devices from /sys/bus/usb/devices, written the way ioreg names a vendor and a serial. */
export async function linuxUsb(root = '/sys/bus/usb/devices'): Promise<string> {
  const lines: string[] = [];
  for (const name of await readdir(root)) {
    const read = (file: string) => readFile(`${root}/${name}/${file}`, 'utf8').then((text) => text.trim(), () => '');
    const vendor = await read('idVendor');
    if (!vendor) continue;
    lines.push(`"idVendor" = ${parseInt(vendor, 16)}`, `"USB Serial Number" = "${await read('serial')}"`);
  }
  return lines.join('\n');
}

/**
 * Whether a USB listing holds this printer: its serial, or a DNP for DNP models. DNP printers carry
 * DNP's USB vendor (0x1452) or Citizen's (0x1343): the DS-RX1HS at the booth reads 1343:0005.
 */
export function usbHolds(listing: string, printer: Pick<OsPrinter, 'serial' | 'model'>): boolean {
  if (printer.serial && listing.includes(`"${printer.serial}"`)) return true;
  return /dnp|dai nippon/i.test(printer.model) && /"idVendor" = (5202|4931)\b/.test(listing);
}

export function createPrintDriver(platform: NodeJS.Platform = process.platform, run: Run = execRun, usb: UsbProbe = usbProbeFor(platform, run)): PrintDriver {
  const system = systemFor(platform);
  if (system === 'cups') return cupsDriver(run, usb);
  if (system === 'windows') return windowsDriver(run);
  return {
    system,
    list: async () => [],
    cancelAll: async () => 0,
    print: async () => {
      throw new Error(`Komputer booth (${platform}) tidak punya sistem cetak yang dikenal.`);
    },
  };
}

/** The serial in a CUPS device URI: usb://DNP/DS-RX1?serial=CB2D67233046 or gutenprint53+usb://dnp-dsrx1/CB2D67233046. */
export function serialOf(uri: string): string {
  const query = /[?&]serial=([^&]+)/.exec(uri);
  if (query) return decodeURIComponent(query[1]);
  const tail = /^[a-z0-9+]*usb:\/\/[^/]+\/([A-Za-z0-9]{6,})$/i.exec(uri);
  return tail ? tail[1] : '';
}

/** The maker and model in a CUPS USB URI: usb://Dai%20Nippon%20Printing/DS-RX1?serial=… reads "Dai Nippon Printing DS-RX1". */
export function modelOf(uri: string): string {
  const match = /usb:\/\/([^/]+)\/([^?]+)/i.exec(uri);
  return match ? `${decodeURIComponent(match[1])} ${decodeURIComponent(match[2])}` : uri;
}

/** lpoptions -p prints key=value pairs; values with spaces come quoted or with backslashes. */
export function parseOptions(text: string): Record<string, string> {
  const options: Record<string, string> = {};
  const pattern = /([\w-]+)=('(?:[^']*)'|"(?:[^"]*)"|(?:\\.|[^\s])*)/g;
  for (const [, key, raw] of text.matchAll(pattern)) {
    options[key] = /^['"]/.test(raw) ? raw.slice(1, -1) : raw.replace(/\\(.)/g, '$1');
  }
  return options;
}

/** Prints left from Gutenprint's marker message: a DS-RX1HS reports "701 native prints remaining on 6x4 (PC) media". */
export function printsLeft(options: Record<string, string>): number | null {
  const match = /(\d+)\s+(?:native\s+)?prints?\s+remaining/i.exec(options['marker-message'] ?? '');
  return match ? Number(match[1]) : null;
}

/** Booth printers hang on the booth computer's USB ports; network queues are not offered. */
const USB = /^[a-z0-9+]*usb:\/\//i;

const POINTS_PER_MM = 72 / 25.4;

/**
 * The PageSize choice for a job from `lpoptions -l`. Gutenprint names DNP sizes by their size in
 * points, w288h432 for 4x6 and w288h432-div2 for two 2x6 strips, either way round.
 */
export function pageSizeFor(listing: string, job: Pick<PrintJob, 'widthMm' | 'heightMm' | 'cut'>): string | null {
  const line = listing.split('\n').find((entry) => /^PageSize\//.test(entry));
  if (!line) return null;
  const want = [job.widthMm * POINTS_PER_MM, job.heightMm * POINTS_PER_MM].sort((a, b) => a - b);
  const choices = line.slice(line.indexOf(':') + 1).trim().split(/\s+/).map((choice) => choice.replace(/^\*/, ''));
  const fits = choices.filter((choice) => {
    const size = /^w(\d+)h(\d+)/.exec(choice);
    if (!size) return false;
    const have = [Number(size[1]), Number(size[2])].sort((a, b) => a - b);
    return Math.abs(have[0] - want[0]) <= 6 && Math.abs(have[1] - want[1]) <= 6;
  });
  return fits.find((choice) => choice.endsWith('-div2') === job.cut) ?? null;
}

function cupsDriver(run: Run, usb: UsbProbe): PrintDriver {
  return {
    system: 'cups',
    async list() {
      const names = (await run('lpstat', ['-e']).catch(() => '')).split('\n').map((name) => name.trim()).filter(Boolean);
      const queues = await Promise.all(names.map(async (queue) => ({ queue, options: parseOptions(await run('lpoptions', ['-p', queue]).catch(() => '')) })));
      // A printer plugged in before anyone adds its queue: shown, with the step that is missing.
      const plugged = (await run('lpinfo', ['--include-schemes', 'usb', '-v']).catch(() => ''))
        .split('\n')
        .map((line) => line.trim().split(/\s+/)[1] ?? '')
        .filter((uri) => USB.test(uri) && !queues.some(({ options }) => options['device-uri'] === uri || serialOf(options['device-uri'] ?? '') === serialOf(uri)))
        .map((uri): OsPrinter => ({ queue: '', model: modelOf(uri), serial: serialOf(uri), state: 'stopped', problem: 'Belum ada antrean CUPS: pasang driver printer lalu tambahkan printernya', paperLeft: null }));
      const listing = await usb();
      return queues
        .filter(({ options }) => USB.test(options['device-uri'] ?? ''))
        .map(({ queue, options }): OsPrinter => {
          const reasons = (options['printer-state-reasons'] ?? 'none').split(',').filter((reason) => reason && reason !== 'none' && !reason.endsWith('-report'));
          const state = options['printer-state'] === '5' ? 'stopped' : options['printer-state'] === '4' ? 'printing' : 'idle';
          const model = options['printer-make-and-model'] ?? options['printer-info'] ?? queue;
          const serial = serialOf(options['device-uri'] ?? '');
          if (listing !== null && !usbHolds(listing, { serial, model })) {
            return { queue, model, serial, state: 'stopped', problem: 'Printer tidak tersambung: cek kabel USB dan nyalakan printer', paperLeft: null };
          }
          return { queue, model, serial, state, problem: reasons.join(', ') || (state === 'stopped' ? 'stopped' : ''), paperLeft: printsLeft(options) };
        })
        .concat(plugged);
    },
    async print(queue, file, job) {
      const size = pageSizeFor(await run('lpoptions', ['-p', queue, '-l']).catch(() => ''), job);
      const args = ['-d', queue, '-n', String(job.copies), '-o', 'print-scaling=fill'];
      if (size) args.push('-o', `PageSize=${size}`);
      const out = await run('lp', [...args, '--', file]);
      return /request id is (\S+)/.exec(out)?.[1] ?? out.trim();
    },
    async cancelAll() {
      const waiting = (await run('lpstat', ['-o'])).split('\n').filter((line) => line.trim()).length;
      if (waiting) await run('cancel', ['-a']);
      return waiting;
    },
  };
}

// PowerShell reads every value from the environment, so a queue name never becomes code.
const WINDOWS_LIST = `
$ErrorActionPreference = 'Stop'
$serials = @(Get-CimInstance Win32_PnPEntity -Filter "DeviceID LIKE 'USB\\\\VID_1343%' OR DeviceID LIKE 'USB\\\\VID_1452%'" | ForEach-Object { ($_.DeviceID -split '\\\\')[-1] })
@(Get-CimInstance Win32_Printer | ForEach-Object {
  [pscustomobject]@{ queue = $_.Name; model = $_.DriverName; port = $_.PortName; offline = [bool]$_.WorkOffline; status = [int]$_.PrinterStatus; error = [int]$_.DetectedErrorState; serials = $serials }
}) | ConvertTo-Json -Depth 3 -Compress
`;

const WINDOWS_CANCEL_ALL = `
$ErrorActionPreference = 'Stop'
$jobs = @(Get-Printer | ForEach-Object { Get-PrintJob -PrinterName $_.Name })
$jobs | Remove-PrintJob
$jobs.Count
`;

const WINDOWS_PRINT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$image = [System.Drawing.Image]::FromFile($env:PRINT_FILE)
$doc = New-Object System.Drawing.Printing.PrintDocument
$doc.PrinterSettings.PrinterName = $env:PRINT_QUEUE
if (-not $doc.PrinterSettings.IsValid) { throw "Printer $($env:PRINT_QUEUE) tidak ditemukan." }
$doc.PrinterSettings.Copies = [int]$env:PRINT_COPIES
$w = [double]$env:PRINT_W / 25.4 * 100; $h = [double]$env:PRINT_H / 25.4 * 100
$short = [math]::Min($w, $h); $long = [math]::Max($w, $h)
$sizes = @($doc.PrinterSettings.PaperSizes | Where-Object { [math]::Abs([math]::Min($_.Width, $_.Height) - $short) -le 8 -and [math]::Abs([math]::Max($_.Width, $_.Height) - $long) -le 8 })
$cut = $env:PRINT_CUT -eq '1'
$pick = $sizes | Where-Object { ($_.PaperName -match '2' -and $_.PaperName -match 'cut|div|x2') -eq $cut } | Select-Object -First 1
if (-not $pick) { $pick = $sizes | Select-Object -First 1 }
if ($pick) { $doc.DefaultPageSettings.PaperSize = $pick }
$doc.DefaultPageSettings.Margins = New-Object System.Drawing.Printing.Margins(0, 0, 0, 0)
$doc.DefaultPageSettings.Landscape = $image.Width -gt $image.Height
$doc.OriginAtMargins = $false
$doc.add_PrintPage({
  param($sender, $e)
  $page = $e.PageBounds
  $scale = [math]::Max($page.Width / $image.Width, $page.Height / $image.Height)
  $dw = $image.Width * $scale; $dh = $image.Height * $scale
  $e.Graphics.DrawImage($image, [single](($page.Width - $dw) / 2), [single](($page.Height - $dh) / 2), [single]$dw, [single]$dh)
  $e.HasMorePages = $false
})
$doc.Print()
$image.Dispose()
'ok'
`;

interface WindowsRow {
  queue: string;
  model: string;
  port: string;
  offline: boolean;
  status: number;
  error: number;
  serials: string[] | string | null;
}

/** Win32_Printer's DetectedErrorState codes the booth staff can act on. */
const WINDOWS_ERRORS: Record<number, string> = { 3: 'kertas sedikit', 4: 'kertas habis', 5: 'tinta sedikit', 6: 'pita habis', 7: 'tidak terhubung', 8: 'pintu terbuka', 9: 'kertas macet', 10: 'offline', 11: 'perlu servis' };

export function parseWindowsPrinters(json: string): OsPrinter[] {
  if (!json.trim()) return [];
  const parsed = JSON.parse(json) as WindowsRow | WindowsRow[];
  const rows = (Array.isArray(parsed) ? parsed : [parsed]).filter((row) => /^USB/i.test(row.port ?? ''));
  const serials = [(Array.isArray(parsed) ? parsed[0] : parsed)?.serials ?? []].flat();
  const dnp = rows.filter((row) => /DNP|DS-?RX|DS-?40|DS-?620|DS-?820|QW410/i.test(row.model));
  return rows.map((row) => {
    const problem = row.offline ? 'offline' : (WINDOWS_ERRORS[row.error] ?? '');
    return {
      queue: row.queue,
      model: row.model,
      // Windows does not tie a queue to a USB serial; with one DNP queue and one DNP on USB they match.
      serial: dnp.length === 1 && dnp[0] === row && serials.length === 1 ? serials[0] : '',
      state: problem ? 'stopped' : row.status === 4 ? 'printing' : 'idle',
      problem,
      paperLeft: null,
    };
  });
}

function windowsDriver(run: Run): PrintDriver {
  const powershell = (script: string, env?: Record<string, string>) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], env);
  return {
    system: 'windows',
    list: async () => parseWindowsPrinters(await powershell(WINDOWS_LIST)),
    cancelAll: async () => Number(await powershell(WINDOWS_CANCEL_ALL)) || 0,
    async print(queue, file, job) {
      await powershell(WINDOWS_PRINT, { PRINT_FILE: file, PRINT_QUEUE: queue, PRINT_COPIES: String(job.copies), PRINT_W: String(job.widthMm), PRINT_H: String(job.heightMm), PRINT_CUT: job.cut ? '1' : '0' });
      return `${queue}-${Date.now()}`;
    },
  };
}
