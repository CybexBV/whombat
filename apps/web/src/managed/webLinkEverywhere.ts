/**
 * “Use your passkey on all your Whombats” on the web (`app.whombat.com`): detects enrolled Whombats in this browser
 * missing from `PERSONAL_LIST` (or that previously failed to link) and links them all with one `app.whombat.com`
 * passkey touch via `linkPersonalPasskey`, then pushes the updated owner-signed list to Control.
 */
import { createClient, myRoleIn } from '@whombat/client';
import {
  type ControlApi,
  linkPersonalPasskey,
  missingPersonalPasskey,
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
import type { UnifiedLinkTarget, UnifiedSwitch } from '../features/unified/unifiedSwitch';
import { useWebI18n } from '../i18n/provider';
import { browserLabel } from './keys';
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

export interface WebLinkEverywhereState {
  missing: readonly UnifiedLinkTarget[];
  busy: boolean;
  prompt: string | null;
  said: string | null;
  run(): Promise<void>;
}

const EMPTY_TARGETS: readonly UnifiedLinkTarget[] = [];
const EMPTY_SNAPSHOTS: readonly WhombatPoolSnapshot[] = [];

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
}): WebLinkEverywhereState {
  const { locale } = useWebI18n();
  const { unified, session, appliance, name, endpoint, owner, linkedHere, control } = input;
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

  const [missing, setMissing] = useState<readonly UnifiedLinkTarget[]>(EMPTY_TARGETS);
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
    if (!endpoint || !webAuthnExists() || missing.length === 0) return;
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
      const linked = await linkPersonalPasskey({
        targets,
        platform: PASSKEYS,
        endpoint,
        name: browserLabel(),
        rpId: HOSTED_APP_RP_ID,
        list: PERSONAL_LIST.get(),
        onPrompt,
      });
      PERSONAL_LIST.put(linked.list, linked.outcomes);
      if (control) void publishPersonalPasskeyList(control, linked.list);
      setSaid(personalPasskeyOutcomeWords(linked.outcomes, locale));
      setEpoch((n) => n + 1);
    } catch (error) {
      setSaid(personalPasskeyProblem(error, locale));
    } finally {
      for (const s of opened) s.close();
      setBusy(false);
      setPrompt(null);
    }
  }, [appliance, control, endpoint, locale, missing, name, owner, session]);

  return { missing, busy, prompt, said, run };
}
