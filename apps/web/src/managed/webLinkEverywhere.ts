/**
 * “Use your passkey on all your Whombats” on the web (`app.whombat.com`): detects enrolled Whombats in this browser
 * missing from `PERSONAL_LIST` (or that previously failed to link), and the person's Home boxes it misses, and links them
 * all with one `app.whombat.com` passkey touch via `linkPersonalPasskey`, then pushes the updated owner-signed list to
 * Control. A Home box goes over this browser's own sealed session with it, with the proof of the browser's Whombat key
 * the touch names.
 */
import { createClient, myRoleIn } from '@whombat/client';
import type { HomeAppSession, HomeBoxEntry } from '@whombat/client/home-box/v2';
import { type HomeConnection, homeBoxName, missingHomeBoxes } from '@whombat/client/home-box-app';
import {
  type ControlApi,
  linkPersonalPasskey,
  missingPersonalPasskey,
  type PersonalLinkOutcome,
  type PersonalPasskeyStep,
  type PersonalPasskeyTarget,
  personalPasskeyOutcomeWords,
  personalPasskeyProblem,
  personalPasskeyWords,
  publishPersonalPasskeyList,
} from '@whombat/client/managed';
import type { ApplianceSession } from '@whombat/client/session';
import type { WhombatPoolSnapshot } from '@whombat/client/unified';
import { HOSTED_APP_RP_ID } from '@whombat/protocol/session';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { HomeBoxHub } from '../features/homeBoxApp/hub';
import type { UnifiedLinkTarget, UnifiedSwitch } from '../features/unified/unifiedSwitch';
import { useWebI18n } from '../i18n/provider';
import { browserLabel, loadEndpointKey } from './keys';
import { PASSKEYS, webAuthnExists } from './passkeyEnv';
import { PERSONAL_LIST } from './personalPasskey';

async function ownerThere(session: ApplianceSession): Promise<boolean> {
  try {
    const me = await createClient({ session }).me.get({ deadlineMs: 8_000 });
    return myRoleIn(me, me.memberships[0]?.burrowSlug ?? '').role === 'owner';
  } catch {
    return false;
  }
}

/** A Home box of the person's that the passkey's list doesn't name yet. */
export interface MissingHomeBox {
  box: string;
  name: string;
}

/** How long a Home box's session may still take to open when the person taps. */
const HOME_SESSION_WAIT_MS = 8_000;

/** The connection's session once it is open; null when it isn't open within a few seconds. */
function sessionOf(connection: HomeConnection): Promise<HomeAppSession | null> {
  const now = connection.session();
  if (now || connection.state().phase !== 'connecting') return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      off();
      resolve(connection.session());
    };
    const timer = setTimeout(done, HOME_SESSION_WAIT_MS);
    const off = connection.subscribe(() => {
      if (connection.state().phase !== 'connecting') done();
    });
  });
}

export interface WebLinkEverywhereState {
  missing: readonly UnifiedLinkTarget[];
  /** The person's Home boxes it doesn't open yet (empty without a Home boxes service). */
  homes: readonly MissingHomeBox[];
  busy: boolean;
  prompt: string | null;
  said: string | null;
  run(): Promise<void>;
}

const EMPTY_TARGETS: readonly UnifiedLinkTarget[] = [];
const EMPTY_SNAPSHOTS: readonly WhombatPoolSnapshot[] = [];
const EMPTY_HOMES: readonly MissingHomeBox[] = [];
const EMPTY_ENTRIES: readonly HomeBoxEntry[] = [];
const NO_SUBSCRIBE = () => () => {};

