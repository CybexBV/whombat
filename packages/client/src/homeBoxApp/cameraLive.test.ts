/**
 * Live view in the apps (Home API 2.41), pure: offered only where the person's row lists it on the home network of a
 * Home box at 2.41, never because of a stream or a snapshot; what a card says where it doesn't open; a frame drawn only
 * when its size, start and SHA-256 hold; and words for every way a view stops, in English and Dutch. Hearth Court and
 * its bytes are invented.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import {
  CAMERA_LIVE_ENDS,
  CAMERA_LIVE_FRAME_MAX_BYTES,
  CAMERA_LIVE_PAGE_BYTES,
  CAMERA_STREAM_REFUSALS,
  type CameraLiveFrame,
  type CameraRow,
} from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { base64 } from '../svg';
import {
  cameraLiveFrameCheck,
  type HomeCameraLiveStopWhy,
  homeCameraGrantStreamText,
  homeCameraLiveStopText,
  homeCameraLiveTime,
  homeCameraStreamNotice,
} from './cameraLive';
import { homeCameraRowView, homeCamerasAccess, homeCamerasWords } from './cameras';

const NOW = Date.parse('2027-03-12T19:05:00+01:00');
const o = { locale: 'en', timeZone: 'Europe/Amsterdam' };
const nl = { locale: 'nl-NL', timeZone: 'Europe/Amsterdam' };
const at = (minor: number, route: 'home_network' | 'own_link' | 'whombat', connected = true) =>
  homeCamerasAccess({ major: 2, minor }, { role: 'member', route, connected });

const GATE: CameraRow = {
  source: 'yard',
  camera: 'gate-bell',
  name: 'Gate bell',
  live: true,
  connected: true,
  active: [],
  last: null,
  media: ['snapshot', 'stream'],
  snapshot: ['standard'],
  stream: ['high'],
  liveView: ['low', 'medium'],
};
const { liveView: _none, ...NO_FRAMES } = GATE;

describe('where live view opens', () => {
  it('opens on the home network of a Home box at 2.41, while connected', () => {
    expect(at(41, 'home_network')).toMatchObject({ liveSpoken: true, live: true });
    expect(at(41, 'own_link')).toMatchObject({ liveSpoken: true, live: false, snapshot: true });
    expect(at(41, 'whombat')).toMatchObject({ liveSpoken: true, live: false });
    expect(at(41, 'home_network', false)).toMatchObject({ live: false });
    expect(at(40, 'home_network')).toMatchObject({ liveSpoken: false, live: false });
  });

  it('offers the row’s own live-view qualities, never its stream’s or snapshot’s', () => {
    const v = homeCameraRowView(GATE, at(41, 'home_network'), NOW, o);
    expect(v).toMatchObject({ stream: 'live', live: ['low', 'medium'] });
    expect(v.live).not.toContain('high');
    expect(homeCameraRowView({ ...GATE, stream: [] }, at(41, 'home_network'), NOW, o)).toMatchObject({
      stream: 'live',
      live: ['low', 'medium'],
    });
    expect(homeCameraRowView(NO_FRAMES, at(41, 'home_network'), NOW, o)).toMatchObject({
      stream: 'no_frames',
      live: [],
    });
    // No stream grant, no live view, whatever the row says.
    const snapshotOnly: CameraRow = { ...NO_FRAMES, media: ['snapshot'], stream: [] };
    expect(homeCameraRowView(snapshotOnly, at(41, 'home_network'), NOW, o)).toMatchObject({
      stream: null,
      live: [],
    });
  });

  it('never offers it away from home, offline or from a Home box below 2.41, and says why', () => {
    for (const access of [at(41, 'own_link'), at(41, 'whombat'), at(41, 'home_network', false)])
      expect(homeCameraRowView(GATE, access, NOW, o)).toMatchObject({ stream: 'away', live: [] });
    expect(homeCameraRowView(GATE, at(40, 'home_network'), NOW, o)).toMatchObject({
      stream: 'unavailable',
      live: [],
    });
    const w = homeCamerasWords('en').stream;
    const notice = (row: CameraRow, access: ReturnType<typeof at>) =>
      homeCameraStreamNotice([homeCameraRowView(row, access, NOW, o)], access, o)?.text ?? null;
    expect(notice(GATE, at(41, 'home_network'))).toBeNull();
    expect(notice(NO_FRAMES, at(41, 'home_network'))).toBe(w.noFrames);
    expect(notice(GATE, at(41, 'whombat'))).toBe(w.away);
    expect(notice(GATE, at(40, 'home_network'))).toBe(w.unavailable);
    expect(notice(GATE, at(40, 'whombat'))).toBe(w.older);
    expect(homeCameraGrantStreamText(at(41, 'own_link'), o)).toBe(
      homeCamerasWords('en').access.streamLine.live,
    );
    expect(homeCameraGrantStreamText(at(40, 'own_link'), nl)).toBe(
      homeCamerasWords('nl').access.streamLine.older,
    );
  });
});

/** Invented bytes that start as a JPEG does, in pages as Home sends them. */
function frameOf(size: number, over: Partial<CameraLiveFrame> = {}): CameraLiveFrame {
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = (i * 29 + 7) & 255;
  bytes.set([0xff, 0xd8, 0xff], 0);
  const data: string[] = [];
  for (let i = 0; i < size; i += CAMERA_LIVE_PAGE_BYTES)
    data.push(base64(bytes.subarray(i, i + CAMERA_LIVE_PAGE_BYTES)));
  return {
    view: 'lv_aGVhcnRoLWNvdXJ0LWxpdmU',
    frame: 1,
    quality: 'low',
    taken: '2027-03-12T19:05:01.250+01:00',
    bytes: size,
    sha256: bytesToHex(sha256(bytes)),
    data,
    ...over,
  };
}

