// @vitest-environment jsdom
/**
 * Migrate from Home Assistant in React against the made-up home (Home API 2.23): Bring in reads by itself, reads again
 * when the read got too old, and pauses control once the home is in; Take over runs control, the rooms and the energy
 * manager in order, stops when control won't move or Home Assistant is still switching, and takes a handed-back room
 * over again; Start over hands everything back first where Home runs the home.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { HomeCallName, ImportPreview, Migration, TakeOverGroup } from '@whombat/home-api/v2';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { FAKE_HOME_ASSISTANT } from '../homeBox/fakeMigration';
import { HomeBoxV2Error, type WhombatHomeApi } from '../homeBox/v2/whombat';
import { type HomeAppApi, homeAppApi } from './api';
import { createFakeHomeApp, fakeHaFolderZip, fakeWhombatHomeCall } from './fake';
import { HOME_MOVE_FILE_MAX_BYTES, type HomeMoveFileSource } from './homeMoveFile';
import {
  type HomeMigrateWhombat,
  useHomeMigration,
  useHomeMoveBringIn,
  useHomeMoveFavourites,
  useHomeMoveLooking,
  useHomeMoveReach,
  useHomeMoveStartOver,
  useHomeMoveTakeOver,
} from './homeMoveReact';
import { homeMoveRunsHome, homeMoveShowsRuns, homeMoveTakePlan, homeMoveTakeRows } from './homeMoveTakeOver';
import { makeHomeBoxQueryClient } from './react';

function wrapperOf() {
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return { qc, wrapper };
}

function made(
  migration: NonNullable<Parameters<typeof createFakeHomeApp>[0]>['migration'],
  as: 'owner' | 'admin' = 'owner',
) {
  const fake = createFakeHomeApp({ as, migration });
  const api = homeAppApi(() => fake.connection.session());
  const sent: { call: string; input: unknown }[] = [];
  const app: HomeAppApi = {
    call: ((call: HomeCallName, input: unknown) => {
      sent.push({ call, input });
      return api.call(call, input as never);
    }) as HomeAppApi['call'],
  };
  return { app, sent };
}

/** The app with what the Home box answers changed on the way: `answer` sees each call and its answer (or throws). */
function changed(
  app: HomeAppApi,
  answer: (call: string, input: unknown, out: () => Promise<unknown>) => unknown,
) {
  return {
    call: ((call: HomeCallName, input: unknown) =>
      Promise.resolve(answer(call, input, () => app.call(call, input as never)))) as HomeAppApi['call'],
  } satisfies HomeAppApi;
}

/** The app with one group of rooms always in this state, as `migration` and `migration.set` say it. */
function groupHeld(app: HomeAppApi, state: TakeOverGroup['state'], pick = 0, control?: 'taken') {
  let group: string | null = null;
  const patch = (m: Migration): Migration => {
    const t = m.takeOver;
    if (!t) return m;
    group ??= t.rooms.groups[pick]?.group ?? null;
    return {
      ...m,
      takeOver: {
        ...t,
        control: control ? { ...t.control, state: control } : t.control,
        rooms: {
          ...t.rooms,
          groups: t.rooms.groups.map((g) =>
            g.group === group
              ? { ...g, state }
              : control && g.state === 'waiting'
                ? { ...g, state: 'ready' }
                : g,
          ),
        },
      },
    };
  };
  return changed(app, async (call, _input, out) => {
    const answer = await out();
    return call === 'migration' || call === 'migration.set' ? patch(answer as Migration) : answer;
  });
}

const setsOf = (sent: { call: string; input: unknown }[]) =>
  sent
    .filter((s) => s.call === 'migration.set')
    .map((s) => s.input as { do: string; what?: { group?: string } });

