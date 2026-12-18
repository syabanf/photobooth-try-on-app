import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error The bridge is plain JavaScript without a declaration file.
import { parseCameraReport, usbCameras } from '../scripts/rtsp-bridge.mjs';

const REPORT = `Label: Camera Model
Readonly: 0
Type: TEXT
Current: Canon EOS 200D II
END
Label: Battery Level
Readonly: 0
Type: TEXT
Current: 75%
END
Label: Lens Name
Readonly: 0
Type: TEXT
Current: EF-S18-55mm f/4-5.6 IS STM
END
Label: Available Shots
Readonly: 0
Type: TEXT
Current: 96427
END
Label: Serial Number
Readonly: 0
Type: TEXT
Current: 358074007259
END
[Storage 0]
description=SD
totalcapacity=124835840 KB
free=124458112 KB
`;

describe('USB camera status', () => {
  it("reads the camera's model, battery, lens, shots left and card from gphoto2", () => {
    expect(parseCameraReport(REPORT)).toEqual({
      model: 'Canon EOS 200D II',
      battery: 75,
      lens: 'EF-S18-55mm f/4-5.6 IS STM',
      serial: '358074007259',
      shotsLeft: 96427,
      card: { total: 124835840 * 1024, free: 124458112 * 1024 },
    });
    expect(parseCameraReport('*** Error: No camera found. ***')).toEqual({ model: null, battery: null, lens: null, serial: null, shotsLeft: null, card: null });
  });

  it('finds still-image cameras on USB by their PTP interface, not printers or hubs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'usb-'));
    const device = (name: string, files: Record<string, string>) => {
      mkdirSync(join(root, name));
      for (const [file, text] of Object.entries(files)) writeFileSync(join(root, name, file), `${text}\n`);
    };
    device('1-4', { idVendor: '04a9', idProduct: '32e9', manufacturer: 'Canon Inc.', product: 'Canon Digital Camera' });
    device('1-4:1.0', { bInterfaceClass: '06' });
    device('1-6', { idVendor: '1343', idProduct: '0005', product: 'DS-RX1' });
    device('1-6:1.0', { bInterfaceClass: '07' });
    expect(await usbCameras(root)).toEqual([{ id: '04a9:32e9', name: 'Canon Inc. Canon Digital Camera' }]);
    expect(await usbCameras(join(root, 'missing'))).toBeNull();
  });
});
