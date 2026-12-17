// @vitest-environment jsdom
/**
 * Cameras on the web (Home API 2.31), against a stand-in Home box for a made-up home, Hearth Court, whose picture is a
 * few invented bytes: the card shows only from 2.31; Snapshot only where the person's own grant opens it; the picture
 * shows once checked, from an address only this page holds, revoked when the sheet closes and focus goes back to the
 * button that opened it; a spoiled one never shows. The owner's camera access lists grants by person with Revoke
 * naming camera and person, gives nothing chosen for them, names what is missing and sends once at the revision seen;
 * nobody else sees it or asks for it.
 */
import { createHash } from 'node:crypto';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { base64 } from '@whombat/client';
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type CameraGrantRow,
  type CameraRow,
  fillWords,
  type HomeAppApi,
  homeCamerasWords,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HouseholdCameraAccess } from './HouseholdCameraAccess';
import { type HomeCamerasPlace, HouseholdCameras } from './HouseholdCameras';

const W = homeCamerasWords('en');
const O: HomeViewOptions = { locale: 'en' };
type Input = Record<string, unknown>;

const GATE: CameraRow = {
  source: 'yard',
  camera: 'gate-bell',
  name: 'Gate bell',
  live: true,
  connected: true,
  active: ['doorbell'],
  last: { kind: 'doorbell', at: new Date(Date.now() - 60_000).toISOString() },
  media: ['snapshot'],
  snapshot: ['standard'],
  stream: [],
};
const SHED: CameraRow = {
  ...GATE,
  camera: 'shed',
  name: 'Shed',
  active: [],
  last: null,
  media: [],
  snapshot: [],
};
const ILSE: CameraGrantRow = {
  grant: 'cg_aaaaaaaaaaaaaaaa',
  person: 'hp_ilsevandenbergaa',
  name: 'Ilse',
  role: 'member',
  roleNow: 'member',
  source: 'yard',
  camera: 'gate-bell',
  ops: ['snapshot'],
  from: '2027-03-01T10:00:00+01:00',
  until: '2099-03-31T10:00:00+02:00',
};
const PEOPLE = {
  you: 'hp_wilhearthcourtaa',
  people: [
    { person: 'hp_wilhearthcourtaa', name: 'Wil', role: 'owner', since: '2026-01-01T00:00:00Z', ways: null },
    {
      person: 'hp_ilsevandenbergaa',
      name: 'Ilse',
      role: 'member',
      since: '2026-01-01T00:00:00Z',
      ways: null,
    },
  ],
};

/** Invented bytes that start as a JPEG does: no real picture anywhere in this test. */
function jpeg(size: number): Uint8Array {
  const b = new Uint8Array(size);
  for (let i = 0; i < size; i++) b[i] = (i * 11 + 1) & 255;
  b.set([0xff, 0xd8, 0xff], 0);
  return b;
}
const PICTURE = jpeg(700);

function homeBox({ spoil = false } = {}) {
  const sent: { call: string; input: Input }[] = [];
  let rev = 4;
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      sent.push({ call, input });
      if (call === 'cameras') return { cameras: [GATE, SHED], next: null };
      if (call === 'people') return PEOPLE;
      if (call === 'cameras.access') return { status: 'grants', revision: rev, grants: [ILSE], next: null };
      if (call === 'cameras.access.set') {
        if (input.revision !== rev) return { status: 'refused', why: 'stale', revision: rev };
        rev += 1;
        return {
          status: 'granted',
          revision: rev,
          grant: { ...ILSE, grant: 'cg_bbbbbbbbbbbbbbbb', camera: 'shed' },
        };
      }
      if (call === 'cameras.snapshot') {
        const at = Date.now();
        return {
          status: 'piece',
          snapshot: 'sn_aGVhcnRoLWNvdXJ0LWdhdA',
          source: 'yard',
          camera: 'gate-bell',
          quality: 'standard',
          contentType: 'image/jpeg',
          taken: new Date(at).toISOString(),
          holds: new Date(at + 30_000).toISOString(),
          bytes: PICTURE.length,
          sha256: spoil ? 'f'.repeat(64) : createHash('sha256').update(PICTURE).digest('hex'),
          count: 1,
          index: 0,
          data: base64(PICTURE),
        };
      }
      throw new Error(`unexpected ${call}`);
    }) as HomeAppApi['call'],
  };
  return { app, sent };
}

function placeOf(
  app: HomeAppApi,
  {
    minor = 31,
    role = 'member',
    route = 'home_network',
  }: { minor?: number; role?: string; route?: string } = {},
): HomeCamerasPlace {
  return {
    app,
    box: 'hb_hearth',
    version: { major: 2, minor },
    role,
    route,
    connected: true,
    session: `hp_wil|${role}|${route}`,
  } as HomeCamerasPlace;
}

function show(page: ReactNode) {
  return render(<QueryClientProvider client={makeHomeBoxQueryClient()}>{page}</QueryClientProvider>);
}