describe('Bring in', () => {
  it('reads by itself, brings the home in, and pauses control until Take over', async () => {
    const { app, sent } = made('bring_in');
    const { wrapper } = wrapperOf();
    const hook = renderHook(
      () => {
        const migration = useHomeMigration(app);
        const bring = useHomeMoveBringIn(app, { whombats: [], migration: migration.data, locale: 'en' });
        return { migration, bring, favourites: useHomeMoveFavourites() };
      },
      { wrapper },
    );
    await waitFor(() => expect(hook.result.current.bring.preview).not.toBeNull());
    expect(sent.filter((s) => s.call === 'import.preview')).toHaveLength(1);
    await act(async () => {
      await hook.result.current.bring.commit.mutateAsync();
    });
    const calls = sent.map((s) => s.call);
    // Favourites are read on both sides of the commit, and control pauses right after it.
    expect(calls.slice(calls.indexOf('import.commit') - 1, calls.indexOf('import.commit') + 3)).toEqual([
      'favourites',
      'import.commit',
      'favourites',
      'migration.set',
    ]);
    expect(sent.find((s) => s.call === 'migration.set')?.input).toEqual({ do: 'shadow' });
    await waitFor(() => expect(hook.result.current.migration.data?.state).toBe('shadow'));
    hook.rerender();
    expect(hook.result.current.favourites).not.toBeNull();
  });

  function bringing(app: HomeAppApi) {
    const { wrapper } = wrapperOf();
    return renderHook(
      () => {
        const migration = useHomeMigration(app);
        return { migration, bring: useHomeMoveBringIn(app, { whombats: [], migration: migration.data }) };
      },
      { wrapper },
    );
  }

  it('reads again and shows it when the read got too old, bringing in nothing unseen', async () => {
    const { app, sent } = made('bring_in');
    let reads = 0;
    const old = changed(app, async (call, _input, out) => {
      const answer = await out();
      if (call !== 'import.preview' || reads++ > 0) return answer;
      return { ...(answer as ImportPreview), until: new Date(Date.now() - 60_000).toISOString() };
    });
    const hook = bringing(old);
    await waitFor(() => expect(hook.result.current.bring.preview).not.toBeNull());
    let out: { brought: boolean } | undefined;
    await act(async () => {
      out = await hook.result.current.bring.commit.mutateAsync();
    });
    expect(out).toEqual({ brought: false });
    expect(hook.result.current.bring.fresh).toBe(true);
    expect(sent.filter((s) => s.call === 'import.preview')).toHaveLength(2);
    expect(sent.some((s) => s.call === 'import.commit')).toBe(false);
    await act(async () => {
      out = await hook.result.current.bring.commit.mutateAsync();
    });
    expect(out).toEqual({ brought: true });
  });

  it('reads again when the Home box turns the read away as too old or gone', async () => {
    for (const refusal of [{ code: 'expired' }, { code: 'not_found', what: 'preview' }] as const) {
      const { app, sent } = made('bring_in');
      let commits = 0;
      const turned = changed(app, (call, _input, out) => {
        if (call === 'import.commit' && commits++ === 0) throw new HomeBoxV2Error(refusal);
        return out();
      });
      const hook = bringing(turned);
      await waitFor(() => expect(hook.result.current.bring.preview).not.toBeNull());
      let out: { brought: boolean } | undefined;
      await act(async () => {
        out = await hook.result.current.bring.commit.mutateAsync();
      });
      expect(out).toEqual({ brought: false });
      expect(hook.result.current.bring.fresh).toBe(true);
      expect(sent.filter((s) => s.call === 'import.preview')).toHaveLength(2);
      hook.unmount();
    }
  });

  it('goes on to Brought in when the pause after Bring in fails', async () => {
    const { app } = made('bring_in');
    const unpaused = changed(app, (call, input, out) => {
      if (call === 'migration.set' && (input as { do: string }).do === 'shadow')
        throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      return out();
    });
    const hook = bringing(unpaused);
    await waitFor(() => expect(hook.result.current.bring.preview).not.toBeNull());
    let out: { brought: boolean } | undefined;
    await act(async () => {
      out = await hook.result.current.bring.commit.mutateAsync();
    });
    expect(out).toEqual({ brought: true });
    // Still setting up: Brought in's Continue pauses control first.
    await waitFor(() => expect(hook.result.current.migration.data?.takeOver).not.toBeNull());
    expect(hook.result.current.migration.data?.state).toBe('setting_up');
  });
});

