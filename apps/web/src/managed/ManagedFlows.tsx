/**
 * Deep-link and recovery-kit flows for the hosted managed web app (split from `ManagedRoot.tsx`).
 */
import {
  type ApplianceSummary,
  goneNotice,
  isRetired,
  type KnownAppliance,
  linkOpening,
  recoverAppliance,
} from '@whombat/client/managed';
import { useDirectoryEntry } from '@whombat/client/managed/session-hooks';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../components/Button';
import { COPY } from '../i18n/managed';
import type { ManagedEnvironment } from './connect';
import { pageOnBox } from './hostedOpenIntent';
import { browserLabel, type EndpointKey } from './keys';
import {
  ConnectionGate,
  type IdentityStop,
  IdentityStopScreen,
  type KitInput,
  RecoverScreen,
} from './screens';
import { ReplaceTo } from './UnifiedEntry';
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
  /** What the link names: a directory id, or the Whombat's PeerId (copied where it was let in without one). */
  device: string;
  path: string;
  /** This browser's records, read when the directory answers. */
  known: () => readonly KnownAppliance[];
  onOpen: (k: KnownAppliance) => void;
  onRetired: (device: string, name: string | null) => void;
  navigate: (to: string) => void;
}) {
  const [target, setTarget] = useState<string | null>(null);
  const now = useRef({ known, onOpen, onRetired, navigate });
  now.current = { known, onOpen, onRetired, navigate };
  useEffect(() => {
    let live = true;
    const go = (directory: readonly ApplianceSummary[] | null) => {
      if (!live) return;
      const { known, onOpen, onRetired, navigate } = now.current;
      const at = (id: string, journey: string) => `/appliances/${encodeURIComponent(id)}/${journey}`;
      const opening = linkOpening(known(), device, directory);
      switch (opening.kind) {
        case 'missing':
          return navigate(WHOMBATS);
        case 'retired':
          return onRetired(opening.device, opening.name);
        case 'setup':
          return navigate(at(opening.device, 'setup'));
        case 'changed':
          return navigate(at(opening.device, 'identity-changed'));
        case 'open': {
          const k = opening.known;
          onOpen(k);
          if (!k.enrolled) return navigate(at(k.device, 'pair'));
          // In place of the link's address: Back leaves the page instead of opening the link again.
          return setTarget(pageOnBox(path, window.location.search, window.location.hash, k.device));
        }
      }
    };
    env.control.appliances(orgId).then(go, () => go(null));
    return () => {
      live = false;
    };
  }, [env, orgId, device, path]);
  return target ? <ReplaceTo to={target} /> : null;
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