describe('a frame before it is drawn', () => {
  it('passes whole, in its pages, at its size and SHA-256', async () => {
    const frame = frameOf(40_000);
    const out = await cameraLiveFrameCheck(frame);
    if (!('bytes' in out)) throw new Error(out.spoiled);
    expect(out.bytes).toHaveLength(40_000);
    expect(bytesToHex(sha256(out.bytes))).toBe(frame.sha256);
  });

  it('is spoiled by another digest, a short or missing page, a size past its quality or no JPEG start', async () => {
    const good = frameOf(40_000);
    expect(await cameraLiveFrameCheck({ ...good, sha256: 'a'.repeat(64) })).toEqual({ spoiled: 'digest' });
    expect(await cameraLiveFrameCheck({ ...good, data: [good.data[0] as string] })).toEqual({
      spoiled: 'size',
    });
    expect(await cameraLiveFrameCheck({ ...good, data: [good.data[0] as string, 'AAAA'] })).toEqual({
      spoiled: 'size',
    });
    expect(await cameraLiveFrameCheck({ ...good, bytes: 40_001 })).toEqual({ spoiled: 'size' });
    const big = frameOf(CAMERA_LIVE_FRAME_MAX_BYTES.low + 1);
    expect(await cameraLiveFrameCheck(big)).toEqual({ spoiled: 'size' });
    expect('bytes' in (await cameraLiveFrameCheck({ ...big, quality: 'medium' }))).toBe(true);
    const png = frameOf(900);
    const bytes = new Uint8Array(900);
    bytes.set([0x89, 0x50, 0x4e, 0x47]);
    expect(
      await cameraLiveFrameCheck({
        ...png,
        data: [base64(bytes)],
        sha256: bytesToHex(sha256(bytes)),
      }),
    ).toEqual({ spoiled: 'not_jpeg' });
  });
});

describe('what the app says', () => {
  it('words every way a view stops, in English and Dutch', () => {
    const all = new Set<HomeCameraLiveStopWhy>([
      ...CAMERA_STREAM_REFUSALS,
      ...CAMERA_LIVE_ENDS,
      'closed',
      'invalid',
      'spoiled',
      'lost',
      'hidden',
      'session',
      'revoked',
    ]);
    for (const why of all) {
      const en = homeCameraLiveStopText(why, o);
      const dutch = homeCameraLiveStopText(why, nl);
      expect(en, why).toMatch(/\S/);
      expect(dutch, why).toMatch(/\S/);
      expect(dutch, why).not.toBe(en);
      expect(en, why).not.toMatch(/[{}]/);
    }
    expect(homeCameraLiveStopText('budget', o)).toContain('6');
  });

  it('gives a frame’s time to the second, in the home’s clock', () => {
    expect(homeCameraLiveTime('2027-03-12T18:05:07.250Z', o)).toBe('19:05:07');
  });
});