describe('Bring in waits for the person’s Whombats', () => {
  /** The made-up Home box with its byte calls too, and the made-up Whombat that reads Home Assistant's folder. */
  function withFolder() {
    const fake = createFakeHomeApp({ as: 'owner', migration: 'bring_in' });
    const api = homeAppApi(() => fake.connection.session());
    const sent: { call: string; input: unknown }[] = [];
    const app: HomeAppApi = {
      call: ((call: HomeCallName, input: unknown) => {
        sent.push({ call, input });
        return api.call(call, input as never);
      }) as HomeAppApi['call'],
      callWithBytes: ((call: HomeCallName, input: unknown, ...rest: unknown[]) => {
        sent.push({ call, input });
        return (api.callWithBytes as (...a: unknown[]) => Promise<unknown>)(call, input, ...rest);
      }) as HomeAppApi['callWithBytes'],
    };
    const whombat: HomeMigrateWhombat = {
      device: 'wb-burrow-hq',
      name: 'Burrow HQ',
      api: {
        async call(call: string, input: unknown) {
          const answer = fakeWhombatHomeCall(fake, call, input as Record<string, unknown>);
          if (!answer.ok) throw new HomeBoxV2Error(answer.error);
          return answer.output;
        },
      } as WhombatHomeApi,
      folder: fakeHaFolderZip,
    };
    return { app, sent, whombat };
  }

  function bringing(app: HomeAppApi, initial: { whombats: HomeMigrateWhombat[]; looking: boolean }) {
    const { wrapper } = wrapperOf();
    return renderHook(
      (props: { whombats: HomeMigrateWhombat[]; looking: boolean }) => {
        const migration = useHomeMigration(app);
        return { bring: useHomeMoveBringIn(app, { ...props, migration: migration.data }) };
      },
      { wrapper, initialProps: initial },
    );
  }

  const previews = (sent: { call: string; input: unknown }[]) =>
    sent.filter((s) => s.call === 'import.preview').map((s) => (s.input as { from: unknown }).from);

  it('reads the folder of a Whombat that connects after the page opens', async () => {
    const { app, sent, whombat } = withFolder();
    const hook = bringing(app, { whombats: [], looking: true });
    // While the Whombats are looked for, nothing is read, and the page says it reads.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(previews(sent)).toEqual([]);
    expect(hook.result.current.bring.reading).toBe(true);
    hook.rerender({ whombats: [whombat], looking: false });
    await waitFor(() => expect(hook.result.current.bring.preview).not.toBeNull());
    // One read, of both sources: the folder through the Whombat, with the Home box's own connection.
    expect(previews(sent)).toEqual([expect.objectContaining({ kind: 'zip', combineLive: true })]);
    expect(hook.result.current.bring.preview?.sources).toMatchObject({ live: true, files: true });
  });

  it('reads Home’s own connection once it is known that no Whombat of the person’s answers', async () => {
    const { app, sent } = withFolder();
    const hook = bringing(app, { whombats: [], looking: true });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(previews(sent)).toEqual([]);
    hook.rerender({ whombats: [], looking: false });
    await waitFor(() => expect(hook.result.current.bring.preview).not.toBeNull());
    expect(previews(sent)).toEqual([{ kind: 'home_assistant' }]);
  });

  it('waits for the Whombats only a while after the page opens', async () => {
    const hook = renderHook((props: { looking: boolean }) => useHomeMoveLooking(props.looking, 80), {
      initialProps: { looking: true },
    });
    expect(hook.result.current).toBe(true);
    await waitFor(() => expect(hook.result.current).toBe(false));
    // Over is over: a Whombat that starts opening later doesn't hold the page again.
    hook.rerender({ looking: false });
    hook.rerender({ looking: true });
    expect(hook.result.current).toBe(false);
    expect(renderHook(() => useHomeMoveLooking(false, 80)).result.current).toBe(false);
  });
});