export function useWebLinkEverywhere(input: {
  unified?: UnifiedSwitch;
  session: ApplianceSession;
  appliance: string;
  name: string | null;
  endpoint: string | null;
  owner: boolean;
  /** True once this Whombat already has an `app.whombat.com` personal passkey for this person. */
  linkedHere: boolean;
  control?: Pick<ControlApi, 'personalPasskeyPut'> | null;
  /** The person's Home boxes; without it only Whombats are linked. */
  hub?: HomeBoxHub | null;
  /** This browser's kept list is the person's to replace (default: only when they're this Whombat's person). */
  replaceList?: boolean;
}): WebLinkEverywhereState {
  const { locale } = useWebI18n();
  const { unified, session, appliance, name, endpoint, owner, linkedHere, control } = input;
  const replaceList = input.replaceList ?? owner;
  const hub = input.hub ?? null;
  const [epoch, setEpoch] = useState(0);
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);

  // Re-evaluate whenever the workspace's Whombat snapshots change (drift detection when a new Whombat joins).
  const snapshots = useSyncExternalStore(
    useCallback((cb) => (unified ? unified.subscribe(cb) : () => {}), [unified]),
    () => (unified ? unified.snapshots() : EMPTY_SNAPSHOTS),
    () => EMPTY_SNAPSHOTS,
  );

  const entries = useSyncExternalStore(
    hub ? hub.subscribe : NO_SUBSCRIBE,
    () => (hub ? hub.entries() : EMPTY_ENTRIES),
    () => EMPTY_ENTRIES,
  );

  const [missing, setMissing] = useState<readonly UnifiedLinkTarget[]>(EMPTY_TARGETS);
  const [homes, setHomes] = useState<readonly MissingHomeBox[]>(EMPTY_HOMES);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `epoch` reads the kept list again after a link.
  useEffect(() => {
    if (!linkedHere || !webAuthnExists() || !endpoint || entries.length === 0) {
      setHomes(EMPTY_HOMES);
      return;
    }
    const boxes = missingHomeBoxes(entries, PERSONAL_LIST.get(), PERSONAL_LIST.unlinked());
    // Their sessions start opening now, so they are ready by the time the person taps.
    for (const box of boxes) hub?.connection(box);
    setHomes(
      boxes.flatMap((box) => {
        const entry = entries.find((e) => e.box === box);
        return entry ? [{ box, name: homeBoxName(entry) }] : [];
      }),
    );
  }, [linkedHere, endpoint, entries, hub, epoch]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `snapshots` and `epoch` trigger ongoing drift detection.
  useEffect(() => {
    if (!linkedHere || !webAuthnExists() || !unified?.targets || !endpoint) {
      setMissing(EMPTY_TARGETS);
      return;
    }
    const all = unified.targets();
    setMissing(
      missingPersonalPasskey(
        all.map((t) => ({ ...t, enrolled: true })),
        PERSONAL_LIST.get(),
        appliance,
        PERSONAL_LIST.unlinked(),
      ),
    );
  }, [linkedHere, unified, appliance, endpoint, snapshots, epoch]);

  const run = useCallback(async () => {
    if (!endpoint || !webAuthnExists() || (missing.length === 0 && homes.length === 0)) return;
    setBusy(true);
    setSaid(null);
    const opened: ApplianceSession[] = [];
    const onPrompt = (step: PersonalPasskeyStep) => setPrompt(personalPasskeyWords(locale).prompts[step]);
    try {
      const others = missing.flatMap((m) => {
        const s = m.connect();
        if (!s) return [];
        opened.push(s);
        s.connect();
        return [{ m, s }];
      });
      const targets: PersonalPasskeyTarget[] = [
        { appliance, session, name, armBackups: owner },
        ...(await Promise.all(
          others.map(
            async ({ m, s }): Promise<PersonalPasskeyTarget> => ({
              appliance: m.peerId,
              session: s,
              name: m.name,
              armBackups: await ownerThere(s),
            }),
          ),
        )),
      ];
      // A Home box knows this browser by its own Home key: the touch names the Whombat key, whose proof it gets.
      const key = homes.length > 0 ? await loadEndpointKey().catch(() => null) : null;
      const endpointKey = key?.peerId === endpoint ? key.identity : null;
      const away: PersonalLinkOutcome[] = [];
      for (const home of homes) {
        const connection = endpointKey && hub ? hub.connection(home.box) : null;
        const open = connection ? await sessionOf(connection) : null;
        if (open) targets.push({ kind: 'homebox', appliance: home.box, home: open, name: home.name });
        else
          away.push({
            appliance: home.box,
            name: home.name,
            kind: 'offline',
            reason: 'unreachable',
            homeBox: true,
          });
      }
      const linked = await linkPersonalPasskey({
        targets,
        platform: PASSKEYS,
        endpoint,
        endpointKey,
        name: browserLabel(),
        rpId: HOSTED_APP_RP_ID,
        list: PERSONAL_LIST.get(),
        onPrompt,
      });
      // A browser can be shared: someone who isn't this Whombat's person never replaces a kept list of another passkey.
      const kept = PERSONAL_LIST.get();
      if (replaceList || !kept || kept.record.credentialId === linked.list.record.credentialId) {
        PERSONAL_LIST.put(linked.list, linked.outcomes);
        if (control) void publishPersonalPasskeyList(control, linked.list);
      }
      setSaid(personalPasskeyOutcomeWords([...linked.outcomes, ...away], locale));
      setEpoch((n) => n + 1);
    } catch (error) {
      setSaid(personalPasskeyProblem(error, locale));
    } finally {
      for (const s of opened) s.close();
      setBusy(false);
      setPrompt(null);
    }
  }, [appliance, control, endpoint, homes, hub, locale, missing, name, owner, replaceList, session]);

  return { missing, homes, busy, prompt, said, run };
}
