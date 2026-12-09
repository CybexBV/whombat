/**
 * Manage your Whombats' own connections (docs/app/decisions/account-home.md): while the page is open it holds one
 * session to each Whombat this browser is let in to. That is how the page knows a Whombat is online (it only says so
 * when it does), whether the person owns it (renaming and its purpose are the owner's), how it renames one (the box
 * owns its name and passes it on to its screen and its account), and which Whombat Home boxes it links for its owner,
 * as the name menu lists them, unlinking one on Remove. Every session closes when the page goes.
 */
import { ApiError, createClient, myRoleIn } from '@whombat/client';
import { unlinkHomeBox, whombatHomeApi, whombatSpeaksHomeV2 } from '@whombat/client/home-box/v2';
import type { LinkedBox } from '@whombat/client/home-box-app';
import type { ApplianceRegistry, KnownAppliance } from '@whombat/client/managed';
import { type ApplianceSession, createSecureSession } from '@whombat/client/session';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type ManagedEnvironment, WEB_CLIENT } from './connect';
import type { EndpointKey } from './keys';

/** What the page knows of one Whombat through its own connection. */
export interface WhombatReach {
  /** The connection is open now. */
  open: boolean;
  /** Whether the person owns it; null until it answered. */
  owner: boolean | null;
  /** Its burrow (a box has one): where a new name goes. */
  burrow: string | null;
  /** The Whombat Home boxes it links for its owner; null while not known (not its owner, or an older Whombat). */
  homes: readonly LinkedBox[] | null;
}

/** Why a rename didn't happen: not reachable now, not the owner, or the box refused. */
export type RenameRefusal = 'away' | 'owners' | 'failed';

export interface ManageReach {
  reach(device: string): WhombatReach | undefined;
  /** Renames it on the box; null once done. */
  rename(device: string, name: string): Promise<RenameRefusal | null>;
  /** Asks it to stop carrying a Home box; true once it doesn't, false while it can't be reached. */
  unlinkHome(device: string, box: string): Promise<boolean>;
}

const NONE: Readonly<Record<string, WhombatReach>> = {};

/**
 * One session per Whombat this browser is let in to, for as long as the page shows. Without a way to connect (no key or
 * registry yet) it holds none and knows nothing.
 */
export function useManageReach(input: {
  env?: Pick<ManagedEnvironment, 'connector'> | undefined;
  keyPair?: EndpointKey | undefined;
  registry?: ApplianceRegistry | undefined;
  known: readonly KnownAppliance[];
}): ManageReach {
  const { env, keyPair, registry, known } = input;
  const [reach, setReach] = useState<Readonly<Record<string, WhombatReach>>>(NONE);
  const sessions = useRef(new Map<string, { session: ApplianceSession; stop: () => void }>());
  const set = useCallback((device: string, patch: Partial<WhombatReach>) => {
    setReach((all) => {
      const was = all[device] ?? { open: false, owner: null, burrow: null, homes: null };
      const next = { ...was, ...patch };
      if (
        was.open === next.open &&
        was.owner === next.owner &&
        was.burrow === next.burrow &&
        was.homes === next.homes
      )
        return all;
      return { ...all, [device]: next };
    });
  }, []);

  // The Whombats to hold a session to: the ones let in here, by id (a change of key or address means a new session).
  const wanted = known.filter((k) => k.enrolled);
  const wantedKey = wanted.map((k) => `${k.device}:${k.peerId}`).join('|');

  // biome-ignore lint/correctness/useExhaustiveDependencies: `wantedKey` stands for `wanted`, read through the registry.
  useEffect(() => {
    const held = sessions.current;
    if (!env || !keyPair || !registry) return;
    const keep = new Set(wanted.map((k) => k.device));
    for (const [device, s] of held)
      if (!keep.has(device)) {
        s.stop();
        held.delete(device);
      }
    for (const k of wanted) {
      if (held.has(k.device)) continue;
      const session = createSecureSession({
        connector: env.connector({
          orgId: k.orgId,
          device: k.device,
          peerId: k.peerId,
          channel: 'app',
          key: keyPair,
          direct: () => registry.get(k.device)?.direct ?? k.direct,
          ownAddress: () => registry.get(k.device)?.ownAddress ?? k.ownAddress,
        }),
        client: WEB_CLIENT,
        expect: 'app',
      });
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
              // Its Home boxes, as the name menu asks: only its owner's, and only from a Whombat that speaks Home.
              const now = session.state();
              if (!owner || now.status !== 'open' || !whombatSpeaksHomeV2(now.info.protocol)) return;
              whombatHomeApi(session)
                .call('boxes', {})
                .then(
                  (out) => set(k.device, { homes: out.boxes }),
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
  }, [env, keyPair, registry, wantedKey, set]);

  // Every session closes with the page.
  useEffect(() => {
    const held = sessions.current;
    return () => {
      for (const s of held.values()) s.stop();
      held.clear();
    };
  }, []);

  const rename = useCallback(
    async (device: string, name: string): Promise<RenameRefusal | null> => {
      const held = sessions.current.get(device);
      const now = reach[device];
      if (!held || !now?.open || !now.burrow) return 'away';
      if (now.owner !== true) return 'owners';
      try {
        const done = await createClient({ session: held.session }).burrows.update({
          params: { burrow: now.burrow },
          body: { name },
        });
        // Only a name the box took counts; one it holds for an approval or blocks hasn't changed.
        if (done.status === 'ok') return null;
        return done.status === 'blocked' ? 'owners' : 'failed';
      } catch (e) {
        return e instanceof ApiError && e.status === 403 ? 'owners' : 'failed';
      }
    },
    [reach],
  );

  const unlinkHome = useCallback(
    async (device: string, box: string): Promise<boolean> => {
      const held = sessions.current.get(device);
      if (held?.session.state().status !== 'open') return false;
      const done = await unlinkHomeBox(whombatHomeApi(held.session), box);
      if (done) {
        const homes = reach[device]?.homes;
        if (homes) set(device, { homes: homes.filter((b) => b.box !== box) });
      }
      return done;
    },
    [reach, set],
  );

  return { reach: (device) => reach[device], rename, unlinkHome };
}
