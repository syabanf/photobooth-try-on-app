import { describe, expect, it } from 'vitest';
import { checkIpUrl, guessFormat, playableUrl } from './camera-source';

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

  it('refuses anything that is not a link', () => {
    expect(() => checkIpUrl('192.168.1.20')).toThrow('link lengkap');
    expect(() => checkIpUrl('ftp://cam/a')).toThrow('rtsp://');
    expect(checkIpUrl(' http://192.168.1.20:8080/video ')).toBe('http://192.168.1.20:8080/video');
  });
});
