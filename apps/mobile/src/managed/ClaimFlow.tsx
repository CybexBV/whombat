/** Claiming a Whombat on this network (screen letters or setup card), extracted from `ManagedApp.tsx`. */
import {
  APPLIANCE_TERMS_VERSION,
  type ClaimCard,
  type ClaimRequest,
  type ControlSession,
  claimAppliance,
  claimErrorText,
  isNotNearby,
  type NearbyClaimStep,
  nearbyClaimStep,
} from '@whombat/client/managed';
import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { useClaimLocale } from '../i18n/provider';
import { openEnrollSession } from './enrollSession';
import { type EndpointKey, type ManagedEnvironment, PHONE_PLATFORM, phoneLabel } from './env';
import {
  ClaimCardScreen,
  ClaimFoundScreen,
  ClaimLookingScreen,
  ClaimNoneScreen,
  ClaimPickScreen,
} from './screens';

type ClaimStep = NearbyClaimStep | { kind: 'looking' } | { kind: 'card' };

export function ClaimFlow({
  env,
  orgId,
  keyPair,
  cloud,
  card,
  found,
  onBack,
  onClaimed,
}: {
  env: ManagedEnvironment;
  orgId: string;
  keyPair: EndpointKey;
  cloud: ControlSession;
  /** The card's QR code opened the app (`…/claim#v=1&d=…&s=…`). */
  card: ClaimCard | null;
  /** What the list already found on this network (AP-75): shown at once, without asking again. */
  found: NearbyClaimStep | null;
  onBack: () => void;
  onClaimed: (device: string, peerId: string, accountId: string) => void;
}) {
  const { rawLocale } = useI18n();
  const locale = useClaimLocale();
  const [step, setStep] = useState<ClaimStep>(card ? { kind: 'card' } : (found ?? { kind: 'looking' }));
  /** Where “Claim with the code on its screen instead” goes back to. */
  const [codeStep, setCodeStep] = useState<ClaimStep>(found ?? { kind: 'looking' });
  const handedOver = useRef(found);
  /** Bumped by “Look again”: asks `claims.nearby` once more. */
  const [search, setSearch] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // The list found it just now (AP-75): no need to ask until “Look again”.
    if (search === 0 && handedOver.current) return;
    let live = true;
    // Unclaimed boxes on this network (CC-04). Anything that goes wrong here means: we couldn't find it (CC-13).
    const done = (next: ClaimStep) => {
      if (!live) return;
      setCodeStep(next);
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
    setStep(next);
  };

  const onClaim = async (request: ClaimRequest, typedName: string) => {
    setBusy(true);
    setError(null);
    try {
      const r = await claimAppliance({
        locale,
        control: env.control,
        orgId,
        request,
        // The handshake proves the box on the network holds the PeerId control named; the PAKE binds it (CC-06).
        openSession: (t) => openEnrollSession(env, keyPair, { orgId, device: t.device, peerId: t.peerId }),
        // The claim button stays disabled until the terms are ticked (LC-18).
        terms: { version: APPLIANCE_TERMS_VERSION },
        clientPeerId: keyPair.peerId,
        account: { name: cloud.account.name ?? typedName, email: cloud.account.email },
        endpoint: { label: phoneLabel(rawLocale), platform: PHONE_PLATFORM },
      });
      // Only now, with the appliance's confirmation checked, is its PeerId pinned (CC-07).
      onClaimed(r.device, r.peerId, r.accountId);
    } catch (e) {
      if (isNotNearby(e)) {
        // The box isn't on this network (any more): we couldn't find it; look again (CC-13).
        setStep({ kind: 'none' });
        return;
      }
      setError(claimErrorText(e, request.method, Date.now(), rawLocale));
    } finally {
      setBusy(false);
    }
  };

  const common = {
    askName: !cloud.account.name,
    busy,
    error,
    onBack,
    onClaim: (r: ClaimRequest, name: string) => void onClaim(r, name),
  };
  const toCard = () => go({ kind: 'card' });
  const lookAgain = () => {
    go({ kind: 'looking' });
    setSearch((n) => n + 1);
  };
  if (step.kind === 'looking') return <ClaimLookingScreen onBack={onBack} />;
  if (step.kind === 'found')
    return (
      <ClaimFoundScreen
        key={step.box.device}
        {...common}
        box={step.box}
        onNotThisOne={() => go({ kind: 'none' })}
        onCard={toCard}
      />
    );
  if (step.kind === 'pick')
    return (
      <ClaimPickScreen
        boxes={step.boxes}
        onPick={(box) => go({ kind: 'found', box })}
        onNone={() => go({ kind: 'none' })}
        onCard={toCard}
        onBack={onBack}
      />
    );
  if (step.kind === 'none')
    return <ClaimNoneScreen onLookAgain={lookAgain} onCard={toCard} onBack={onBack} />;
  return <ClaimCardScreen {...common} initial={card} onCode={() => go(codeStep)} />;
}