describe('Bring in with a zip from this device', () => {
  /** The made-up Home box with its byte calls, and every call recorded with the bytes that went with it. */
  function withBytes(answer?: (call: string, input: unknown, out: () => Promise<unknown>) => unknown) {
    const fake = createFakeHomeApp({ as: 'owner', migration: 'bring_in' });
    const api = homeAppApi(() => fake.connection.session());
    const sent: { call: string; input: unknown; bytes?: number }[] = [];
    const app: HomeAppApi = {
      call: ((call: HomeCallName, input: unknown) => {
        sent.push({ call, input });
        const out = () => api.call(call, input as never);
        return Promise.resolve(answer ? answer(call, input, out) : out());
      }) as HomeAppApi['call'],
      callWithBytes: ((call: HomeCallName, input: unknown, bytes: Uint8Array, ...rest: unknown[]) => {
        sent.push({ call, input, bytes: bytes.byteLength });
        const out = () =>
          (api.callWithBytes as (...a: unknown[]) => Promise<unknown>)(call, input, bytes, ...rest);
        return Promise.resolve(answer ? answer(call, input, out) : out());
      }) as HomeAppApi['callWithBytes'],
    };
    return { app, sent };
  }

  function bringing(app: HomeAppApi) {
    const { wrapper } = wrapperOf();
    return renderHook(
      () => {
        const migration = useHomeMigration(app);
        return { bring: useHomeMoveBringIn(app, { whombats: [], migration: migration.data }) };
      },
      { wrapper },
    );
  }

  /** The zip as the device's file chooser gives it: a name, a size it may leave out, and a bounded read. */
  async function chosen(
    name = 'config.zip',
    size: number | null = null,
  ): Promise<HomeMoveFileSource & { read: ReturnType<typeof vi.fn> }> {
    const bytes = await fakeHaFolderZip(FAKE_HOME_ASSISTANT.connection);
    return { name, size, read: vi.fn(async (limit: number) => bytes.subarray(0, limit)) };
  }

  const previews = (sent: { call: string; input: unknown }[]) =>
    sent.filter((s) => s.call === 'import.preview').map((s) => (s.input as { from: unknown }).from);

  it('reads the zip beside Home’s own connection and shows it, bringing nothing in', async () => {
    const { app, sent } = withBytes();
    const hook = bringing(app);
    await waitFor(() => expect(hook.result.current.bring.preview).not.toBeNull());
    expect(hook.result.current.bring.preview?.sources?.files).toBe(false);
    expect(hook.result.current.bring.file.state).toEqual({ phase: 'idle' });
    const source = await chosen();
    await act(async () => {
      hook.result.current.bring.file.choose(source);
    });
    await waitFor(() =>
      expect(hook.result.current.bring.file.state).toEqual({ phase: 'read', name: 'config.zip' }),
    );
    expect(previews(sent)).toEqual([
      { kind: 'home_assistant' },
      expect.objectContaining({
        kind: 'zip',
        combineLive: true,
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      }),
    ]);
    const zip = sent.find((s) => s.bytes !== undefined);
    if (!zip) throw new Error('no zip sent');
    expect((zip.input as { from: { bytes: number } }).from.bytes).toBe(zip.bytes);
    expect(hook.result.current.bring.preview?.sources).toMatchObject({ live: true, files: true });
    expect(hook.result.current.bring.file.held).toBe(true);
    // Choosing a file only shows it: Bring in stays the person's own press.
    expect(sent.some((s) => s.call === 'import.commit')).toBe(false);
  });

  it('reads a read too old again with the same zip, then brings in what it shows', async () => {
    let zips = 0;
    const { app, sent } = withBytes(async (call, input, out) => {
      const answer = await out();
      const zip = (input as { from?: { kind?: string } }).from?.kind === 'zip';
      if (call !== 'import.preview' || !zip || zips++ > 0) return answer;
      return { ...(answer as ImportPreview), until: new Date(Date.now() - 60_000).toISOString() };
    });
    const hook = bringing(app);
    await waitFor(() => expect(hook.result.current.bring.preview).not.toBeNull());
    const source = await chosen();
    await act(async () => {
      hook.result.current.bring.file.choose(source);
    });
    await waitFor(() => expect(hook.result.current.bring.file.held).toBe(true));
    let out: { brought: boolean } | undefined;
    await act(async () => {
      out = await hook.result.current.bring.commit.mutateAsync();
    });
    expect(out).toEqual({ brought: false });
    expect(hook.result.current.bring.fresh).toBe(true);
    expect(previews(sent).slice(1)).toEqual([
      expect.objectContaining({ kind: 'zip', combineLive: true }),
      expect.objectContaining({ kind: 'zip', combineLive: true }),
    ]);
    // The device's file was read once; the second read sent what the page held.
    expect(source.read).toHaveBeenCalledTimes(1);
    expect(hook.result.current.bring.preview?.sources).toMatchObject({ live: true, files: true });
    await act(async () => {
      out = await hook.result.current.bring.commit.mutateAsync();
    });
    expect(out).toEqual({ brought: true });
  });

  it('leaves the zip out: reads Home’s own connection again and forgets the file', async () => {
    const { app, sent } = withBytes();
    const hook = bringing(app);
    await waitFor(() => expect(hook.result.current.bring.preview).not.toBeNull());
    const source = await chosen();
    await act(async () => {
      hook.result.current.bring.file.choose(source);
    });
    await waitFor(() => expect(hook.result.current.bring.file.held).toBe(true));
    await act(async () => {
      hook.result.current.bring.file.leaveOut();
    });
    await waitFor(() => expect(hook.result.current.bring.preview?.sources?.files).toBe(false));
    expect(hook.result.current.bring.file.state).toEqual({ phase: 'idle' });
    expect(previews(sent).at(-1)).toEqual({ kind: 'home_assistant' });
  });

  it('keeps the zip and what it showed when reading without it fails', async () => {
    let live = true;
    const { app, sent } = withBytes((call, input, out) => {
      const kind = (input as { from?: { kind?: string } }).from?.kind;
      if (call === 'import.preview' && kind === 'home_assistant' && !live)
        throw new HomeBoxV2Error({ code: 'home_assistant', problem: 'refused' });
      return out();
    });
    const hook = bringing(app);
    await waitFor(() => expect(hook.result.current.bring.preview).not.toBeNull());
    await act(async () => {
      hook.result.current.bring.file.choose(await chosen());
    });
    await waitFor(() => expect(hook.result.current.bring.file.held).toBe(true));
    const withZip = hook.result.current.bring.preview;
    live = false;
    await act(async () => {
      hook.result.current.bring.file.leaveOut();
    });
    await waitFor(() => expect(previews(sent).at(-1)).toEqual({ kind: 'home_assistant' }));
    await waitFor(() => expect(hook.result.current.bring.reading).toBe(false));
    expect(hook.result.current.bring.file.held).toBe(true);
    expect(hook.result.current.bring.file.state).toEqual({ phase: 'read', name: 'config.zip' });
    expect(hook.result.current.bring.preview).toBe(withZip);
    // The next read still sends the zip the page holds.
    live = true;
    await act(async () => {
      hook.result.current.bring.again();
    });
    await waitFor(() => expect(previews(sent).at(-1)).toMatchObject({ kind: 'zip', combineLive: true }));
  });

  it('keeps the preview it had when the Home box turns the zip away, and says why', async () => {
    const { app, sent } = withBytes((call, input, out) => {
      if (call === 'import.preview' && (input as { from: { kind: string } }).from.kind === 'zip')
        throw new HomeBoxV2Error({ code: 'import_source', source: 'zip', problem: 'not_found' });
      return out();
    });
    const hook = bringing(app);
    await waitFor(() => expect(hook.result.current.bring.preview).not.toBeNull());
    const before = hook.result.current.bring.preview;
    await act(async () => {
      hook.result.current.bring.file.choose(await chosen());
    });
    await waitFor(() =>
      expect(hook.result.current.bring.file.state).toEqual({
        phase: 'failed',
        problem: 'other_home',
        held: null,
      }),
    );
    expect(hook.result.current.bring.preview).toBe(before);
    expect(hook.result.current.bring.file.held).toBe(false);
    expect(sent.some((s) => s.call === 'import.commit')).toBe(false);
  });

  it('sends nothing for a file too big or not a zip', async () => {
    const { app, sent } = withBytes();
    const hook = bringing(app);
    await waitFor(() => expect(hook.result.current.bring.preview).not.toBeNull());
    const big = await chosen('everything.zip', HOME_MOVE_FILE_MAX_BYTES + 1);
    await act(async () => {
      hook.result.current.bring.file.choose(big);
    });
    await waitFor(() => expect(hook.result.current.bring.file.state).toMatchObject({ problem: 'too_big' }));
    expect(big.read).not.toHaveBeenCalled();
    const tar = { name: 'backup.tar', size: 512, read: vi.fn(async () => new Uint8Array(512)) };
    await act(async () => {
      hook.result.current.bring.file.choose(tar);
    });
    await waitFor(() => expect(hook.result.current.bring.file.state).toMatchObject({ problem: 'not_zip' }));
    expect(sent.some((s) => s.bytes !== undefined)).toBe(false);
  });

  it('never takes the zip alone for both: an answer without Home’s own connection is turned away', async () => {
    const { app } = withBytes(async (call, input, out) => {
      const answer = await out();
      if (call !== 'import.preview' || (input as { from: { kind: string } }).from.kind !== 'zip')
        return answer;
      return { ...(answer as ImportPreview), sources: { live: false, files: true, fromFiles: null } };
    });
    const hook = bringing(app);
    await waitFor(() => expect(hook.result.current.bring.preview).not.toBeNull());
    const before = hook.result.current.bring.preview;
    await act(async () => {
      hook.result.current.bring.file.choose(await chosen());
    });
    await waitFor(() => expect(hook.result.current.bring.file.state).toMatchObject({ problem: 'failed' }));
    expect(hook.result.current.bring.preview).toBe(before);
  });
});

