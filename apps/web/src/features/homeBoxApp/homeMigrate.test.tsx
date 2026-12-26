/**
 * Migrate from Home Assistant on a shared Home box (Home API 2.23, `docs/design-handoff/home-migrate/`): Connect, Bring
 * in and Take over, Hand back, What still needs Home Assistant with Start over and its tabs (Home Assistant's
 * automations, entries and maintenance jobs), what Bring in counted of Home Assistant's calls, the card on Rooms and
 * the row in Settings, against the fixture world's made-up Home box and Whombat (`@whombat/client/home-box-app/fake`),
 * as its owner, an admin or a member. Words come from the shared tree.
 */
import { QueryClient } from '@tanstack/react-query';
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
  useRouterState,
} from '@tanstack/react-router';
import { act, render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useHomeOverview } from '@whombat/client/home-box/react';
import { HomeBoxV2Error } from '@whombat/client/home-box/v2';
import type { HomeConnection } from '@whombat/client/home-box-app';
import {
  askHomeMoveLook,
  forgetHomeMoveLook,
  homeEntitiesWords,
  homeLedgerWords,
  homeMaintenanceReviewWords,
  homeMoveFileWords,
  homeMoveFill,
  homeMoveWords,
} from '@whombat/client/home-box-app';
import type { FakeMigrationScenario } from '@whombat/client/home-box-app/fake';
import { useHomeBoxQueryClient, useHomeMigration } from '@whombat/client/home-box-app/react';
import { type ReactNode, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOME_MIGRATION_FIXTURE_KEY } from '../../app/homeBoxAppFixtures';
import { Providers } from '../../app/providers';
import { type AppServices, createAppServices } from '../../app/services';
import { HomeBoxProvider, useHomeBoxEntries, useHomeBoxHere, useHomeHub } from './context';
import { HomeBoxSettingsPage } from './HomeBoxSettingsPage';
import { HomeMigratePage } from './HomeMigratePage';
import { HomeMigrateCard } from './HomeMigrateParts';

const W = homeMoveWords('en');
const FW = homeMoveFileWords('en');

// The made-up Whombat can offer only the Home Assistants it can't use (`world.noneWorks`), or a second one that works
// (`world.twoWork`). `world.candidates` counts how often the move asked a Whombat for them.
const world = vi.hoisted(() => ({ noneWorks: false, twoWork: false, candidates: 0 }));
vi.mock('@whombat/client/home-box-app/fake', async (load) => {
  const fake = await load<typeof import('@whombat/client/home-box-app/fake')>();
  return {
    ...fake,
    fakeWhombatHomeCall: (...args: Parameters<typeof fake.fakeWhombatHomeCall>) => {
      const answer = fake.fakeWhombatHomeCall(...args);
      if (args[1] === 'ha.candidates') world.candidates++;
      if (!(world.noneWorks || world.twoWork) || args[1] !== 'ha.candidates' || !answer.ok) return answer;
      const { candidates } = answer.output as { candidates: { test: { state: string } }[] };
      if (world.noneWorks)
        return { ok: true, output: { candidates: candidates.filter((c) => c.test.state !== 'works') } };
      const works = candidates.find((c) => c.test.state === 'works');
      const second = {
        ...works,
        connection: 'con_cabin',
        ha: 'cab1cab1cab1cab1cab1cab1cab1cab1',
        name: 'Cabin',
        url: 'http://10.100.30.10:8123',
      };
      return { ok: true, output: { candidates: [...candidates, second] } };
    },
  };
});

function services(as: 'owner' | 'admin' | 'member', migration: FakeMigrationScenario): AppServices {
  localStorage.setItem(HOME_MIGRATION_FIXTURE_KEY, migration);
  return createAppServices({
    fixtures: { homeBoxes: as, homeJoinMs: 1 },
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } }),
  });
}

afterEach(() => {
  world.noneWorks = false;
  world.twoWork = false;
  world.candidates = 0;
  forgetHomeMoveLook();
  localStorage.removeItem(HOME_MIGRATION_FIXTURE_KEY);
  localStorage.removeItem('whombat:fixture-home-api');
});

function renderIn(app: AppServices, ui: ReactNode, at = '/') {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => ui }),
    history: createMemoryHistory({ initialEntries: [at] }),
    notFoundMode: 'root',
  });
  return render(
    <Providers services={app}>
      <RouterProvider router={router} />
    </Providers>,
  );
}

/**
 * The page in the made-up Home box. `opening`: its session is still opening as the page first draws, and opens when
 * the test calls what it is handed.
 */
