import { describe, expect, it } from 'vitest';
import { PHOTOBOOTH_CAMERA, cameraOrder, checkIpUrl, describeSource, guessFormat, playableUrl, splitJpegs } from './camera-source';

describe('IP camera links', () => {
  it('reads HLS and file links as video, the rest as MJPEG', () => {
    expect(guessFormat('http://cam.local/live/index.m3u8')).toBe('video');
    expect(guessFormat('https://bridge:1984/api/stream.mp4?src=booth1')).toBe('video');
    expect(guessFormat('http://192.168.1.20:1984/api/stream.mjpeg?src=booth1')).toBe('mjpeg');
    expect(guessFormat('http://192.168.1.30/video.cgi')).toBe('mjpeg');
  });

  it('takes RTSP and plays it as MJPEG through the booth server', () => {
    const rtsp = 'rtsp://admin:pw@192.168.1.20:554/stream1';
    expect(checkIpUrl(rtsp)).toBe(rtsp);
    expect(guessFormat(rtsp)).toBe('mjpeg');
    expect(playableUrl(rtsp)).toBe(`/api/rtsp?url=${encodeURIComponent(rtsp)}`);
    expect(playableUrl('http://192.168.1.30/video.cgi')).toBe('http://192.168.1.30/video.cgi');
  });

  it('opens gphoto2 before the own camera, and leaves a chosen IP camera alone', () => {
    const webcam = { kind: 'device', deviceId: 'a', label: 'Webcam' } as const;
    const ip = { kind: 'ip', url: 'http://10.0.0.5/live', format: 'mjpeg' } as const;
    expect(cameraOrder({ kind: 'auto' })).toEqual([PHOTOBOOTH_CAMERA, { kind: 'auto' }]);
    expect(cameraOrder(webcam)).toEqual([PHOTOBOOTH_CAMERA, webcam]);
    expect(cameraOrder({ ...PHOTOBOOTH_CAMERA })).toEqual([PHOTOBOOTH_CAMERA, { kind: 'auto' }]);
    expect(cameraOrder(ip)).toEqual([ip]);
  });

  it('plays a USB DSLR through the gphoto2 bridge', () => {
    expect(checkIpUrl(' gphoto2://usb ')).toBe('gphoto2://usb');
    expect(guessFormat('gphoto2://usb')).toBe('mjpeg');
    expect(playableUrl('gphoto2://usb')).toBe('/api/usb-camera');
    expect(describeSource({ kind: 'ip', url: 'gphoto2://usb', format: 'mjpeg' })).toBe('DSLR USB (gphoto2)');
  });

  it('refuses anything that is not a link', () => {
    expect(() => checkIpUrl('192.168.1.20')).toThrow('link lengkap');
    expect(() => checkIpUrl('ftp://cam/a')).toThrow('rtsp://');
    expect(checkIpUrl(' http://192.168.1.20:8080/video ')).toBe('http://192.168.1.20:8080/video');
  });
});

describe('MJPEG stream', () => {
  const part = (body: number[]) => [...new TextEncoder().encode('--frame\r\nContent-Type: image/jpeg\r\n\r\n'), ...body, 13, 10];

  it('cuts whole JPEGs out of the multipart stream and keeps the one still arriving', () => {
    const one = [0xff, 0xd8, 1, 2, 0xff, 0xd9];
    const two = [0xff, 0xd8, 3, 0xff, 0xd9];
    const half = [0xff, 0xd8, 4, 5];
    const { frames, rest } = splitJpegs(new Uint8Array([...part(one), ...part(two), ...part(half).slice(0, -2)]));
    expect(frames.map((frame) => [...frame])).toEqual([one, two]);
    expect([...rest]).toEqual(half);
  });

  it('finishes a JPEG split across two reads', () => {
    const first = splitJpegs(new Uint8Array(part([0xff, 0xd8, 7, 0xff]).slice(0, -2)));
    expect(first.frames).toEqual([]);
    const joined = new Uint8Array([...first.rest, 0xd9]);
    expect(splitJpegs(joined).frames.map((frame) => [...frame])).toEqual([[0xff, 0xd8, 7, 0xff, 0xd9]]);
  });
});
