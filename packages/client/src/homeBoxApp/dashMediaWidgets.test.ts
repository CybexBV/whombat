/**
 * The Media player and Doorbell and camera widgets without React: which player or camera a card shows, only the
 * controls a player's `may` offers (its remote keys, its volume ceiling), a stale or blocked player said so, and a
 * camera's snapshot offered only where the person's own grant opens one now. Juniper Row and its players are invented.
 */
import type { CameraRow, MediaPlayerRow } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { homeMediaNames, homeMediaWords } from '../homeBox/mediaSteps';
import { dashMediaWords } from '../i18n/messages/dashMedia';
import { homeCamerasAccess, homeCamerasWords } from './cameras';
import {
  dashCameraCardView,
  dashCameraPick,
  dashMediaCardView,
  dashMediaKeyAct,
  dashMediaPick,
  dashMediaVolumeAct,
} from './dashMediaWidgets';
import { homeMediaAccess, homeMediaPlayerView } from './media';

const o = { locale: 'en', timeZone: 'Europe/Amsterdam' };
const nl = { locale: 'nl-NL', timeZone: 'Europe/Amsterdam' };
const NOW = Date.parse('2027-05-06T21:00:00+02:00');
const V38 = { major: 2, minor: 38 };
const W = dashMediaWords('en');

const DEN: MediaPlayerRow = {
  player: 'den-speaker',
  device: 'den-speaker',
  name: 'Den speaker',
  room: 'den',
  kind: 'media_player',
  via: 'heos',
  private: false,
  availability: 'online',
  fresh: true,
  observed: '2027-05-06T20:59:00+02:00',
  power: 'on',
  playback: 'playing',
  appliance: 'ready',
  volume: 30,
  muted: false,
  source: 'aux',
  radio: null,
  screen: null,
  group: null,
  lampHours: null,
  faults: [],
  manual: null,
  last: null,
  may: {
    permission: 'allowed',
    acts: ['set_volume', 'set_mute', 'select_source', 'remote_action'],
    sources: [{ source: 'aux', name: 'Record player', kind: 'aux' }],
    presets: [],
    keys: ['play', 'pause', 'next', 'previous'],
    maxVolume: 70,
  },
};
const MAY = DEN.may as NonNullable<MediaPlayerRow['may']>;
const LOFT: MediaPlayerRow = {
  ...DEN,
  player: 'loft-tv',
  device: 'loft-tv',
  name: 'Loft TV',
  room: 'loft',
  kind: 'tv',
};
const SCREEN: MediaPlayerRow = {
  ...DEN,
  player: 'den-screen',
  device: 'den-screen',
  name: 'Den screen',
  kind: 'projection_screen',
  screen: { state: 'up', position: 0 },
  may: null,
};

const member = homeMediaAccess(V38, { role: 'member', route: 'home_network', connected: true });
const away = homeMediaAccess(V38, { role: 'member', route: 'home_network', connected: false });
const names = homeMediaNames([DEN, LOFT], null, (id) => (id === 'den' ? 'Den' : null));
const card = (row: MediaPlayerRow, access = member, opts = o) =>
  dashMediaCardView(homeMediaPlayerView(row, { access, groups: null, names, now: NOW }, opts), opts);

describe('which player a card shows', () => {
  it('keeps the chosen player while Home lists it, else the page room’s, else the first that isn’t a screen', () => {
    expect(dashMediaPick([SCREEN, DEN, LOFT], 'loft', 'den-speaker')).toBe('den-speaker');
    expect(dashMediaPick([SCREEN, DEN, LOFT], 'loft', 'gone')).toBe('loft-tv');
    expect(dashMediaPick([SCREEN, DEN, LOFT], 'den', null)).toBe('den-speaker');
    expect(dashMediaPick([SCREEN, LOFT], null, null)).toBe('loft-tv');
    expect(dashMediaPick([SCREEN], null, null)).toBe('den-screen');
    expect(dashMediaPick([], 'den', null)).toBeNull();
  });
});