function InHomeBox({
  children,
  opening,
  wrap,
}: {
  children: ReactNode;
  opening?: (open: () => void) => void;
  /** Changes how the session answers (`failingOnce`). */
  wrap?: (connection: HomeConnection) => HomeConnection;
}) {
  const hub = useHomeHub();
  const entry = useHomeBoxEntries(hub)[0];
  const open = hub && entry ? hub.connection(entry.box) : null;
  const [connection] = useState(() => {
    const made = open && opening ? stillOpening(open, opening) : open;
    return made && wrap ? wrap(made) : made;
  });
  const client = useHomeBoxQueryClient(entry?.box ?? '');
  if (!hub || !entry || !connection) return null;
  return (
    <HomeBoxProvider hub={hub} entry={entry} connection={connection} client={client}>
      {children}
    </HomeBoxProvider>
  );
}

/** A session that says it is still opening until `opening`'s function is called. */
function stillOpening(connection: HomeConnection, opening: (open: () => void) => void): HomeConnection {
  let open = false;
  // One answer while it opens, as a store's snapshot must be.
  const connecting = { phase: 'connecting' } as const;
  const heard = new Set<() => void>();
  opening(() => {
    open = true;
    for (const listener of heard) listener();
  });
  return new Proxy(connection, {
    get(target, key) {
      if (key === 'state') return () => (open ? target.state() : connecting);
      if (key === 'session') return () => (open ? target.session() : null);
      if (key === 'subscribe')
        return (listener: () => void) => {
          heard.add(listener);
          const off = target.subscribe(listener);
          return () => {
            heard.delete(listener);
            off();
          };
        };
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

type HomeAppSession = NonNullable<ReturnType<HomeConnection['session']>>;

/** The session with the first call that `fails` picks turned away as unreachable; the others go through. */
function failingOnce(
  connection: HomeConnection,
  fails: (call: string, input: unknown) => boolean,
): HomeConnection {
  let left = 1;
  const made = new WeakMap<HomeAppSession, HomeAppSession>();
  const failing = (session: HomeAppSession): HomeAppSession =>
    new Proxy(session, {
      get(target, key) {
        if (key === 'call')
          return (call: string, input: unknown) => {
            if (left > 0 && fails(call, input)) {
              left--;
              return Promise.reject(
                new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() }),
              );
            }
            return target.call(call as never, input as never);
          };
        const value = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  return new Proxy(connection, {
    get(target, key) {
      if (key === 'session')
        return () => {
          const session = target.session();
          if (!session) return null;
          // The same session each time, as the app compares them.
          const known = made.get(session) ?? failing(session);
          made.set(session, known);
          return known;
        };
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** The session with `change` applied to every answer, as a Home box that says more than the made-up one would. */
function answering(
  connection: HomeConnection,
  change: (call: string, output: unknown) => unknown,
): HomeConnection {
  const made = new WeakMap<HomeAppSession, HomeAppSession>();
  const changing = (session: HomeAppSession): HomeAppSession =>
    new Proxy(session, {
      get(target, key) {
        if (key === 'call')
          return async (call: string, input: unknown) =>
            change(call, await target.call(call as never, input as never));
        // The configuration folder goes with its bytes: its preview is changed the same way.
        if (key === 'callWithBytes' && target.callWithBytes) {
          const send = target.callWithBytes.bind(target) as (...args: unknown[]) => Promise<unknown>;
          return async (call: string, ...rest: unknown[]) => change(call, await send(call, ...rest));
        }
        const value = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  return new Proxy(connection, {
    get(target, key) {
      if (key === 'session')
        return () => {
          const session = target.session();
          if (!session) return null;
          const known = made.get(session) ?? changing(session);
          made.set(session, known);
          return known;
        };
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

const page = (as: 'owner' | 'admin' | 'member', migration: FakeMigrationScenario, at = '/') =>
  renderIn(
    services(as, migration),
    <InHomeBox>
      <HomeMigratePage />
    </InHomeBox>,
    at,
  );

/** The element once it is there. */
async function found(selector: string, timeout = 5_000): Promise<HTMLElement> {
  return waitFor(
    () => {
      const el = document.querySelector(selector);
      if (!el) throw new Error(`no ${selector} yet`);
      return el as HTMLElement;
    },
    { timeout },
  );
}

const enabled = async (selector: string) =>
  waitFor(
    () => {
      const el = document.querySelector(selector) as HTMLButtonElement | null;
      if (!el || el.disabled) throw new Error(`${selector} isn't ready`);
      return el;
    },
    { timeout: 5_000 },
  );

const shown = (text: string) => (document.body.textContent ?? '').includes(text);

const NO_WHOMBATS: readonly never[] = [];

/** The person picked their Home Assistant through one of their Whombats on this Home box, before the page drew. */
function Asked() {
  const here = useHomeBoxHere();
  useState(() => here && askHomeMoveLook(here.box));
  return null;
}

/**
 * The person's Whombats as a page opens before their sessions do: none answers and the app still looks, until the test
 * calls `connect`, or `none` (no Whombat of theirs answers after all). `Late` goes before the page, as it changes the
 * page's hub.
 */
function lateWhombats() {
  const heard = new Set<() => void>();
  let now: 'looking' | 'connected' | 'none' = 'looking';
  const patched = new WeakSet<object>();
  function Late() {
    const hub = useHomeHub();
    if (hub && !patched.has(hub)) {
      patched.add(hub);
      const whombats = hub.haWhombats.bind(hub);
      const subscribe = hub.subscribe.bind(hub);
      hub.haWhombats = () => (now === 'connected' ? whombats() : NO_WHOMBATS);
      hub.haLooking = () => now === 'looking';
      hub.subscribe = (listener) => {
        heard.add(listener);
        const off = subscribe(listener);
        return () => {
          heard.delete(listener);
          off();
        };
      };
    }
    return null;
  }
  const become = (next: typeof now) =>
    act(() => {
      now = next;
      for (const listener of [...heard]) listener();
    });
  return { Late, connect: () => become('connected'), none: () => become('none') };
}

describe('Connect and Bring in', () => {
  it('chooses the one Home Assistant that works, brings the home in on one page and says what Home guessed', async () => {
    const user = userEvent.setup();
    page('owner', 'not_started');
    await found('[data-home-migrate-step="connect"]');
    // It opens on the address and a token, and asks the person's Whombats nothing until they pick one of theirs.
    await found('[data-home-migrate-ha-url]');
    expect(world.candidates).toBe(0);
    await user.click(await found('[data-home-migrate-from-whombats]'));
    // The one that works is chosen by itself, with no radio; the one that can't be used says why.
    await found('[data-home-migrate-ha-state="works"]');
    const cant = await found('[data-home-migrate-ha-state="cant_use"]');
    expect(cant.textContent).toContain(W.connect.notAdmin.split('{')[0]);
    expect(document.querySelector('[role="radio"], [role="radiogroup"]')).toBeNull();
    expect(shown(W.connect.leadOne)).toBe(true);
    // The address and a token stay one press away, and the list one press back.
    await user.click(await found('[data-home-migrate-manual]'));
    await found('[data-home-migrate-ha-url]');
    await user.click(await found('[data-home-migrate-from-whombats]'));
    await found('[data-home-migrate-ha-state="works"]');
    await user.click(await enabled('[data-home-migrate-primary="connect"]'));

    // Bring in reads Home Assistant by itself and shows what comes in, with no rooms step after it, and what the read
    // counted of Home Assistant's calls.
    await found('[data-home-migrate-step="bring_in"]');
    await found('[data-home-migrate-card="devices"]');
    await found('[data-home-migrate-step="bring_in"] [data-home-import-operations]');
    await user.click(await enabled('[data-home-migrate-primary="bring-in"]'));

    // Brought in: the rooms by floor, each guess in place with Change; Home only reads until Take over.
    await found('[data-home-migrate-step="brought_in"]', 10_000);
    await found('[data-home-migrate-guess] [data-home-migrate-change]');
    expect(shown(W.broughtIn.quiet)).toBe(true);
    await user.click(await enabled('[data-home-migrate-primary="brought-in"]'));
    await found('[data-home-migrate-step="take_over"]');
  });

  it('gives each Home Assistant a radio when two work, the first chosen', async () => {
    const user = userEvent.setup();
    world.twoWork = true;
    page('owner', 'not_started');
    await found('[data-home-migrate-step="connect"]');
    await user.click(await found('[data-home-migrate-from-whombats]'));
    await waitFor(() =>
      expect(document.querySelectorAll('[role="radio"][data-home-migrate-ha-state="works"]')).toHaveLength(2),
    );
    expect(shown(W.connect.leadMany)).toBe(true);
    const [first, second] = [...document.querySelectorAll('[data-home-migrate-ha-state="works"]')];
    expect(first?.getAttribute('aria-checked')).toBe('true');
    expect(
      document.querySelector('[data-home-migrate-ha-state="cant_use"]')?.getAttribute('aria-disabled'),
    ).toBe('true');
    await user.click(second as HTMLElement);
    expect(second?.getAttribute('aria-checked')).toBe('true');
    expect(first?.getAttribute('aria-checked')).toBe('false');
  });

  it('lists the Home Assistants none of which can be used, with Test again, the address and no Continue', async () => {
    const user = userEvent.setup();
    world.noneWorks = true;
    page('owner', 'not_started');
    await found('[data-home-migrate-step="connect"]');
    await user.click(await found('[data-home-migrate-from-whombats]'));
    const cant = await found('[data-home-migrate-ha-state="cant_use"]');
    // Each says why; none can be chosen, and nothing goes on from here.
    expect(cant.textContent).toContain(W.connect.notAdmin.split('{')[0]);
    expect(document.querySelector('[data-home-migrate-ha-state="works"]')).toBeNull();
    expect(shown(W.connect.leadCant)).toBe(true);
    await found('[data-home-migrate-test-again]');
    await found('[data-home-migrate-manual]');
    expect(document.querySelector('[data-home-migrate-primary="connect"]')).toBeNull();
  });

  it('reads the folder through a Whombat that connects after Bring in opens', async () => {
    const late = lateWhombats();
    renderIn(
      services('owner', 'bring_in'),
      <>
        <late.Late />
        <InHomeBox>
          <Asked />
          <HomeMigratePage />
        </InHomeBox>
      </>,
    );
    await found('[data-home-migrate-step="bring_in"]');
    await found('[data-home-migrate-reading]');
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(document.querySelector('[data-home-migrate-card="devices"]')).toBeNull();
    await late.connect();
    await found('[data-home-migrate-card="devices"]');
    expect(shown(W.bringIn.read.split('{')[0] ?? '')).toBe(true);
  });

  it('reads Home’s own connection when no Whombat of the person’s answers', async () => {
    const late = lateWhombats();
    renderIn(
      services('owner', 'bring_in'),
      <>
        <late.Late />
        <InHomeBox>
          <HomeMigratePage />
        </InHomeBox>
      </>,
    );
    await found('[data-home-migrate-reading]');
    await late.none();
    await found('[data-home-migrate-card="devices"]');
    expect(shown(W.bringIn.readLive.split('{')[0] ?? '')).toBe(true);
    expect(shown(W.bringIn.read.split('{')[0] ?? '')).toBe(false);
  });

  /** The session with every zip it sends recorded: what the call said of it and how many bytes went. */
  function sendingZips(connection: HomeConnection, sent: { from: unknown; bytes: number }[]): HomeConnection {
    const made = new WeakMap<HomeAppSession, HomeAppSession>();
    const recording = (session: HomeAppSession): HomeAppSession =>
      new Proxy(session, {
        get(target, key) {
          if (key === 'callWithBytes' && target.callWithBytes) {
            const send = target.callWithBytes.bind(target) as (...args: unknown[]) => Promise<unknown>;
            return (call: string, input: { from: unknown }, bytes: Uint8Array, ...rest: unknown[]) => {
              sent.push({ from: input.from, bytes: bytes.byteLength });
              return send(call, input, bytes, ...rest);
            };
          }
          const value = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    return new Proxy(connection, {
      get(target, key) {
        if (key === 'session')
          return () => {
            const session = target.session();
            if (!session) return null;
            const known = made.get(session) ?? recording(session);
            made.set(session, known);
            return known;
          };
        const value = Reflect.get(target, key);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  }

  /** A made-up zip as a person makes one of the configuration folder (the made-up Home box reads any). */
  const ZIP = new Uint8Array([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]);

  it('adds Home Assistant’s folder as a zip from this computer, with no Whombat, and brings in nothing by it', async () => {
    const user = userEvent.setup();
    const sent: { from: unknown; bytes: number }[] = [];
    renderIn(
      services('admin', 'bring_in'),
      <InHomeBox wrap={(c) => sendingZips(c, sent)}>
        <HomeMigratePage />
      </InHomeBox>,
    );
    await found('[data-home-migrate-card="devices"]');
    const part = await found('[data-home-migrate-file]');
    expect(part.textContent).toContain(FW.line);
    expect(shown(W.bringIn.readLive.split('{')[0] ?? '')).toBe(true);
    const input = part.querySelector('[data-home-migrate-file-input]') as HTMLInputElement;
    expect(input.accept).toContain('.zip');
    await user.upload(input, new File([ZIP], 'config.zip', { type: 'application/zip' }));
    await waitFor(() => expect(shown(homeMoveFill(FW.read, { name: 'config.zip' }))).toBe(true), {
      timeout: 5_000,
    });
    // One read of both, the zip whole and only to this Home box; the page shows it and still waits for Bring in.
    expect(sent).toEqual([
      { from: expect.objectContaining({ kind: 'zip', combineLive: true }), bytes: ZIP.length },
    ]);
    expect(shown(W.bringIn.read.split('{')[0] ?? '')).toBe(true);
    expect(document.querySelector('[data-home-migrate-step="bring_in"]')).not.toBeNull();
    expect(document.querySelector('[data-home-migrate-primary="bring-in"]')).not.toBeNull();
    await user.click(await found('[data-home-migrate-file-leave-out]'));
    await waitFor(() => expect(shown(W.bringIn.read.split('{')[0] ?? '')).toBe(false), { timeout: 5_000 });
    expect((await found('[data-home-migrate-file]')).textContent).toContain(FW.line);
    expect(document.querySelector('[data-home-migrate-file-leave-out]')).toBeNull();
  });

  it('says why a file didn’t come in, sends nothing of it, and keeps what Home read', async () => {
    const user = userEvent.setup();
    const sent: { from: unknown; bytes: number }[] = [];
    renderIn(
      services('owner', 'bring_in'),
      <InHomeBox wrap={(c) => sendingZips(c, sent)}>
        <HomeMigratePage />
      </InHomeBox>,
    );
    const part = await found('[data-home-migrate-file]');
    const input = part.querySelector('[data-home-migrate-file-input]') as HTMLInputElement;
    // Named as a zip, but a tar inside: Home Assistant's own backups aren't what Bring in opens.
    const tar = new TextEncoder().encode('homeassistant.tar.gz'.padEnd(512, '\0'));
    await user.upload(input, new File([tar], 'backup.zip', { type: 'application/zip' }));
    await waitFor(() => expect(shown(FW.problems.not_zip)).toBe(true), { timeout: 5_000 });
    expect(part.querySelector('[role="alert"]')?.textContent).toBe(FW.problems.not_zip);
    expect(sent).toEqual([]);
    expect(document.querySelector('[data-home-migrate-card="devices"]')).not.toBeNull();
    expect(part.querySelector('[data-home-migrate-file-choose]')?.textContent).toBe(FW.another);
  });

  it('says nothing of Home Assistant’s calls the Home box doesn’t count, and each kind it counted', async () => {
    for (const operations of [undefined, { gaps: 2, skipped: 0, partialScenes: 1 }]) {
      const view = renderIn(
        services('owner', 'bring_in'),
        <InHomeBox
          wrap={(c) =>
            answering(c, (call, out) =>
              call === 'import.preview' ? { ...(out as object), operations } : out,
            )
          }
        >
          <HomeMigratePage />
        </InHomeBox>,
      );
      await found('[data-home-migrate-card="devices"]');
      const note = document.querySelector('[data-home-import-operations]');
      // A Home box before 2.28 says nothing; else the calls left with Home Assistant and the part scene, both warned.
      if (!operations) expect(note).toBeNull();
      else expect(note?.querySelectorAll('li')).toHaveLength(2);
      view.unmount();
    }
  });

  it('moves a guessed device to another room, and says who moved it', async () => {
    const user = userEvent.setup();
    page('owner', 'shadow', '/?step=brought_in');
    await found('[data-home-migrate-step="brought_in"]');
    const change = await found('[data-home-migrate-change="place"]');
    const guess = change.closest('[data-home-migrate-guess]') as HTMLElement;
    await user.click(change);
    const pick = guess.querySelector('[data-home-migrate-room-pick]') as HTMLSelectElement;
    const other = [...pick.options].find((x) => x.value !== pick.value);
    expect(other).toBeTruthy();
    await user.selectOptions(pick, other?.value ?? '');
    await user.click(guess.querySelector('[data-home-migrate-move]') as HTMLElement);
    await waitFor(() => expect(shown(W.guess.movedBy.split('{')[0] ?? '')).toBe(true), { timeout: 5_000 });
  });

  it('connects Home Assistant by its address and a token for someone with no Whombat of theirs', async () => {
    const user = userEvent.setup();
    page('admin', 'not_started');
    // With no Whombat of theirs the page is the form, with nothing to pick from.
    await user.type(await found('[data-home-migrate-ha-url]'), 'http://homeassistant.local:8123');
    expect(document.querySelector('[data-home-migrate-from-whombats]')).toBeNull();
    await user.type(await found('[data-home-migrate-ha-token]'), 'example-ha-admin-token-0000');
    await user.click(await enabled('[data-home-migrate-primary="connect"]'));
    await found('[data-home-migrate-step="bring_in"]');
  });

  it('says an address that isn’t one under the address', async () => {
    const user = userEvent.setup();
    page('admin', 'not_started', '/?manual=true');
    await user.type(await found('[data-home-migrate-ha-url]'), '10.100.20.10:8123');
    await user.type(await found('[data-home-migrate-ha-token]'), 'example-ha-admin-token-0000');
    await user.click(await enabled('[data-home-migrate-primary="connect"]'));
    await waitFor(() => expect(shown(W.manual.badUrl)).toBe(true));
    expect(document.querySelector('[data-home-migrate-ha-url]')?.getAttribute('aria-invalid')).toBe('true');
  });

  it('shows no member or old-box page while the session opens', async () => {
    // Every page the move draws until Take over shows, while its session opens a moment after the page.
    const pages = new Set<string>();
    const look = () => {
      for (const el of document.querySelectorAll('[data-home-migrate-page]'))
        pages.add(el.getAttribute('data-home-migrate-page') ?? '');
    };
    const watch = new MutationObserver(look);
    watch.observe(document.body, { childList: true, subtree: true, attributes: true });
    let opens: (() => void) | null = null;
    try {
      renderIn(
        services('owner', 'shadow'),
        <InHomeBox opening={(open) => (opens = open)}>
          <HomeMigratePage />
        </InHomeBox>,
      );
      await found('[data-home-migrate-page="reading"]');
      look();
      act(() => opens?.());
      await found('[data-home-migrate-step="take_over"]');
    } finally {
      watch.disconnect();
    }
    expect(pages.has('member')).toBe(false);
    expect(pages.has('old')).toBe(false);
  });

  it('tells a member the move is an owner’s or admin’s', async () => {
    page('member', 'shadow');
    await found('[data-home-migrate="member"]');
    expect(document.querySelector('[data-home-migrate-step]')).toBeNull();
  });

  it('says a Home box below Home API 2.23 updates itself first', async () => {
    localStorage.setItem('whombat:fixture-home-api', '2.22');
    page('owner', 'shadow');
    await found('[data-home-migrate="old"]');
    expect(document.querySelector('[data-home-migrate-step]')).toBeNull();
  });
});

describe('Take over', () => {
  it('takes over control, each room and the energy manager with one button, then Home runs it', async () => {
    const user = userEvent.setup();
    page('owner', 'shadow');
    await found('[data-home-migrate-step="take_over"]');
    expect(
      document
        .querySelector('[data-home-migrate-take="control"]')
        ?.getAttribute('data-home-migrate-take-show'),
    ).toBe('ready');
    await user.click(await enabled('[data-home-migrate-primary="take-over"]'));
    // Every row done, or one needing a look with Take over the rest: what went over stays Home's.
    await waitFor(
      () =>
        expect(
          document.querySelector('[data-home-migrate-step="runs"]') ??
            (shown(W.takeOver.rest) ? document.body : null),
        ).not.toBeNull(),
      { timeout: 15_000 },
    );
  });

  it('leaves control to the owner: an admin reads why instead of the button', async () => {
    page('admin', 'shadow');
    await found('[data-home-migrate-owner-only]');
    expect(document.querySelector('[data-home-migrate-primary="take-over"]')).toBeNull();
  });

  it('gives an admin the owner’s line instead of Try again on a room that needs a look', async () => {
    page('admin', 'taking_over');
    await found('[data-home-migrate-take-show="look"]');
    await found('[data-home-migrate-owner-only]');
    expect(document.querySelector('[data-home-migrate-retry]')).toBeNull();
    expect(document.querySelector('[data-home-migrate-primary="take-over"]')).toBeNull();
  });

  it('takes a room handed back over again with Take over the rest', async () => {
    const user = userEvent.setup();
    page('owner', 'done');
    await found('[data-home-migrate-step="runs"]');
    const back = await enabled('[data-home-migrate-hand-back]');
    const key = back.getAttribute('data-home-migrate-hand-back') as string;
    await user.click(back);
    const rest = await found('[data-home-migrate-card="rest"]');
    expect(rest.textContent).toContain(W.takeOver.notHomes(1));
    await user.click(await enabled('[data-home-migrate-take-rest]'));
    // It goes over again, and Home runs it all once more.
    await waitFor(
      () =>
        expect(
          document
            .querySelector(`[data-home-migrate-step="runs"] [data-home-migrate-take="${key}"]`)
            ?.getAttribute('data-home-migrate-take-show'),
        ).toBe('runs'),
      { timeout: 10_000 },
    );
    expect(document.querySelector('[data-home-migrate-card="rest"]')).toBeNull();
  });

  it('gives an admin who handed a room back the owner’s line, not Take over the rest', async () => {
    const user = userEvent.setup();
    page('admin', 'done');
    await found('[data-home-migrate-step="runs"]');
    await user.click(await enabled('[data-home-migrate-hand-back]'));
    const rest = await found('[data-home-migrate-card="rest"]');
    expect(rest.querySelector('[data-home-migrate-owner-only]')).not.toBeNull();
    expect(document.querySelector('[data-home-migrate-take-rest]')).toBeNull();
  });

  it('hands a room back, then hands everything back after asking once', async () => {
    const user = userEvent.setup();
    page('owner', 'done');
    await found('[data-home-migrate-step="runs"]');
    const back = await enabled('[data-home-migrate-hand-back]');
    const key = back.getAttribute('data-home-migrate-hand-back') as string;
    await user.click(back);
    await waitFor(
      () =>
        expect(
          document
            .querySelector(`[data-home-migrate-take="${key}"]`)
            ?.getAttribute('data-home-migrate-take-show'),
        ).toBe('handed'),
      { timeout: 5_000 },
    );
    await user.click(await enabled('[data-home-migrate-everything]'));
    await found('[data-home-migrate-dialog="hand-back"]');
    await user.click(await enabled('[data-home-migrate-everything-confirm]'));
    // Home only reads again: Take over, step 3, with its button.
    await found('[data-home-migrate-step="take_over"]', 10_000);
    await enabled('[data-home-migrate-primary="take-over"]');
  });
});

/** Where the move stands on the Home box, as its read says it: `state:step`. */
function MoveState() {
  const here = useHomeBoxHere();
  const m = useHomeMigration(here?.app ?? null).data;
  return <output data-move-state={m ? `${m.state}:${m.step ?? ''}` : ''} />;
}

/** The page's address now, after its path: what a tab keeps there. */
function Where() {
  const search = useRouterState({ select: (r) => r.location.searchStr });
  return <output data-where={search} />;
}

describe('What still needs Home Assistant', () => {
  it('opens the highest impact group from the device checks and narrows the list to its originals', async () => {
    const user = userEvent.setup();
    page('owner', 'done', '/?status=true');
    await found('[data-home-migrate-reach="devices"]');
    await user.click(await found('[data-home-migrate-checks]'));
    const priority = await found('[data-home-ledger-priority]');
    expect(priority.textContent).toContain('Front door');
    expect(priority.textContent).toContain('2');
    expect((await found('[data-home-ledger-reliance]')).textContent).toContain('4');
    await user.click(priority);
    const rows = document.querySelectorAll('[data-home-ledger-row]');
    expect(rows).toHaveLength(2);
    expect([...rows].map((r) => r.textContent).join(' ')).toContain('Porch light');
    await user.click(await found('[data-home-ledger-clear]'));
    await user.click(await found('[data-home-ledger-check-tasks]'));
    await found('[data-home-ledger-task-result="stale"]');
  });

  it('lists what Home Assistant still runs and what only it reaches; Start over asks once, then Connect', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner', 'done'),
      <InHomeBox>
        <HomeMigratePage />
        <MoveState />
      </InHomeBox>,
      '/?status=true',
    );
    await found('[data-home-migrate-step="status"]');
    await found('[data-home-migrate-card="still-runs"]');
    await found('[data-home-migrate-card="reach"]');
    await user.click(await enabled('[data-home-migrate-start-over]'));
    await found('[data-home-migrate-dialog="start-over"]');
    // Home runs the home: it hands everything back first, and the check unlocks Start over.
    const confirm = await found('[data-home-migrate-start-over-confirm]');
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    await user.click(await found('[data-home-migrate-start-over-sure]'));
    await user.click(await enabled('[data-home-migrate-start-over-confirm]'));
    await found('[data-home-migrate-step="connect"]', 10_000);
    // Start over keeps the Home Assistant: going on with it takes the move to Bring in on the Home box too.
    await found('[data-move-state="not_started:"]');
    await user.click(await enabled('[data-home-migrate-primary="connect"]'));
    await found('[data-home-migrate-step="bring_in"]');
    await found('[data-move-state="setting_up:bring_in"]');
  });

  it('says when it couldn’t read what only Home Assistant reaches, with Try again', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner', 'done'),
      // The count reads every page from the first; when it was brought in reads one row.
      <InHomeBox
        wrap={(c) =>
          failingOnce(c, (call, input) => call === 'migration.status' && !(input as { limit?: number }).limit)
        }
      >
        <HomeMigratePage />
      </InHomeBox>,
      '/?status=true',
    );
    const card = await found('[data-home-migrate-card="reach"]');
    await found('[data-home-migrate-reach="unread"]');
    expect(card.textContent).toContain(W.still.reachUnread);
    expect(card.querySelector('[role="status"]')).toBeNull();
    await user.click(await enabled('[data-home-migrate-reach-again]'));
    await found('[data-home-migrate-reach="devices"]');
    expect(card.querySelector('[data-home-migrate-reach="unread"]')).toBeNull();
  });

  it('offers Home’s AI where it is set up, and shows what it suggests once it is done', async () => {
    const user = userEvent.setup();
    page('owner', 'done', '/?status=true');
    const offer = await found('[data-home-migrate-ai="offer"]');
    expect(offer.textContent).toContain(W.still.ai);
    await user.click(offer.querySelector('button') as HTMLElement);
    await found('[data-home-migrate-ai="working"]');
    const head = await found('[data-home-migrate-ai="head"]', 12_000);
    // Only the answer to Home's guess shows: the made-up run's rules for automations not listed aren't counted or
    // accepted, and the note on what stays isn't a suggestion.
    expect(head.textContent).toContain('1 suggestion ·');
    const all = await enabled('[data-home-migrate-accept-all]');
    expect(all.textContent).toBe('Accept all safe ones (1)');
    await user.click(all);
    await waitFor(() => expect(document.querySelector('[data-home-migrate-accept-all]')).toBeNull());
    expect(document.querySelector('[data-home-migrate-guessed]')?.textContent).toContain(W.ai.accepted);
  }, 20_000);

  it('gives Home Assistant’s automations, entries and maintenance jobs tabs, kept in the address', async () => {
    const user = userEvent.setup();
    const LW = homeLedgerWords('en');
    renderIn(
      services('owner', 'done'),
      <InHomeBox>
        <HomeMigratePage />
        <Where />
      </InHomeBox>,
      '/?status=true&ledger=true',
    );
    await found('[data-home-ledger="ledger"]', 10_000);
    const list = await found(`[role="tablist"][aria-label="${LW.views.label}"]`);
    const tabs = [...list.querySelectorAll('[role="tab"]')].map((t) => t.textContent);
    expect(tabs).toEqual([
      LW.views.things,
      LW.views.automations,
      homeEntitiesWords('en').view,
      homeMaintenanceReviewWords('en').view,
    ]);
    expect(list.querySelector('[aria-selected="true"]')?.textContent).toBe(LW.views.automations);
    await user.click(list.querySelector(`[role="tab"]:nth-child(3)`) as HTMLElement);
    await found('[data-home-entities]', 10_000);
    await found('[data-where="?status=true&entities=true"]');
    expect(document.querySelector('[data-home-ledger]')).toBeNull();
    await user.click(list.querySelector('[role="tab"]') as HTMLElement);
    await found('[data-home-migrate-card="still-runs"]');
    await found('[data-where="?status=true"]');
    expect(document.querySelector('[data-home-migrate-start-over]')).toBeTruthy();
  }, 20_000);

  it('opens where the move stands, without tabs, while nothing is brought in yet', async () => {
    page('owner', 'bring_in', '/?status=true&ledger=true');
    await found('[data-home-migrate-step="bring_in"]');
    expect(document.querySelector('[role="tablist"]')).toBeNull();
    expect(document.querySelector('[data-home-ledger]')).toBeNull();
  });

  it('gives an admin no Start over', async () => {
    page('admin', 'done', '/?status=true');
    await found('[data-home-migrate-step="status"]');
    await found('[data-home-migrate-again]');
    expect(document.querySelector('[data-home-migrate-start-over]')).toBeNull();
  });
});

describe('Rooms and Settings', () => {
  function Card() {
    const here = useHomeBoxHere();
    const overview = useHomeOverview(here?.state.phase === 'open' ? here.api : null);
    // The mark says Rooms has what the card decides from.
    return here && overview.data ? (
      <>
        <span data-test-rooms-read="" />
        <HomeMigrateCard here={here} overview={overview.data} />
      </>
    ) : null;
  }

  it('says on Rooms that Home only reads, with Go on for an owner', async () => {
    renderIn(
      services('owner', 'shadow'),
      <InHomeBox>
        <Card />
      </InHomeBox>,
    );
    const card = await found('[data-home-migrate-card="reads"]');
    expect(card.textContent).toContain(W.card.reads);
    expect(card.querySelector('[data-home-migrate-card-open]')?.textContent).toBe(W.goOn);
  });

  it('asks the person’s Whombats nothing before the move starts until they asked, then keeps them open', async () => {
    let held = 0;
    const counted = new WeakSet<object>();
    function Count() {
      const hub = useHomeHub();
      if (hub && !counted.has(hub)) {
        counted.add(hub);
        const hold = hub.holdWhombats.bind(hub);
        hub.holdWhombats = () => {
          held++;
          hold();
        };
      }
      return null;
    }
    const view = renderIn(
      services('owner', 'not_started'),
      <>
        <Count />
        <InHomeBox>
          <Card />
        </InHomeBox>
      </>,
    );
    await found('[data-test-rooms-read]');
    expect(document.querySelector('[data-home-migrate-card]')).toBeNull();
    expect(held).toBe(0);
    expect(world.candidates).toBe(0);
    view.unmount();

    // Once the person asked to look through their Whombats here, the card asks them and keeps them open meanwhile.
    renderIn(
      services('owner', 'not_started'),
      <>
        <Count />
        <InHomeBox>
          <Asked />
          <Card />
        </InHomeBox>
      </>,
    );
    await found('[data-home-migrate-card="start"]');
    expect(held).toBeGreaterThan(0);
  });

  it('gives a member the card without its button', async () => {
    renderIn(
      services('member', 'shadow'),
      <InHomeBox>
        <Card />
      </InHomeBox>,
    );
    const card = await found('[data-home-migrate-card="reads"]');
    expect(card.querySelector('[data-home-migrate-card-open]')).toBeNull();
  });

  it('closes the card after Take over on this device', async () => {
    const user = userEvent.setup();
    renderIn(
      services('owner', 'done'),
      <InHomeBox>
        <Card />
      </InHomeBox>,
    );
    await found('[data-home-migrate-card="done"]');
    await user.click(await found('[data-home-migrate-card-close]'));
    await waitFor(() => expect(document.querySelector('[data-home-migrate-card="done"]')).toBeNull());
  });

  it('shows where the move stands in Settings, one row', async () => {
    renderIn(
      services('owner', 'shadow'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    await userEvent.setup().click(await found('[data-setting="connections"]'));
    const row = await found('[data-home-box-row="migrate"]');
    expect(row.textContent).toContain(homeMoveFill(W.settings.brought, {}));
    expect(row.querySelector('[data-home-migrate-row="shadow"]')?.textContent).toBe(W.open);
    expect(document.querySelector('[data-home-box-row="home-assistant"]')).toBeNull();
  });

  it('gives a member no row', async () => {
    renderIn(
      services('member', 'shadow'),
      <InHomeBox>
        <HomeBoxSettingsPage />
      </InHomeBox>,
    );
    await found('[data-setting="web"]');
    expect(document.querySelector('[data-setting="connections"]')).toBeNull();
    await userEvent.setup().click(await found('[data-setting="details"]'));
    await found('[data-home-box-row="you"]');
    expect(document.querySelector('[data-home-box-row="migrate"]')).toBeNull();
  });
});
