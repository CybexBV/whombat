/**
 * Deep-link and recovery-kit flows for the hosted managed web app (split from `ManagedRoot.tsx`).
 */
import {
  goneNotice,
  isRetired,
  type KnownAppliance,
  openDecision,
  recoverAppliance,
} from '@whombat/client/managed';
import { useDirectoryEntry } from '@whombat/client/managed/session-hooks';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../components/Button';
import { COPY } from '../i18n/managed';
import type { ManagedEnvironment } from './connect';
import { browserLabel, type EndpointKey } from './keys';
import {
  ConnectionGate,
  type IdentityStop,
  IdentityStopScreen,
  type KitInput,
  RecoverScreen,
} from './screens';
import { openEnrollSession } from './WebPersonalSignIn';

const WHOMBATS = '/whombats';

/**
 * A link that names an appliance (`/appliances/<device>/<path>`): that Whombat is selected when this browser
 * pinned it and the directory agrees, then its path opens; a Whombat this browser isn't let in to asks first.
 * Not pinned: set up this device. Pinned and different: the hard stop.
 */
export function DeepLinkFlow({
  env,
  orgId,
  device,
  path,
  known,
  onOpen,
  onRetired,
  navigate,
}: {
  env: ManagedEnvironment;
  orgId: string;
  device: string;
  path: string;
  known: KnownAppliance | null;
  onOpen: (k: KnownAppliance) => void;
  onRetired: (name: string | null) => void;
  navigate: (to: string) => void;
}) {
  const entry = useDirectoryEntry(env, orgId, device);
  const opened = useRef(onOpen);
  opened.current = onOpen;
  const retired = useRef(onRetired);
  retired.current = onRetired;
  useEffect(() => {
    if (!entry) return;
    const base = `/appliances/${encodeURIComponent(device)}`;
    const go = (k: KnownAppliance) => {
      opened.current(k);
      navigate(k.enrolled ? `${path}${window.location.search}` : `${base}/pair`);
    };
    if (entry === 'missing') return navigate(WHOMBATS);
    // Control is unreachable: a pinned Whombat still opens (its session checks the pin); nothing else does.
    if (entry === 'unreachable') return known ? go(known) : navigate(WHOMBATS);
    if (isRetired(entry)) return retired.current(entry.name ?? known?.name ?? null);
    const decision = openDecision(known, entry.contentPeerId);
    if (decision.kind === 'unpinned') return navigate(`${base}/setup`);
    if (decision.kind === 'changed') return navigate(`${base}/identity-changed`);
    go(decision.known);
  }, [entry, known, device, path, navigate]);
  return null;
}

/**
 * Recovery with the kit, with this browser's (new) key. The kit (or the typed key) is checked against this
 * browser's pin and the directory first; only then does an enrollment session open, pinned to the identity this
 * browser had or the kit names. A version 1 kit or a typed key needs a pin already.
 */
export function RecoverFlow({
  env,
  orgId,
  keyPair,
  device,
  known,
  onBack,
  onForget,
  onRecovered,
}: {
  env: ManagedEnvironment;
  orgId: string;
  keyPair: EndpointKey;
  device: string;
  known: KnownAppliance | null;
  onBack: () => void;
  onForget: () => void;
  onRecovered: (k: KnownAppliance) => void;
}) {
  const entry = useDirectoryEntry(env, orgId, device);
  const [stop, setStop] = useState<IdentityStop | null>(null);
  if (entry === null) return null;
  // Not this organization's, or retired: no kit lets a device in there.
  if (entry === 'missing' || entry === 'unreachable' || isRetired(entry))
    return (
      <ConnectionGate
        title={COPY.recover.title}
        text={typeof entry === 'object' ? goneNotice('retired', entry.name) : COPY.recover.notInOrg}
        actions={
          <Button variant="secondary" size="lg" onClick={onBack}>
            {COPY.connection.back}
          </Button>
        }
      />
    );
  const changed = known && known.peerId !== entry.contentPeerId;
  if (stop || changed)
    return (
      <IdentityStopScreen
        stop={stop ?? 'changed'}
        onBack={onBack}
        {...(known && (stop ?? 'changed') === 'changed' ? { onForget } : {})}
      />
    );

  const submit = async (input: KitInput): Promise<string | null> => {
    const result = await recoverAppliance({
      device,
      orgId,
      known,
      name: entry.name,
      directoryPeerId: entry.contentPeerId,
      namedPeerId: input.kit?.appliancePeerId ?? null,
      secretKeyHex: input.secretKeyHex,
      accountId: input.accountId,
      endpointPeerId: keyPair.peerId,
      endpoint: { label: browserLabel(), platform: 'web' },
      openSession: (peerId) => openEnrollSession(env, { orgId, device, peerId, key: keyPair }),
    });
    if (result.kind === 'changed' || result.kind === 'mismatch') {
      setStop(result.kind === 'changed' ? 'changed' : 'kit');
      return null;
    }
    if (result.kind === 'missing') return input.kit ? COPY.recover.oldKit : COPY.recover.typedUnknown;
    if (result.kind === 'error') return COPY.recover.errors[result.error];
    if (result.kind === 'recovered') onRecovered(result.known);
    return null;
  };
  return (
    <RecoverScreen
      device={device}
      knownAccountId={known?.accountId ?? null}
      onSubmit={submit}
      onBack={onBack}
    />
  );
}