describe('a player’s card', () => {
  it('shows what Home heard and only the controls its may offers', () => {
    const v = card(DEN);
    expect(v).toMatchObject({
      name: 'Den speaker',
      roomName: 'Den',
      status: W.media.playing,
      sub: 'Record player',
      playing: true,
      previous: true,
      toggle: 'pause',
      next: true,
      volume: { now: 30, max: 70, set: true, step: false },
      mute: { muted: false },
      blocked: null,
      note: null,
    });
  });

  it('offers play when paused, stop when it can’t pause, and nothing it has no key for', () => {
    expect(card({ ...DEN, playback: 'paused' }).toggle).toBe('play');
    const stopOnly = { ...DEN, may: { ...MAY, keys: ['stop' as const] } };
    expect(card(stopOnly)).toMatchObject({ toggle: 'stop', previous: false, next: false });
    const noKeys = {
      ...DEN,
      may: { ...MAY, acts: ['set_volume' as const], keys: [], sources: [] },
    };
    expect(card(noKeys)).toMatchObject({ toggle: null, previous: false, next: false, mute: null });
  });

  it('says a player that is off or not connected as Home heard it, never as playing', () => {
    expect(card({ ...DEN, playback: 'idle', power: 'standby' }).status).toBe(
      homeMediaWords('en').power.standby,
    );
    const gone = card({ ...DEN, availability: 'offline', playback: 'unknown', fresh: false });
    expect(gone.status).toBe(homeMediaWords('en').availability.offline);
    expect(gone.blocked).toBe('offline');
    expect(gone.note).toBe(homeMediaWords('en').control.offlineOne);
    expect(gone.stale).not.toBeNull();
  });

  it('says why nothing can be sent while the app is offline or the player offers nothing', () => {
    expect(card(DEN, away)).toMatchObject({ blocked: 'away', note: homeMediaWords('en').control.away });
    expect(card({ ...DEN, may: null })).toMatchObject({ blocked: 'look', toggle: null, volume: null });
  });

  it('names its kind when it reports no source, in Dutch too', () => {
    expect(card({ ...LOFT, source: null }, member, nl).sub).toBe(homeMediaWords('nl-NL').kinds.tv);
    expect(card({ ...DEN, playback: 'paused' }, member, nl).status).toBe(
      dashMediaWords('nl-NL').media.paused,
    );
  });

  it('sends only its own remote keys and whole volumes within its ceiling', () => {
    expect(dashMediaKeyAct('next')).toEqual({ kind: 'remote_action', key: 'next' });
    expect(dashMediaVolumeAct(42.4, 70)).toEqual({ kind: 'set_volume', percent: 42 });
    expect(dashMediaVolumeAct(71, 70)).toBeNull();
    expect(dashMediaVolumeAct(-1, 70)).toBeNull();
    expect(dashMediaVolumeAct(Number.NaN, 70)).toBeNull();
  });
});

/* Juniper Row's cameras: a porch doorbell with a grant, a drive camera without. */
const PORCH: CameraRow = {
  source: 'front',
  camera: 'porch',
  name: 'Porch',
  live: true,
  connected: true,
  active: [],
  last: { kind: 'doorbell', at: '2027-05-06T20:48:00+02:00' },
  media: ['snapshot', 'stream'],
  snapshot: ['high', 'standard'],
  stream: ['low'],
};
const DRIVE: CameraRow = {
  source: 'front',
  camera: 'drive',
  name: 'Drive',
  live: true,
  connected: false,
  active: ['vehicle'],
  last: { kind: 'vehicle', at: '2027-05-06T20:55:00+02:00' },
  media: [],
  snapshot: [],
  stream: [],
};

const home = homeCamerasAccess(V38, { role: 'member', route: 'home_network', connected: true });
const relay = homeCamerasAccess(V38, { role: 'member', route: 'whombat', connected: true });
const offline = homeCamerasAccess(V38, { role: 'member', route: 'home_network', connected: false });

describe('which camera a card shows', () => {
  it('keeps the chosen camera, else a doorbell, else the latest event, else the first', () => {
    expect(dashCameraPick([DRIVE, PORCH], 'front/drive')).toBe('front/drive');
    expect(dashCameraPick([DRIVE, PORCH], 'gone/cam')).toBe('front/porch');
    const quiet = {
      ...PORCH,
      camera: 'side',
      last: { kind: 'motion' as const, at: '2027-05-06T19:00:00+02:00' },
    };
    expect(dashCameraPick([quiet, DRIVE], null)).toBe('front/drive');
    expect(dashCameraPick([{ ...DRIVE, last: null, active: [] }], null)).toBe('front/drive');
    expect(dashCameraPick([], null)).toBeNull();
  });
});

describe('a camera’s card', () => {
  it('says the last ring and offers a standard snapshot only through the person’s own grant', () => {
    const v = dashCameraCardView(PORCH, home, NOW, o);
    expect(v).toMatchObject({
      key: 'front/porch',
      status: 'live',
      statusText: W.camera.online,
      event: { doorbell: true, title: W.camera.events.doorbell, sub: '20:48' },
      snapshot: 'standard',
      why: null,
      live: 'unavailable',
    });
    expect(v.liveText).toBe(homeCamerasWords('en').stream.unavailable);
  });

  it('says why no picture is offered: no grant, a route that doesn’t open one, or offline', () => {
    expect(dashCameraCardView(DRIVE, home, NOW, o)).toMatchObject({
      snapshot: null,
      why: 'grant',
      status: 'disconnected',
      live: null,
      event: { doorbell: false, title: W.camera.events.vehicle },
    });
    expect(dashCameraCardView(DRIVE, home, NOW, o).event?.sub).toContain('20:55');
    expect(dashCameraCardView(PORCH, relay, NOW, o)).toMatchObject({
      snapshot: null,
      why: 'route',
      live: 'away',
    });
    expect(dashCameraCardView(PORCH, offline, NOW, o)).toMatchObject({ snapshot: null, why: 'offline' });
  });

  it('dates an event of another day and has nothing to say before the first one', () => {
    const earlier = { ...PORCH, last: { kind: 'package' as const, at: '2027-05-02T09:10:00+02:00' } };
    expect(dashCameraCardView(earlier, home, NOW, o).event?.sub).toContain('2');
    expect(dashCameraCardView(earlier, home, NOW, nl).event?.title).toBe(
      dashMediaWords('nl-NL').camera.events.package,
    );
    expect(dashCameraCardView({ ...PORCH, last: null }, home, NOW, o).event).toBeNull();
  });
});