const urls = { made: [] as string[], revoked: [] as string[] };
beforeEach(() => {
  urls.made = [];
  urls.revoked = [];
  let n = 0;
  Object.assign(URL, {
    createObjectURL: () => {
      const url = `blob:hearth/${++n}`;
      urls.made.push(url);
      return url;
    },
    revokeObjectURL: (url: string) => urls.revoked.push(url),
  });
});
afterEach(() => cleanup());

describe('cameras on Home on the web', () => {
  it('offers Snapshot only where the grant opens it, and shows the checked picture until Close', async () => {
    const { app, sent } = homeBox();
    show(<HouseholdCameras place={placeOf(app)} o={O} />);
    const take = await screen.findByRole('button', {
      name: fillWords(W.snapshot.takeOf, { name: 'Gate bell' }),
    });
    expect(screen.queryByRole('button', { name: fillWords(W.snapshot.takeOf, { name: 'Shed' }) })).toBeNull();
    take.focus();
    fireEvent.click(take);
    const dialog = await screen.findByRole('dialog');
    const img = await within(dialog).findByRole('img');
    expect(img.getAttribute('src')).toBe(urls.made[0]);
    expect(img.getAttribute('alt')).toContain('Gate bell');
    expect(img.getAttribute('draggable')).toBe('false');
    expect(sent.filter((s) => s.call === 'cameras.snapshot').map((s) => s.input)).toEqual([
      { action: 'take', source: 'yard', camera: 'gate-bell', quality: 'standard' },
    ]);
    fireEvent.click(within(dialog).getByRole('button', { name: W.snapshot.close }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(urls.revoked).toEqual(urls.made);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: fillWords(W.snapshot.takeOf, { name: 'Gate bell' }) }),
      ),
    );
  });

  it('never shows a picture whose fingerprint differs, and says why', async () => {
    const { app } = homeBox({ spoil: true });
    show(<HouseholdCameras place={placeOf(app)} o={O} />);
    fireEvent.click(
      await screen.findByRole('button', { name: fillWords(W.snapshot.takeOf, { name: 'Gate bell' }) }),
    );
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText(W.snapshot.spoiled.digest);
    expect(within(dialog).queryByRole('img')).toBeNull();
    expect(urls.made).toEqual([]);
  });

  it('shows nothing and asks nothing below 2.31; through a Whombat it offers no Snapshot and says why', async () => {
    const older = homeBox();
    show(<HouseholdCameras place={placeOf(older.app, { minor: 30 })} o={O} />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.queryByText(W.title)).toBeNull();
    expect(older.sent).toEqual([]);
    cleanup();
    const relay = homeBox();
    show(<HouseholdCameras place={placeOf(relay.app, { route: 'whombat' })} o={O} />);
    await screen.findByText(W.snapshot.route);
    expect(
      screen.queryByRole('button', { name: fillWords(W.snapshot.takeOf, { name: 'Gate bell' }) }),
    ).toBeNull();
  });
});

describe('camera access on the web', () => {
  it('lists grants by person and gives exactly what the owner chose, once, at the revision seen', async () => {
    const { app, sent } = homeBox();
    show(<HouseholdCameraAccess place={placeOf(app, { role: 'owner' })} o={O} />);
    await screen.findByRole('button', {
      name: fillWords(W.access.revokeOf, { camera: 'Gate bell', name: 'Ilse' }),
    });
    const give = screen.getByRole('button', { name: W.access.give });
    give.focus();
    fireEvent.click(give);
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('radio', { name: /Ilse/ });
    for (const input of within(dialog).queryAllByRole('radio'))
      expect((input as HTMLInputElement).checked).toBe(false);
    for (const input of within(dialog).queryAllByRole('checkbox'))
      expect((input as HTMLInputElement).checked).toBe(false);
    fireEvent.click(within(dialog).getByRole('button', { name: W.access.give }));
    expect(sent.filter((s) => s.call === 'cameras.access.set')).toEqual([]);
    expect(dialog.textContent).toContain(W.access.form.choosePerson);
    fireEvent.click(within(dialog).getByRole('radio', { name: /Ilse/ }));
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Shed' }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: W.access.what.snapshot }));
    fireEvent.click(within(dialog).getByRole('radio', { name: W.access.form.d7 }));
    fireEvent.click(within(dialog).getByRole('button', { name: W.access.give }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent.filter((s) => s.call === 'cameras.access.set').map((s) => s.input)).toEqual([
      { revision: 4, person: ILSE.person, source: 'yard', camera: 'shed', ops: ['snapshot'], days: 7 },
    ]);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: W.access.give })),
    );
  });

  it('is the owner’s alone: a member sees none and asks nothing', async () => {
    const { app, sent } = homeBox();
    show(<HouseholdCameraAccess place={placeOf(app, { role: 'member' })} o={O} />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.queryByText(W.access.title)).toBeNull();
    expect(sent).toEqual([]);
  });
});