describe('Take over', () => {
  it('takes over control, each group of rooms and the energy manager, in that order', async () => {
    const { app, sent } = made('shadow');
    const { wrapper } = wrapperOf();
    const hook = renderHook(() => ({ migration: useHomeMigration(app), take: useHomeMoveTakeOver(app) }), {
      wrapper,
    });
    await waitFor(() => expect(hook.result.current.migration.data).toBeDefined());
    await act(async () => {
      await hook.result.current.take.run();
    });
    const stages = sent
      .filter((s) => s.call === 'migration.set')
      .map((s) => (s.input as { what: { stage: string } }).what.stage);
    expect(stages[0]).toBe('control');
    expect(stages.slice(1, -1).every((s) => s === 'room')).toBe(true);
    const m = hook.result.current.migration.data as Migration;
    if (m.takeOver?.energy.rule) expect(stages.at(-1)).toBe('energy');
    await waitFor(() => expect(homeMoveRunsHome(hook.result.current.migration.data as Migration)).toBe(true));
    expect(hook.result.current.take.running).toBe(false);
  });
  it('stops when control won’t move, and nothing else moves', async () => {
    const { app, sent } = made('shadow', 'admin');
    const { wrapper } = wrapperOf();
    const hook = renderHook(() => ({ migration: useHomeMigration(app), take: useHomeMoveTakeOver(app) }), {
      wrapper,
    });
    await waitFor(() => expect(hook.result.current.migration.data).toBeDefined());
    await act(async () => {
      await hook.result.current.take.run();
    });
    expect(sent.filter((s) => s.call === 'migration.set')).toHaveLength(1);
    expect(hook.result.current.take.marks).toEqual({ control: 'failed' });
  });

  function taking(app: HomeAppApi, wait = { ms: 1, times: 2 }) {
    const { wrapper } = wrapperOf();
    return renderHook(() => ({ migration: useHomeMigration(app), take: useHomeMoveTakeOver(app, wait) }), {
      wrapper,
    });
  }

  it('stops when control isn’t Home’s after all, and nothing else moves', async () => {
    const { app, sent } = made('shadow');
    // This page thinks control is Home's; the Home box says it isn't.
    const hook = taking(groupHeld(app, 'ready', 0, 'taken'));
    await waitFor(() => expect(hook.result.current.migration.data).toBeDefined());
    await act(async () => {
      await hook.result.current.take.run();
    });
    expect(setsOf(sent)).toHaveLength(1);
    expect(hook.result.current.take.marks).toEqual({});
  });

  it('reads the move again after control went back elsewhere, so Take over the rest starts with control', async () => {
    const { app, sent } = made('shadow');
    // The page read the move while control was Home's; another session handed it back since.
    let before = true;
    const box = changed(app, async (call, _input, out) => {
      const answer = await out();
      if (call !== 'migration' || !before) return answer;
      before = false;
      const m = answer as Migration;
      const t = m.takeOver as NonNullable<Migration['takeOver']>;
      return {
        ...m,
        takeOver: {
          ...t,
          control: { ...t.control, state: 'taken' },
          rooms: {
            ...t.rooms,
            groups: t.rooms.groups.map((g) => (g.state === 'waiting' ? { ...g, state: 'ready' } : g)),
          },
        },
      } satisfies Migration;
    });
    const hook = taking(box);
    await waitFor(() => expect(hook.result.current.migration.data?.takeOver?.control.state).toBe('taken'));
    await act(async () => {
      await hook.result.current.take.run();
    });
    // The first room is refused: control first.
    expect(setsOf(sent)).toHaveLength(1);
    await waitFor(() =>
      expect(hook.result.current.migration.data?.takeOver?.control.state).not.toBe('taken'),
    );
    expect(homeMoveTakePlan(hook.result.current.migration.data as Migration)[0]?.key).toBe('control');
  });

  it('stops while Home Assistant still switches a room, which then needs a look with Try again', async () => {
    const { app, sent } = made('shadow');
    const hook = taking(groupHeld(app, 'switching'));
    await waitFor(() => expect(hook.result.current.migration.data).toBeDefined());
    await act(async () => {
      await hook.result.current.take.run();
    });
    const m = hook.result.current.migration.data as Migration;
    const key = `group:${m.takeOver?.rooms.groups[0]?.group}`;
    // Control, then that room: no other room starts while it switches.
    expect(setsOf(sent).map((s) => s.what?.group ?? s.do)).toEqual(['take_over', key.slice('group:'.length)]);
    expect(hook.result.current.take.marks).toEqual({ [key]: 'slow' });
    const row = homeMoveTakeRows(m, [], hook.result.current.take.marks, 'take', { locale: 'en' }).find(
      (r) => r.key === key,
    );
    expect(row).toMatchObject({ show: 'look', retry: true });
  });

  it('goes on past a room Home held back, which needs a look', async () => {
    const { app, sent } = made('shadow');
    const hook = taking(groupHeld(app, 'ready'));
    await waitFor(() => expect(hook.result.current.migration.data).toBeDefined());
    await act(async () => {
      await hook.result.current.take.run();
    });
    const m = hook.result.current.migration.data as Migration;
    const groups = m.takeOver?.rooms.groups ?? [];
    const key = `group:${groups[0]?.group}`;
    expect(setsOf(sent).filter((s) => s.what?.group).length).toBe(groups.length);
    expect(hook.result.current.take.marks[key]).toBe('failed');
    const row = homeMoveTakeRows(m, [], hook.result.current.take.marks, 'take', { locale: 'en' }).find(
      (r) => r.key === key,
    );
    expect(row).toMatchObject({ show: 'look', retry: true });
  });

  it('stops reading while Home Assistant switches once the page is gone', async () => {
    const { app, sent } = made('shadow');
    const hook = taking(groupHeld(app, 'switching'), { ms: 5, times: 200 });
    await waitFor(() => expect(hook.result.current.migration.data).toBeDefined());
    const reads = () => sent.filter((s) => s.call === 'migration').length;
    const before = reads();
    let ran: Promise<void> | undefined;
    act(() => {
      ran = hook.result.current.take.run();
    });
    await waitFor(() => expect(reads()).toBeGreaterThan(before + 1));
    hook.unmount();
    const left = reads();
    await new Promise((r) => setTimeout(r, 50));
    expect(reads()).toBe(left);
    await ran;
  });

  it('hands one group back, takes it over again, then hands everything back', async () => {
    const { app, sent } = made('done');
    const { wrapper } = wrapperOf();
    const hook = renderHook(() => ({ migration: useHomeMigration(app), take: useHomeMoveTakeOver(app) }), {
      wrapper,
    });
    await waitFor(() => expect(hook.result.current.migration.data).toBeDefined());
    const group = hook.result.current.migration.data?.takeOver?.rooms.groups[0]?.group ?? '';
    await act(async () => {
      await hook.result.current.take.handBack.mutateAsync(`group:${group}`);
    });
    // The Home box's word says it went back; Home still runs the rest.
    expect(hook.result.current.take.marks).toEqual({});
    let m = hook.result.current.migration.data as Migration;
    expect(homeMoveShowsRuns(m, hook.result.current.take.marks, false)).toBe(true);
    expect(
      homeMoveTakeRows(m, [], hook.result.current.take.marks, 'runs').find((r) => r.key === `group:${group}`)
        ?.show,
    ).toBe('handed');
    // Take over the rest: that group alone goes over again.
    const before = setsOf(sent).length;
    await act(async () => {
      await hook.result.current.take.run();
    });
    expect(setsOf(sent).slice(before)).toEqual([{ do: 'take_over', what: { stage: 'room', group } }]);
    await waitFor(() =>
      expect(
        hook.result.current.migration.data?.takeOver?.rooms.groups.find((g) => g.group === group)?.state,
      ).toBe('taken'),
    );
    m = hook.result.current.migration.data as Migration;
    expect(
      homeMoveTakeRows(m, [], hook.result.current.take.marks, 'runs').every((r) => r.show === 'runs'),
    ).toBe(true);
    await act(async () => {
      await hook.result.current.take.handBackAll.mutateAsync();
    });
    expect(setsOf(sent).at(-1)).toEqual({ do: 'hand_back', what: { stage: 'everything' } });
    await waitFor(() => expect(hook.result.current.migration.data?.state).toBe('shadow'));
  });

  it('stays on Home runs it when Home Assistant doesn’t take a room back, and says so on its row', async () => {
    const { app, sent } = made('done');
    // As the Home box does it: the hand back fails, and from then on the room needs a look while the box keeps trying.
    let refused: string | null = null;
    const box = changed(app, async (call, input, out) => {
      const what = (input as { do?: string; what?: { stage: string; group?: string } }).what;
      if (call === 'migration.set' && (input as { do?: string }).do === 'hand_back' && what?.group) {
        refused = what.group;
        throw new HomeBoxV2Error({ code: 'home_assistant', problem: 'refused' });
      }
      const res = await out();
      if (call !== 'migration' || !refused) return res;
      const m = res as Migration;
      const t = m.takeOver as NonNullable<Migration['takeOver']>;
      return {
        ...m,
        // Another room handed back before left the move taking over.
        state: 'taking_over',
        takeOver: {
          ...t,
          rooms: {
            ...t.rooms,
            groups: t.rooms.groups.map((g) =>
              g.group === refused
                ? {
                    ...g,
                    state: 'needs_look',
                    problem: { rule: g.rules[0] ?? '', entity: 'automation.hall', why: 'refused' },
                  }
                : g,
            ),
          },
        },
      } satisfies Migration;
    });
    const { wrapper } = wrapperOf();
    const hook = renderHook(() => ({ migration: useHomeMigration(box), take: useHomeMoveTakeOver(box) }), {
      wrapper,
    });
    await waitFor(() => expect(hook.result.current.migration.data).toBeDefined());
    const key = `group:${hook.result.current.migration.data?.takeOver?.rooms.groups[0]?.group}`;
    const reads = sent.filter((s) => s.call === 'migration').length;
    await act(async () => {
      await hook.result.current.take.handBack.mutateAsync(key).catch(() => {});
    });
    expect(hook.result.current.take.marks).toEqual({ [key]: 'not_back' });
    // Read again from the Home box, which now says the room needs a look.
    await waitFor(() =>
      expect(
        hook.result.current.migration.data?.takeOver?.rooms.groups.find((g) => `group:${g.group}` === key)
          ?.state,
      ).toBe('needs_look'),
    );
    expect(sent.filter((s) => s.call === 'migration').length).toBeGreaterThan(reads);
    const m = hook.result.current.migration.data as Migration;
    expect(homeMoveShowsRuns(m, hook.result.current.take.marks, false)).toBe(true);
    const row = homeMoveTakeRows(m, [], hook.result.current.take.marks, 'runs', { locale: 'en' }).find(
      (r) => r.key === key,
    );
    expect(row?.show).toBe('not_back');
  });

  it('reads the move again when Hand back everything fails partway', async () => {
    const { app, sent } = made('done');
    let group = '';
    // Home Assistant took one room back, then stopped answering.
    const box = changed(app, async (call, input, out) => {
      if (call === 'migration.set' && (input as { what?: { stage: string } }).what?.stage === 'everything') {
        await app.call('migration.set', { do: 'hand_back', what: { stage: 'room', group } });
        throw new HomeBoxV2Error({ code: 'home_assistant', problem: 'refused' });
      }
      return out();
    });
    const hook = taking(box);
    await waitFor(() => expect(hook.result.current.migration.data).toBeDefined());
    group = hook.result.current.migration.data?.takeOver?.rooms.groups[0]?.group ?? '';
    const reads = sent.filter((s) => s.call === 'migration').length;
    await act(async () => {
      await hook.result.current.take.handBackAll.mutateAsync().catch(() => {});
    });
    await waitFor(() => expect(sent.filter((s) => s.call === 'migration').length).toBeGreaterThan(reads));
    await waitFor(() =>
      expect(
        hook.result.current.migration.data?.takeOver?.rooms.groups.find((g) => g.group === group)?.state,
      ).not.toBe('taken'),
    );
  });

  it('stays on Home runs it with a room and the energy manager handed back', async () => {
    const { app } = made('done');
    const hook = taking(app);
    await waitFor(() => expect(hook.result.current.migration.data).toBeDefined());
    const m0 = hook.result.current.migration.data as Migration;
    if (!m0.takeOver?.energy.rule) throw new Error('the made-up home has an energy manager');
    const key = `group:${m0.takeOver.rooms.groups[0]?.group}`;
    await act(async () => {
      await hook.result.current.take.handBack.mutateAsync('energy');
    });
    await act(async () => {
      await hook.result.current.take.handBack.mutateAsync(key);
    });
    await waitFor(() => expect(hook.result.current.migration.data?.takeOver?.energy.state).toBe('waiting'));
    const m = hook.result.current.migration.data as Migration;
    expect(hook.result.current.take.marks).toEqual({});
    expect(homeMoveShowsRuns(m, hook.result.current.take.marks, false)).toBe(true);
    const rows = homeMoveTakeRows(m, [], {}, 'runs', { locale: 'en' });
    expect(rows.find((r) => r.key === 'energy')?.show).toBe('handed');
    expect(rows.find((r) => r.key === key)?.show).toBe('handed');
  });
});

