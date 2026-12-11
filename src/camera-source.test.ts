import { describe, expect, it } from 'vitest';
import { checkIpUrl, describeSource, guessFormat, playableUrl } from './camera-source';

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
