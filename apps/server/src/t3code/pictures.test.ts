import type { JobPicture } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { mergePictures, pictureLines } from './pictures';
import { pictureWays, setPictureWays } from './ways';

const picture = (name: string, beforeId: string | null, afterId: string) =>
  ({ name, beforeId, afterId }) as JobPicture;

describe('a job’s pictures', () => {
  it('tells the thread its link and the other addresses, and nothing without an address', () => {
    const lines = pictureLines(
      ['http://10.100.0.5:4480', 'http://10.101.0.5:4480'],
      '/job-pictures/wb-1/key',
    ).join('\n');
    expect(lines).toContain('http://10.100.0.5:4480/job-pictures/wb-1/key?name=');
    expect(lines).toContain('when=before');
    expect(lines).toContain('http://10.101.0.5:4480');
    expect(pictureLines([], '/x')).toEqual([]);
  });

  it('names the address nearest T3 Code’s computer first', () => {
    const box = {};
    expect(pictureWays(box, 'http://10.100.0.6:3773')).toEqual([]);
    setPictureWays(box, () => [
      { way: 'tailscale', web: 'https://box.example.ts.net/' },
      { way: 'lan', web: 'http://10.101.0.5:4480/' },
      { way: 'lan', web: 'http://10.100.0.5:4480/' },
    ]);
    expect(pictureWays(box, 'http://10.100.0.6:3773')[0]).toBe('http://10.100.0.5:4480');
    expect(pictureWays(box, 'https://dev.example.ts.net')[0]).toBe('https://box.example.ts.net');
  });

  it('puts a screen’s newer picture in place of the old one, and keeps its first before', () => {
    const merged = mergePictures(
      [picture('Map', 'b1', 'a1'), picture('Alerts', null, 'a2')],
      [picture('map', null, 'a3')],
    );
    expect(merged.pictures).toEqual([picture('Alerts', null, 'a2'), picture('map', 'b1', 'a3')]);
    expect(merged.gone).toEqual(['a1']);
  });

  it('keeps the newest screens when there are more than a result shows', () => {
    const merged = mergePictures(
      ['1', '2', '3', '4'].map((n) => picture(n, null, `a${n}`)),
      [picture('5', null, 'a5')],
    );
    expect(merged.pictures.map((p) => p.name)).toEqual(['2', '3', '4', '5']);
    expect(merged.gone).toEqual(['a1']);
  });
});