describe('What still needs Home Assistant', () => {
  it('counts what only Home Assistant reaches', async () => {
    const { app } = made('done');
    const { wrapper } = wrapperOf();
    const hook = renderHook(() => useHomeMoveReach(app), { wrapper });
    await waitFor(() => expect(hook.result.current.data).toBeDefined());
    expect(hook.result.current.data?.devices).toBeGreaterThanOrEqual(0);
  });
});

describe('Start over', () => {
  it('hands everything back first, then clears what was brought in', async () => {
    const { app, sent } = made('done');
    const { wrapper } = wrapperOf();
    const done = vi.fn();
    const hook = renderHook(() => useHomeMoveStartOver(app, done), { wrapper });
    await waitFor(() => expect(hook.result.current.result).not.toBeNull());
    expect(hook.result.current.result?.state).toBe('hand_back');
    expect(hook.result.current.canClear).toBe(true);
    act(() => hook.result.current.clear());
    await waitFor(() => expect(done).toHaveBeenCalled());
    const calls = sent.map((s) => s.call);
    expect(calls.indexOf('migration.set')).toBeLessThan(calls.lastIndexOf('migration.clearImport'));
    expect(sent.at(-1)?.input).toMatchObject({ confirm: expect.any(String) });
  });

  it('reads the move again when Start over fails after handing everything back', async () => {
    const { app, sent } = made('done');
    let looks = 0;
    // The look after handing back fails.
    const box = changed(app, (call, _input, out) => {
      if (call === 'migration.clearImport' && looks++ === 1)
        throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      return out();
    });
    const { wrapper } = wrapperOf();
    const done = vi.fn();
    const hook = renderHook(
      () => ({ migration: useHomeMigration(box), start: useHomeMoveStartOver(box, done) }),
      { wrapper },
    );
    await waitFor(() => expect(hook.result.current.start.result?.state).toBe('hand_back'));
    await waitFor(() => expect(hook.result.current.migration.data?.state).toBe('done'));
    const reads = sent.filter((s) => s.call === 'migration').length;
    act(() => hook.result.current.start.clear());
    await waitFor(() => expect(hook.result.current.start.error).not.toBeNull());
    await waitFor(() => expect(sent.filter((s) => s.call === 'migration').length).toBeGreaterThan(reads));
    expect(hook.result.current.migration.data?.state).toBe('shadow');
    expect(done).not.toHaveBeenCalled();
  });

  it('offers Try again when the first look fails, and every new look asks for a new yes', async () => {
    const { app, sent } = made('shadow');
    let looks = 0;
    const once = changed(app, (call, _input, out) => {
      if (call === 'migration.clearImport' && looks++ === 0)
        throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      return out();
    });
    const { wrapper } = wrapperOf();
    const hook = renderHook(() => useHomeMoveStartOver(once, () => {}), { wrapper });
    await waitFor(() => expect(hook.result.current.error).not.toBeNull());
    expect(hook.result.current.result).toBeNull();
    expect(hook.result.current.canRetry).toBe(true);
    act(() => hook.result.current.again());
    await waitFor(() => expect(hook.result.current.result?.state).toBe('preview'));
    expect(hook.result.current.canRetry).toBe(false);
    act(() => hook.result.current.setSure(true));
    expect(hook.result.current.sure).toBe(true);
    const asked = sent.filter((s) => s.call === 'migration.clearImport').length;
    act(() => hook.result.current.again());
    await waitFor(() =>
      expect(sent.filter((s) => s.call === 'migration.clearImport').length).toBe(asked + 1),
    );
    await waitFor(() => expect(hook.result.current.sure).toBe(false));
  });
});
