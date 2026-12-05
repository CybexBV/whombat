/**
 * Contracts 0.121.0, service dashboards (Whombat service-dashboards.md SD-06…SD-11; CT-1000…CT-1014): pictures,
 * buttons on cells, lines, panels, notices and the page's head, the gallery and controls panels, and the action body.
 */
import { describe, expect, it } from 'vitest';
import { THING_IMAGE_TRANSFER, ThingActionBody, thingImagePath } from '../contracts/index.js';
import {
  ThingControl,
  ThingGalleryItem,
  ThingImageRef,
  ThingPage,
  ThingPageButton,
  ThingPageCell,
  ThingPageItem,
  ThingPageNotice,
  ThingPagePanel,
  thingPanelPlace,
} from './thing-page.js';

const REF = 'eyJjIjoiY29uX3BsZXgiLCJzIjoiYyJ9.q3Vx9LpA0dZkT7mW2bNcYe';
const poster = { ref: REF, alt: 'Poster of Dune: Part Two', shape: 'poster' } as const;
const approve = {
  action: 'approve',
  target: '412',
  label: 'Approve',
  icon: 'check',
  tone: 'primary',
  allowed: true,
};
const decline = {
  action: 'decline',
  target: '412',
  label: 'Decline',
  icon: 'close',
  confirm: { title: 'Decline “Wicked”?', body: 'Sam is told it was declined.', button: 'Decline' },
  allowed: true,
};
const lookOnly = { action: 'pause', label: 'Pause', allowed: false, reason: 'Look only: changes are off.' };

const ok = (schema: { safeParse(v: unknown): { success: boolean } }, v: unknown) =>
  expect(schema.safeParse(v).success).toBe(true);
const no = (schema: { safeParse(v: unknown): { success: boolean } }, v: unknown) =>
  expect(schema.safeParse(v).success).toBe(false);

describe('pictures (CT-1000)', () => {
  it('takes a signed ref and builds its path, refusing anything that could leave it', () => {
    ok(ThingImageRef, REF);
    ok(ThingImageRef, 'fx-poster-dune-part-two.fixture');
    no(ThingImageRef, 'two.dots.in-this-ref');
    no(ThingImageRef, '../../etc/passwd.x1234567');
    no(ThingImageRef, 'percent%2eencoded.abcdefgh');
    expect(thingImagePath('lumio-bv', 'connection:con_plex', REF)).toBe(
      `/api/v1/burrows/lumio-bv/things/connection%3Acon_plex/images/${REF}`,
    );
    const params = THING_IMAGE_TRANSFER.image.params;
    expect(params.safeParse({ burrow: 'lumio-bv', thing: 'connection:con_plex', ref: 'x.y' }).success).toBe(
      false,
    );
  });
});

describe('buttons (CT-1001…CT-1003, CT-1012, CT-1014)', () => {
  it('takes the brief’s buttons and refuses what is out of range', () => {
    ok(ThingPageButton, approve);
    ok(ThingPageButton, decline);
    ok(ThingPageButton, lookOnly);
    ok(ThingPageButton, {
      action: 'toggle',
      target: 'light.hall',
      value: false,
      label: 'Turn off',
      allowed: true,
    });
    no(ThingPageButton, { ...approve, allowed: undefined });
    no(ThingPageButton, { ...approve, action: 'Approve' });
    no(ThingPageButton, { ...approve, value: { on: true } });
    no(ThingPageButton, { ...approve, icon: 'rocket' });
    no(ThingPageButton, { ...decline, confirm: { title: 'Sure?', body: '', button: 'Yes' } });
    // At most four on a panel's head.
    const table = {
      kind: 'table',
      id: 'queue',
      title: 'Queue',
      buttons: [lookOnly, approve, decline],
      columns: [{ key: 'name', label: 'Name' }],
      rows: [],
    };
    ok(ThingPagePanel, table);
    no(ThingPagePanel, { ...table, buttons: [approve, approve, approve, approve, approve] });
  });

  it('puts a button in a cell, buttons on a line, a link out on both, and one on a Worth a look line', () => {
    ok(ThingPageCell, {
      text: 'Scan',
      action: { ...approve, action: 'scan', label: 'Scan', icon: 'search' },
    });
    no(ThingPageCell, { text: 'example.com', url: 'not a url' });
    ok(ThingPageItem, {
      id: 'issue-17',
      title: 'Subtitles out of sync',
      image: poster,
      url: 'http://10.100.0.20:5055/issues/17',
      actions: [{ ...approve, action: 'resolve_issue', label: 'Mark resolved' }],
    });
    no(ThingPageItem, { id: 'i', title: 't', actions: [approve, approve, approve, approve] });
    ok(ThingPageNotice, {
      id: 'failed',
      tone: 'bad',
      icon: 'download',
      title: 'A request failed: Gladiator II',
      action: { action: 'retry', target: '398', label: 'Retry', icon: 'retry', allowed: true },
    });
  });
});

