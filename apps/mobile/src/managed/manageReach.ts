/**
 * Your Whombats' own connections on the phone (as the account site's manage page holds them): while the page shows it
 * holds one session to each Whombat this phone is let in to. That is how the page knows a Whombat is online (it only
 * says so while the connection is open), whether the person owns it (renaming and its purpose are the owner's), which
 * Whombat Home boxes it links (it says so to its owner, and unlinks one on Remove), and how it renames one: the box
 * owns its name and passes it on to its screen and its account. The sessions rest while the app
 * is in the background, and every one closes when the page goes.
 */
import { createClient, myRoleIn } from '@whombat/client';
import { unlinkHomeBox, whombatHomeApi, whombatSpeaksHomeV2 } from '@whombat/client/home-box/v2';
import type { KnownAppliance } from '@whombat/client/managed';
import type { ApplianceSession } from '@whombat/client/session';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { pauseInBackground } from './backgroundPause';
import {
  mergeReach,
  NO_REACH,
  type RenameRefusal,
  reachKey,
  renameAnswer,
  type WhombatReach,
} from './manageWhombats';

export interface ManageReach {
  reach(device: string): WhombatReach | undefined;
  /** Renames it on the box (its burrow there): null once the box took it, else why not. */
  rename(device: string, burrow: string, name: string): Promise<RenameRefusal | null>;
  /** Asks it to stop carrying a Home box; true once it doesn't, false while it can't be reached. */
  unlinkHome(device: string, box: string): Promise<boolean>;
  /** Dial again now the ones that aren't open (pull to refresh). */
  retry(): void;
  /** The page's session to it, while the page holds one: a Home box's pages opened over the page may go through it. */
  sessionOf(device: string): ApplianceSession | null;
}

const NONE: Readonly<Record<string, WhombatReach>> = {};

/** One session per Whombat this phone is let in to, for as long as the page shows. */
export function useManageReach(input: {
  known: readonly KnownAppliance[];
  /** A new, unconnected app session to a Whombat this phone is let in to; null where it can't have one. */
  connect: (known: KnownAppliance) => ApplianceSession | null;
}): ManageReach {
  const [reach, setReach] = useState<Readonly<Record<string, WhombatReach>>>(NONE);
  const sessions = useRef(new Map<string, { session: ApplianceSession; stop: () => void }>());
  const latest = useRef(input);
  latest.current = input;
  const set = useCallback((device: string, patch: Partial<WhombatReach>) => {
    setReach((all) => mergeReach(all, device, patch));
  }, []);

  const wantedKey = reachKey(input.known);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `wantedKey` stands for the records let in, read through `latest`.
  useEffect(() => {
    const held = sessions.current;
    const wanted = latest.current.known.filter((k) => k.enrolled);
    const keep = new Set(wanted.map((k) => k.device));
    for (const [device, s] of held)
      if (!keep.has(device)) {
        s.stop();
        held.delete(device);
      }
    for (const k of wanted) {
      if (held.has(k.device)) continue;
      const session = latest.current.connect(k);
      if (!session) continue;
      let asked = false;
      const off = session.onState((state) => {
        const open = state.status === 'open';
        set(k.device, { open });
        if (!open || asked) return;
        asked = true;
        // Who the person is there: a box has one burrow, and the person's role in it says what they may change.
        createClient({ session })
          .me.get({ deadlineMs: 8_000 })
          .then(
            (me) => {
              const burrow = me.memberships[0]?.burrowSlug ?? null;
              const owner = burrow ? myRoleIn(me, burrow).role === 'owner' : false;
              set(k.device, { burrow, owner });
              // The Home boxes it links: a Whombat says them only to its owner, from Home API 2 on.
              const now = session.state();
              if (!owner || now.status !== 'open' || !whombatSpeaksHomeV2(now.info.protocol)) return;
              whombatHomeApi(session)
                .call('boxes', {})
                .then(
                  (out) => set(k.device, { homes: out.boxes }),
                  // Not said this time: the page lists what this phone joined itself, and asks again next visit.
                  () => {},
                );
            },
            () => {
              asked = false;
            },
          );
      });
      held.set(k.device, {
        session,
        stop: () => {
          off();
          session.close();
        },
      });
      session.connect();
    }
  }, [wantedKey, set]);

  // Every session closes with the page; in the background they rest, as the open Whombat's own does.
  useEffect(() => {
    const held = sessions.current;
    const stopPause = pauseInBackground({
      pause: () => {
        for (const s of held.values()) s.session.suspend?.();
      },
      resume: () => {
        for (const s of held.values()) s.session.connect();
      },
      appState: AppState,
    });
    return () => {
      stopPause();
      for (const s of held.values()) s.stop();
      held.clear();
    };
  }, []);

  return {
    reach: (device) => reach[device],
    rename: async (device, burrow, name) => {
      const held = sessions.current.get(device);
      if (!held) return 'away';
      try {
        const client = createClient({ session: held.session });
        return renameAnswer(await client.burrows.update({ params: { burrow }, body: { name } }));
      } catch (error) {
        return renameAnswer({ error });
      }
    },
    unlinkHome: async (device, box) => {
      const held = sessions.current.get(device);
      if (held?.session.state().status !== 'open') return false;
      const done = await unlinkHomeBox(whombatHomeApi(held.session), box);
      const homes = reach[device]?.homes;
      if (done && homes) set(device, { homes: homes.filter((b) => b.box !== box) });
      return done;
    },
    sessionOf: (device) => sessions.current.get(device)?.session ?? null,
    retry: () => {
      for (const [device, s] of sessions.current) {
        if ((reach[device] ?? NO_REACH).open) continue;
        s.session.connect();
        s.session.reconnectNow();
      }
    },
  };
}
