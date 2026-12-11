/**
 * Manage your boxes' own sessions to the person's homes, on the web and the phone (docs/decisions/multi-box.md): while
 * the page shows, it holds the person's own sealed session to each home this device keeps, so a home's row says
 * “Online” only while that session answers, shows the devices that need a look, and lets its owners and admins rename
 * it there (`place.set`). Every session is let go when the page goes. Each app brings its own way to make (or share) a
 * session; nothing new crosses a process boundary.
 */
import type { HomeRole } from '@whombat/home-api/v2';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type HomeHealth, readHomeHealth } from '../boxHealth';
import type { OwnHomeBox } from '../homeBox/v2/boxes';
import { type HomeAppApi, homeAppApi } from '../homeBoxApp/api';
import type { HomeConnection, HomeConnectionState } from '../homeBoxApp/connection';
import type { HomeSeen } from './manageHomes';

/** What the page knows of one home through its own session. */
export interface HomeReach {
  seen: HomeSeen;
  /** The person's role there, once the session opened. */
  role: HomeRole | null;
  /** What it said of its devices; null until (or unless) it said. */
  health: HomeHealth | null;
}

/** Why a home's rename didn't happen: not reachable now, not an owner or admin there, or it refused. */
export type HomeRenameRefusal = 'away' | 'owners' | 'failed';

/** A session the page holds to one home; `release` lets it go (it closes unless something else holds it too). */
export interface HeldHomeSession {
  connection: HomeConnection;
  release(): void;
}

export interface ManageHomeReach {
  reach(box: string): HomeReach | undefined;
  /** Names the home over the page's session to it: its new name once it took it, else why not. */
  rename(box: string, name: string): Promise<{ name: string } | { refused: HomeRenameRefusal }>;
  /**
   * This device forgets a home: `remove` takes it off this device's list at once; `tidy` (its messages from the home
   * stop, say) runs while the session is still up, then the session is let go.
   */
  forget(
    box: string,
    steps: { remove: () => void; tidy?: (api: HomeAppApi | null) => Promise<unknown> },
  ): void;
}

/** The row's word for a session's state: open, still on its first try, refused, or tried and not reached. */
export function seenOf(state: HomeConnectionState, triedOnce: boolean): HomeSeen {
  if (state.phase === 'open') return 'open';
  if (state.phase === 'refused') return 'refused';
  if (state.phase === 'closed') return 'away';
  return triedOnce ? 'away' : 'trying';
}

/** What a home's rename error says, as the row tells it. */
export function homeRenameRefusalOf(error: unknown): HomeRenameRefusal {
  const code = (error as { error?: { code?: unknown } } | null)?.error?.code;
  return code === 'unreachable' ? 'away' : code === 'not_allowed' ? 'owners' : 'failed';
}

const NONE: Readonly<Record<string, HomeReach>> = {};
const HEALTH_DEADLINE_MS = 8_000;

/**
 * One session per home this device keeps, for as long as the page shows. `hold` makes (or shares) it; without it the
 * page holds none and knows nothing, and every row says what its Link says.
 */
export function useManageHomeReach(input: {
  own: readonly OwnHomeBox[];
  hold?: ((home: OwnHomeBox) => HeldHomeSession | null) | undefined;
}): ManageHomeReach {
  const { own, hold } = input;
  const [reach, setReach] = useState<Readonly<Record<string, HomeReach>>>(NONE);
  const held = useRef(new Map<string, { connection: HomeConnection; stop: () => void }>());
  const set = useCallback((box: string, patch: Partial<HomeReach>) => {
    setReach((all) => {
      const was = all[box];
      const next = { seen: 'trying' as const, role: null, health: null, ...was, ...patch };
      if (was && was.seen === next.seen && was.role === next.role && was.health === next.health) return all;
      return { ...all, [box]: next };
    });
  }, []);
  const latest = useRef(input);
  latest.current = input;

  const wantedKey = own.map((h) => h.box).join('|');
  // biome-ignore lint/correctness/useExhaustiveDependencies: `wantedKey` stands for `own`, read through `latest`.
  useEffect(() => {
    const sessions = held.current;
    const make = latest.current.hold;
    if (!make) return;
    const keep = new Set(latest.current.own.map((h) => h.box));
    for (const [box, h] of sessions)
      if (!keep.has(box)) {
        h.stop();
        sessions.delete(box);
      }
    for (const home of latest.current.own) {
      if (sessions.has(home.box)) continue;
      const session = make(home);
      if (!session) continue;
      const { connection } = session;
      let tried = false;
      let asked = false;
      const look = () => {
        const state = connection.state();
        if (state.phase !== 'connecting') tried = true;
        const role = state.phase === 'open' ? state.you.role : null;
        set(home.box, { seen: seenOf(state, tried), ...(role && { role }) });
        if (state.phase !== 'open' || asked) return;
        asked = true;
        // What it says of its devices, once per session; an older home or a refused read says nothing.
        void readHomeHealth(
          homeAppApi(() => connection.session()),
          { deadlineMs: HEALTH_DEADLINE_MS, owner: role === 'owner' },
        ).then(
          (health) => set(home.box, { health }),
          () => {},
        );
      };
      const off = connection.subscribe(look);
      look();
      sessions.set(home.box, {
        connection,
        stop: () => {
          off();
          session.release();
        },
      });
    }
  }, [wantedKey, hold, set]);

  // Every session is let go with the page.
  useEffect(() => {
    const sessions = held.current;
    return () => {
      for (const h of sessions.values()) h.stop();
      sessions.clear();
    };
  }, []);

  const rename = useCallback(
    async (box: string, name: string): Promise<{ name: string } | { refused: HomeRenameRefusal }> => {
      const h = held.current.get(box);
      const now = reach[box];
      if (!h || now?.seen !== 'open') return { refused: 'away' };
      if (now.role !== 'owner' && now.role !== 'admin') return { refused: 'owners' };
      try {
        const place = await homeAppApi(() => h.connection.session()).call('place.set', { name });
        return { name: place.name };
      } catch (e) {
        return { refused: homeRenameRefusalOf(e) };
      }
    },
    [reach],
  );

  const forget = useCallback<ManageHomeReach['forget']>((box, steps) => {
    const h = held.current.get(box);
    held.current.delete(box);
    const session = h?.connection.session() ?? null;
    steps.remove();
    const tidy = steps.tidy ? steps.tidy(session && homeAppApi(() => session)) : Promise.resolve();
    void tidy.catch(() => {}).finally(() => h?.stop());
  }, []);

  return { reach: (box) => reach[box], rename, forget };
}
