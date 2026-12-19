import {
  APPLIANCE_TERMS_VERSION,
  type ClaimRequest,
  type ControlSession,
  claimAppliance,
  claimErrorText,
  claimRefusalOf,
  isNotNearby,
  type NearbyClaimStep,
  nearbyClaimStep,
} from '@whombat/client/managed/boot';
import { useEffect, useState } from 'react';
import { WHOMBAT_LINK_TEXT } from '../i18n/clientWords/managedBoot';
import { claimantLocale } from '../i18n/locale';
import { COPY } from '../i18n/managed';
import { useWebI18n, useWebLocaleControl } from '../i18n/provider';
import type { ManagedEnvironment } from './connect';
import { browserLabel, type EndpointKey } from './keys';
import {
  ClaimFoundScreen,
  ClaimLookingScreen,
  ClaimNoneScreen,
  ClaimPickScreen,
  ClaimRefusalNotice,
} from './screens';
import { openEnrollSession } from './WebPersonalSignIn';

/* Claim (CC-09, CC-13, AP-47, AP-50): the box on this network and its letters, or the card ---------------------- */

type ClaimStep = NearbyClaimStep | { kind: 'looking' };

/**
 * The claim at this site (CC-09, CC-13), kept in phase 1 of Whombat Link for a Whombat on the release before it, which
 * still registers at control: found on this network, its letters. The card's claim and the business plan's refusals
 * went with Link (LNK-31, LNK-35): a refusal says what it is, without a way to a plan.
 */
export function ClaimFlow({
  env,
  orgId,
  keyPair,
  cloud,
  onClaimed,
}: {
  env: ManagedEnvironment;
  orgId: string;
  keyPair: EndpointKey;
  cloud: ControlSession;
  onClaimed: (device: string, name: string | null, peerId: string, accountId: string) => void;
}) {
  // Its words are read as it draws: it draws again when the visitor switches language.
  useWebI18n();
  const localeControl = useWebLocaleControl();
  const [step, setStep] = useState<ClaimStep>({ kind: 'looking' });
  /** Bumped by “Look again”: asks `claims.nearby` once more. */
  const [search, setSearch] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState<string | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `search` is “Look again”: each bump asks once more.
  useEffect(() => {
    let live = true;
    // Unclaimed boxes on this network (CC-04). Anything that goes wrong here means: we couldn't find it (CC-13).
    const done = (next: ClaimStep) => {
      if (!live) return;
      setStep((s) => (s.kind === 'looking' ? next : s));
    };
    env.control.nearbyClaims(orgId).then(
      (boxes) => done(nearbyClaimStep(boxes)),
      () => done({ kind: 'none' }),
    );
    return () => {
      live = false;
    };
  }, [env, orgId, search]);

  const go = (next: ClaimStep) => {
    setError(null);
    setRefused(null);
    setStep(next);
  };

  const onClaim = async (request: ClaimRequest, typedName: string): Promise<void> => {
    setBusy(true);
    setError(null);
    setRefused(null);
    try {
      const r = await claimAppliance({
        control: env.control,
        orgId,
        request,
        openSession: (t) =>
          openEnrollSession(env, { orgId, device: t.device, peerId: t.peerId, key: keyPair }),
        // The claim button stays disabled until the terms are ticked (LC-18).
        terms: { version: APPLIANCE_TERMS_VERSION },
        clientPeerId: keyPair.peerId,
        account: { name: cloud.account.name ?? typedName, email: cloud.account.email },
        endpoint: { label: browserLabel(), platform: 'web' },
        // The claimant's own language becomes the new account's, never one this browser kept for another box (a box
        // that predates languages ignores it).
        locale: claimantLocale(localeControl?.chosenLocale() ?? null),
      });
      // Only now, with the appliance's confirmation checked, is its PeerId pinned (CC-07).
      onClaimed(r.device, null, r.peerId, r.accountId);
    } catch (e) {
      if (isNotNearby(e)) {
        // The box isn't on this network (any more): we couldn't find it; look again (CC-13).
        setStep({ kind: 'none' });
        return;
      }
      const refusal = claimRefusalOf(e);
      if (refusal) {
        setRefused(
          refusal.kind === 'billing'
            ? WHOMBAT_LINK_TEXT.claimNoPlan
            : refusal.kind === 'trial_used'
              ? COPY.claim.trialUsed
              : refusal.allowed === null || refusal.allowed === undefined
                ? COPY.claim.errors.devices_allowed_reached
                : COPY.claim.errors.devices_allowed(refusal.allowed),
        );
        return;
      }
      setError(claimErrorText(e, request.method));
    } finally {
      setBusy(false);
    }
  };

  const common = {
    askName: !cloud.account.name,
    busy,
    error,
    notice: refused ? <ClaimRefusalNotice text={refused} /> : null,
    onClaim: (r: ClaimRequest, name: string) => void onClaim(r, name),
  };
  const lookAgain = () => {
    go({ kind: 'looking' });
    setSearch((n) => n + 1);
  };
  if (step.kind === 'looking') return <ClaimLookingScreen />;
  if (step.kind === 'found')
    return (
      <ClaimFoundScreen
        key={step.box.device}
        {...common}
        box={step.box}
        onNotThisOne={() => go({ kind: 'none' })}
      />
    );
  if (step.kind === 'pick')
    return (
      <ClaimPickScreen
        boxes={step.boxes}
        onPick={(box) => go({ kind: 'found', box })}
        onNone={() => go({ kind: 'none' })}
      />
    );
  return <ClaimNoneScreen onLookAgain={lookAgain} />;
}
