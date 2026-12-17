// @vitest-environment jsdom
/**
 * Players and screens on the web (Home API 2.35), against a stand-in Home box for a made-up home, Larkspur Lane: the
 * card shows only from 2.35 and asks nothing before; a player's controls are only what its `may` lists; each press is
 * one request, sent once, and a lost answer is said as unknown and never sent again; “Ask me” sends only after the
 * person's yes, as a new request; an offline player or an offline app sends nothing. An automation's review shows its
 * steps at their places, chooses no grant length, grants the review read and reads it again when Home says it changed;
 * revoking asks first. The editor shows an existing step exactly and keeps a player Home doesn't list.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  type HomeDoForm,
  type HomeMediaStepForm,
  type HomeViewOptions,
  homeEditorChoices,
  homeMediaChoices,
  homeMediaNames,
  homeMediaWords,
} from '@whombat/client/home-box';
import {
  fillWords,
  type HomeAppApi,
  homeMediaAccess,
  type MediaPlayerRow,
  type MediaReviewOutput,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { HomeMediaReviewCard } from './HomeMediaGrant';
import { MediaStepFields } from './HomeRuleEditorMedia';
import type { HomeCamerasPlace } from './HouseholdCameras';
import { HouseholdMedia } from './HouseholdMedia';

const W = homeMediaWords('en');
const NL = homeMediaWords('nl');
const O: HomeViewOptions = { locale: 'en' };
type Input = Record<string, unknown>;

const SPEAKER: MediaPlayerRow = {
  player: 'lounge-speaker',
  device: 'lounge-speaker',
  name: 'Lounge speaker',
  room: 'lounge',
  kind: 'media_player',
  via: 'heos',
  private: false,
  availability: 'online',
  fresh: true,
  observed: new Date(Date.now() - 60_000).toISOString(),
  power: 'on',
  playback: 'playing',
  appliance: 'ready',
  volume: 20,
  muted: false,
  source: null,
  radio: null,
  screen: null,
  group: null,
  lampHours: null,
  faults: [],
  manual: null,
  last: null,
  may: {
    permission: 'allowed',
    acts: ['set_volume', 'step_volume', 'set_mute', 'tune_radio'],
    sources: [],
    presets: [{ preset: 'harbour-fm', name: 'Harbour FM', band: 'fm' }],
    keys: [],
    maxVolume: 60,
  },
};
const PROJECTOR: MediaPlayerRow = {
  ...SPEAKER,
  player: 'cinema-projector',
  device: 'cinema-projector',
  name: 'Cinema projector',
  room: 'cinema',
  kind: 'projector',
  volume: null,
  playback: 'idle',
  power: 'standby',
  may: {
    permission: 'ask',
    acts: ['display_power'],
    sources: [],
    presets: [],
    keys: [],
    maxVolume: 0,
  },
};
const PORCH: MediaPlayerRow = {
  ...SPEAKER,
  player: 'porch-speaker',
  device: 'porch-speaker',
  name: 'Porch speaker',
  room: 'porch',
  availability: 'offline',
  fresh: false,
};

type Answer = (input: Input, n: number) => unknown;

function homeBox({
  act: answer,
  review,
  speaker = () => SPEAKER,
}: {
  act?: Answer;
  review?: () => MediaReviewOutput;
  speaker?: () => MediaPlayerRow;
} = {}) {
  const sent: { call: string; input: Input }[] = [];
  let acts = 0;
  const app: HomeAppApi = {
    call: (async (call: string, input: Input) => {
      sent.push({ call, input });
      if (call === 'media') return { players: [speaker(), PROJECTOR, PORCH], groups: [], next: null };
      if (call === 'media.act') {
        acts += 1;
        if (answer) return answer(input, acts);
        return { status: 'confirmed', request: input.request, player: input.player, again: false };
      }
      if (call === 'media.review') return review ? review() : REVIEW;
      if (call === 'media.grant') return { status: 'refused', why: 'stale' };
      if (call === 'media.revoke') return { status: 'revoked' };
      throw new Error(`unexpected ${call}`);
    }) as HomeAppApi['call'],
  };
  return { app, sent };
}

function placeOf(
  app: HomeAppApi,
  {
    minor = 35,
    role = 'member',
    route = 'home_network',
    connected = true,
  }: { minor?: number; role?: string; route?: string; connected?: boolean } = {},
): HomeCamerasPlace {
  return {
    app,
    box: 'hb_larkspur',
    version: { major: 2, minor },
    role,
    route: connected ? route : null,
    connected,
    session: connected ? `hp_ada|${role}|${route}` : null,
  } as HomeCamerasPlace;
}

function show(page: ReactNode) {
  return render(<QueryClientProvider client={makeHomeBoxQueryClient()}>{page}</QueryClientProvider>);
}

const ROOMS = new Map([
  ['lounge', 'Lounge'],
  ['cinema', 'Cinema'],
  ['porch', 'Porch'],
]);

async function openPlayer(name: string) {
  const row = await screen.findByRole('button', { name: new RegExp(name) });
  row.focus();
  fireEvent.click(row);
  return screen.findByRole('dialog');
}

const acts = (sent: { call: string; input: Input }[]) => sent.filter((s) => s.call === 'media.act');

afterEach(() => cleanup());

describe('players and screens on the web', () => {
  it('shows nothing and asks nothing below 2.35', async () => {
    const { app, sent } = homeBox();
    show(<HouseholdMedia place={placeOf(app, { minor: 34 })} o={O} rooms={ROOMS} />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.queryByText(W.title)).toBeNull();
    expect(sent).toEqual([]);
  });

  it('updates the volume field from the new reading after Louder, without sending the old value', async () => {
    let volume = 20;
    const { app, sent } = homeBox({
      speaker: () => ({ ...SPEAKER, volume }),
      act: (input) => {
        volume = 23; // The player reports its own rounded value.
        return { status: 'confirmed', request: input.request, player: input.player, again: false };
      },
    });
    show(<HouseholdMedia place={placeOf(app)} o={O} rooms={ROOMS} />);
    const dialog = await openPlayer('Lounge speaker');
    const field = within(dialog).getByRole('spinbutton', { name: /Volume/ });
    expect(field).toHaveProperty('value', '20');
    fireEvent.click(within(dialog).getByRole('button', { name: /Louder/ }));
    await waitFor(() => expect(field).toHaveProperty('value', '23'));
    expect(acts(sent)).toHaveLength(1);
  });

  it('sends one press once with a request of its own, and only what the player lists', async () => {
    const { app, sent } = homeBox();
    show(<HouseholdMedia place={placeOf(app)} o={O} rooms={ROOMS} />);
    const dialog = await openPlayer('Lounge speaker');
    // No power or remote: the speaker doesn't list them.
    expect(within(dialog).queryByRole('button', { name: /Turn on/ })).toBeNull();
    const volume = within(dialog).getByRole('spinbutton', { name: /Volume/ });
    fireEvent.change(volume, { target: { value: '75' } });
    // Above the ceiling: nothing to send.
    expect(within(dialog).getByRole('button', { name: /Set volume/ })).toHaveProperty('disabled', true);
    fireEvent.change(volume, { target: { value: '35' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Set volume/ }));
    await within(dialog).findByText(fillWords(W.outcome.confirmed, { name: 'Lounge speaker' }));
    fireEvent.click(within(dialog).getByRole('button', { name: /Louder/ }));
    await waitFor(() => expect(acts(sent)).toHaveLength(2));
    const [first, second] = acts(sent).map((s) => s.input);
    expect(first).toMatchObject({
      player: 'lounge-speaker',
      act: { kind: 'set_volume', percent: 35 },
      confirmed: false,
    });
    expect(first).not.toHaveProperty('room');
    expect(second).toMatchObject({ act: { kind: 'step_volume', direction: 'up', stepPct: 5 } });
    expect(first?.request).not.toBe(second?.request);
  });

  it('says a lost answer as unknown and never sends it again', async () => {
    const { app, sent } = homeBox({
      act: () => {
        // The connection went before an answer came.
        throw new Error('connection closed');
      },
    });
    show(<HouseholdMedia place={placeOf(app)} o={O} rooms={ROOMS} />);
    const dialog = await openPlayer('Lounge speaker');
    fireEvent.click(within(dialog).getByRole('button', { name: /Mute/ }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toContain('isn’t known');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(acts(sent)).toHaveLength(1);
  });

  it('asks before an “Ask me” player acts, and sends only the yes, as a new request', async () => {
    const { app, sent } = homeBox();
    show(<HouseholdMedia place={placeOf(app)} o={O} rooms={ROOMS} />);
    const dialog = await openPlayer('Cinema projector');
    fireEvent.click(within(dialog).getByRole('button', { name: /Turn on/ }));
    await within(dialog).findByText(/It asks before each action/);
    expect(acts(sent)).toEqual([]);
    // The question takes the focus at its yes.
    await waitFor(() => expect(document.activeElement?.textContent).toBe(W.control.askYes));
    fireEvent.click(within(dialog).getByRole('button', { name: W.control.askNo }));
    expect(acts(sent)).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: /Turn on/ }));
    fireEvent.click(await within(dialog).findByRole('button', { name: W.control.askYes }));
    await waitFor(() => expect(acts(sent)).toHaveLength(1));
    expect(acts(sent)[0]?.input).toMatchObject({ act: { kind: 'display_power', on: true }, confirmed: true });
  });

  it('sends nothing to a player that isn’t connected, or while the app is offline', async () => {
    const one = homeBox();
    show(<HouseholdMedia place={placeOf(one.app)} o={O} rooms={ROOMS} />);
    const dialog = await openPlayer('Porch speaker');
    within(dialog).getByText(W.control.offlineOne);
    expect(within(dialog).getByRole('button', { name: /Mute/ })).toHaveProperty('disabled', true);
    fireEvent.click(within(dialog).getByRole('button', { name: /Mute/ }));
    expect(acts(one.sent)).toEqual([]);
    cleanup();
    // Offline with a last read: what shows is as Home heard it, and nothing sends.
    const two = homeBox();
    const client = makeHomeBoxQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <HouseholdMedia place={placeOf(two.app)} o={O} rooms={ROOMS} />
      </QueryClientProvider>,
    );
    await screen.findByRole('button', { name: /Lounge speaker/ });
    rerender(
      <QueryClientProvider client={client}>
        <HouseholdMedia place={placeOf(two.app, { connected: false })} o={O} rooms={ROOMS} />
      </QueryClientProvider>,
    );
    await screen.findByText(W.offline);
    const sheet = await openPlayer('Lounge speaker');
    within(sheet).getByText(W.control.away);
    expect(within(sheet).getByRole('button', { name: /Mute/ })).toHaveProperty('disabled', true);
    expect(acts(two.sent)).toEqual([]);
  });

  it('speaks Dutch', async () => {
    const { app } = homeBox();
    show(<HouseholdMedia place={placeOf(app)} o={{ locale: 'nl' }} rooms={ROOMS} />);
    await screen.findByText(NL.title);
    const dialog = await openPlayer('Porch speaker');
    within(dialog).getByText(NL.control.offlineOne);
  });
});

const BODY = {
  kind: 'steps' as const,
  start: [{ on: 'time' as const, at: '20:00' }],
  do: [
    { do: 'scene' as const, scene: 'evening' },
    { do: 'media' as const, player: 'lounge-speaker', act: { kind: 'set_volume' as const, percent: 30 } },
  ],
};

const REVIEW: MediaReviewOutput = {
  status: 'review',
  subject: { rule: 'r_evening' },
  review: 'a'.repeat(64),
  family: 1,
  fanOut: 1,
  steps: [
    {
      index: 0,
      path: 'do.1',
      player: 'lounge-speaker',
      room: null,
      act: { kind: 'set_volume', percent: 30 },
      crossRoom: false,
      reaches: ['lounge-speaker'],
      problem: null,
    },
  ],
  blocks: false,
  grant: null,
} as MediaReviewOutput;

describe('an automation’s players and screens on the web', () => {
  const names = homeMediaNames([SPEAKER], [], (id) => ROOMS.get(id) ?? null);

  function card(app: HomeAppApi, { role = 'owner', route = 'home_network' } = {}) {
    const access = homeMediaAccess({ major: 2, minor: 35 }, { role, route, connected: true } as never);
    return show(
      <HomeMediaReviewCard
        app={app}
        box="hb_larkspur"
        subject={{ rule: 'r_evening' }}
        access={access}
        body={BODY as never}
        names={names}
        o={O}
      />,
    );
  }

  it('shows each step at its place, chooses no length, and grants the review read', async () => {
    let digest = 'a'.repeat(64);
    const { app, sent } = homeBox({ review: () => ({ ...REVIEW, review: digest }) as MediaReviewOutput });
    card(app);
    await screen.findByText(fillWords(W.review.place, { n: '2' }));
    screen.getByText('Set Lounge speaker to 30%');
    const grant = screen.getByRole('button', { name: W.review.grant });
    expect(grant).toHaveProperty('disabled', true);
    for (const r of screen.getAllByRole('radio')) expect(r).toHaveProperty('checked', false);
    fireEvent.click(screen.getByRole('radio', { name: W.review.d30 }));
    digest = 'b'.repeat(64);
    fireEvent.click(grant);
    // Home says the steps changed: said, and the review is read again, never granted in its place.
    await screen.findByText(W.review.grantRefused.stale);
    const grants = sent.filter((s) => s.call === 'media.grant');
    expect(grants.map((s) => s.input)).toEqual([
      { subject: { rule: 'r_evening' }, reviewed: 'a'.repeat(64), days: 30 },
    ]);
    await waitFor(() => expect(sent.filter((s) => s.call === 'media.review').length).toBeGreaterThan(1));
    // The new review needs a new choice.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: W.review.grant })).toHaveProperty('disabled', true),
    );
    expect(sent.filter((s) => s.call === 'media.grant')).toHaveLength(1);
  });

  it('says a grant that ended, revokes only after asking, and leaves granting to the home network', async () => {
    const until = new Date(Date.now() - 86_400_000).toISOString();
    const ended = {
      ...REVIEW,
      grant: {
        state: 'active',
        by: 'owner',
        from: '2027-01-01T10:00:00Z',
        until,
        covers: true,
        players: [{ player: 'lounge-speaker', room: 'lounge', maxVolume: 60 }],
        operations: ['set_volume'],
      },
    } as unknown as MediaReviewOutput;
    const { app, sent } = homeBox({ review: () => ended });
    card(app, { route: 'whombat' });
    await screen.findByText(/The grant ended on/);
    screen.getByText(W.review.route);
    expect(screen.queryByRole('button', { name: W.review.grant })).toBeNull();
    expect(sent.filter((s) => s.call === 'media.grant')).toEqual([]);
    cleanup();
    const active = {
      ...ended,
      grant: { ...(ended as { grant: object }).grant, until: null },
    } as MediaReviewOutput;
    const two = homeBox({ review: () => active });
    card(two.app);
    fireEvent.click(await screen.findByRole('button', { name: W.review.revoke }));
    expect(two.sent.filter((s) => s.call === 'media.revoke')).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: W.review.revokeYes }));
    await screen.findByText(W.review.revokedNow);
    expect(two.sent.filter((s) => s.call === 'media.revoke')).toHaveLength(1);
  });
});

describe('a player step in the web editor', () => {
  function editor(step: HomeMediaStepForm, rows: MediaPlayerRow[]) {
    const changes: HomeDoForm[] = [];
    const choices = {
      ...homeEditorChoices([], [{ id: 'lounge', name: 'Lounge' }], [], []),
      media: homeMediaChoices(rows, [], (id) => ROOMS.get(id) ?? null),
    };
    render(<MediaStepFields step={step} onChange={(s) => changes.push(s)} choices={choices} locale="en" />);
    return changes;
  }

  it('shows an existing step as it is and changes nothing by opening it', () => {
    const changes = editor(
      {
        do: 'media',
        player: 'lounge-speaker',
        act: { kind: 'tune_radio', preset: 'harbour-fm' },
        room: 'lounge',
      },
      [SPEAKER],
    );
    expect((screen.getByRole('combobox', { name: W.editor.player }) as HTMLSelectElement).value).toBe(
      'lounge-speaker',
    );
    expect((screen.getByRole('combobox', { name: W.editor.preset }) as HTMLSelectElement).value).toBe(
      'harbour-fm',
    );
    expect(
      screen.getByRole('checkbox', { name: fillWords(W.editor.pin, { room: 'Lounge' }) }),
    ).toHaveProperty('checked', true);
    expect(changes).toEqual([]);
  });

  it('keeps a player Home doesn’t list, and says so', () => {
    const changes = editor(
      { do: 'media', player: 'attic-radio', act: { kind: 'remote_action', key: 'play' }, room: null },
      [SPEAKER],
    );
    screen.getByText(W.editor.unknown);
    expect((screen.getByRole('combobox', { name: W.editor.player }) as HTMLSelectElement).value).toBe(
      'attic-radio',
    );
    expect((screen.getByRole('combobox', { name: W.editor.key }) as HTMLSelectElement).value).toBe('play');
    expect(changes).toEqual([]);
  });

  it('starts a new kind empty where the person must choose', () => {
    const changes = editor({ do: 'media', player: 'lounge-speaker', act: null, room: null }, [SPEAKER]);
    fireEvent.change(screen.getByRole('combobox', { name: W.editor.action }), {
      target: { value: 'tune_radio' },
    });
    expect(changes.at(-1)).toEqual({
      do: 'media',
      player: 'lounge-speaker',
      act: { kind: 'tune_radio', preset: null },
      room: null,
    });
  });
});