describe('galleries (CT-1004)', () => {
  const item = {
    id: '412',
    title: 'Wicked: For Good',
    sub: '2025 · Asked by Sam',
    image: poster,
    badge: { text: 'Converting', tone: 'warn' },
    progress: 0.63,
    note: '63 % · 12 min left',
    at: '2026-10-21T19:00:00.000Z',
    muted: false,
    href: '/things/connection%3Acon_sabnzbd',
    url: 'http://10.100.0.20:5055/movie/1',
    actions: [approve, decline],
  };

  it('takes the brief’s item and panel, and refuses what is out of range', () => {
    ok(ThingGalleryItem, item);
    const gallery = {
      kind: 'gallery',
      id: 'waiting',
      title: 'Waiting for approval',
      shape: 'poster',
      items: [item],
    };
    ok(ThingPagePanel, gallery);
    expect(thingPanelPlace(ThingPagePanel.parse({ ...gallery, width: 'wide' }), false)).toBe('main');
    no(ThingGalleryItem, { ...item, progress: 1.01 });
    // A gallery item links inside Whombat only; outside links go in `url`.
    no(ThingGalleryItem, { ...item, href: 'https://elsewhere.example' });
    no(ThingPagePanel, { kind: 'gallery', id: 'g', title: 'G', items: [] });
  });
});

describe('controls (CT-1005)', () => {
  const light = {
    id: 'light.living_room',
    label: 'Ceiling light',
    icon: 'light',
    state: 'On · 80 %',
    on: true,
    toggle: { action: 'toggle', target: 'light.living_room', value: false, label: 'Turn off', allowed: true },
  };
  const thermostat = {
    id: 'climate.living_room',
    label: 'Thermostat',
    icon: 'thermostat',
    state: '20.8 °C now',
    stepper: {
      value: 21.5,
      min: 7,
      max: 30,
      step: 0.5,
      unit: '°C',
      button: { action: 'set_temperature', target: 'climate.living_room', label: 'Set', allowed: true },
    },
  };
  const lock = {
    id: 'lock.front_door',
    label: 'Front door',
    icon: 'lock',
    state: 'Locked',
    buttons: [{ ...decline, action: 'unlock', label: 'Unlock', icon: 'unlock', tone: 'danger' }],
  };
  const camera = {
    id: 'camera.garden',
    label: 'Garden',
    icon: 'camera',
    image: { ...poster, shape: 'wide' },
  };

  it('takes switches, steppers, buttons and pictures in groups, and refuses a stepper out of its range', () => {
    for (const c of [light, thermostat, lock, camera]) ok(ThingControl, c);
    ok(ThingPagePanel, {
      kind: 'controls',
      id: 'controls',
      title: 'Controls',
      groups: [
        { id: 'living_room', title: 'Living room', items: [light, thermostat] },
        { id: 'hall', title: 'Hall', items: [lock, camera] },
      ],
    });
    no(ThingControl, { ...light, on: undefined });
    no(ThingControl, { ...thermostat, stepper: { ...thermostat.stepper, value: 31 } });
    no(ThingControl, { ...thermostat, stepper: { ...thermostat.stepper, value: 6.5 } });
    no(ThingControl, { ...thermostat, stepper: { ...thermostat.stepper, min: 30, max: 7 } });
    no(ThingControl, { ...thermostat, stepper: { ...thermostat.stepper, step: 0 } });
    no(ThingControl, { ...thermostat, stepper: { ...thermostat.stepper, button: undefined } });
  });
});

describe('the page and the action (CT-1006, CT-1010, CT-1014)', () => {
  const page = {
    id: 'connection:con_plex',
    kind: 'connection',
    connectionId: 'con_plex',
    catalogId: 'plex',
    name: 'Plex',
    icon: 'plex',
    status: 'ok',
    badge: 'Running fine',
    facts: [],
    runsOn: null,
    settings: true,
    actions: [],
    buttons: [{ action: 'check_updates', label: 'Check for updates', icon: 'search', allowed: true }],
    readAt: '2026-10-21T19:00:00.000Z',
    refreshS: 5,
    tabs: [{ key: 'overview', label: 'Summary', panels: [] }],
  };

  it('takes head buttons and a live page’s refresh, and sends the button’s action, target and value', () => {
    ok(ThingPage, page);
    no(ThingPage, { ...page, buttons: [approve, approve, approve, approve, approve] });
    no(ThingPage, { ...page, refreshS: 4 });
    ok(ThingActionBody, { action: 'approve', target: '412' });
    ok(ThingActionBody, { action: 'set_temperature', target: 'climate.living_room', value: 21.5 });
    no(ThingActionBody, { action: 'speed', value: [1] });
    no(ThingActionBody, { action: 'Not a key' });
  });
});
