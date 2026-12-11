/**
 * Recovery-kit flow for the mobile app (split from `ManagedApp.tsx`).
 */
import { goneNotice, isRetired, type KnownAppliance, recoverAppliance } from '@whombat/client/managed';
import { useDirectoryEntry } from '@whombat/client/managed/react';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { useState } from 'react';
import { useI18n } from '../i18n';
import { Screen } from '../ui/headers';
import { Button, Loading } from '../ui/primitives';
import { managedCopy } from './copy';
import { openEnrollSession } from './enrollSession';
import { type EndpointKey, type ManagedEnvironment, PHONE_PLATFORM, phoneLabel } from './env';
import {
  GateScreen,
  type IdentityStop,
  IdentityStopScreen,
  type KitInput,
  type KitPicker,
  RecoverScreen,
} from './screens';

/** The saved kit through the system's document picker (Files, a drive…), read as text. */
export const documentKitPicker: KitPicker = async () => {
  const result = await DocumentPicker.getDocumentAsync({
    type: ['text/plain', '*/*'],
    copyToCacheDirectory: true,
    multiple: false,
  });
  const asset = result.canceled ? null : result.assets[0];
  if (!asset) return null;
  const file = new File(asset.uri);
  try {
    if ((asset.size ?? 0) > 64 * 1024) return { name: asset.name, text: '' };
    return { name: asset.name, text: await file.text() };
  } finally {
    // The picker's cache copy goes at once; the kit never stays on the phone.
    try {
      file.delete();
    } catch {
      // already gone
    }
  }
};

/**
 * Recovery with the kit, with this phone's (new) key. The kit (or the typed key) is checked against this
 * phone's pin and the directory first; only then does an enrollment session open, pinned to the identity this phone
 * had or the kit names. A version 1 kit or a typed key needs a pin already.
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
  const { rawLocale } = useI18n();
  const managedCopyHere = managedCopy(rawLocale);

  const entry = useDirectoryEntry(env, orgId, device);
  const [stop, setStop] = useState<IdentityStop | null>(null);
  if (entry === null)
    return (
      <Screen>
        <Loading />
      </Screen>
    );
  // Not this organization's, or retired: no kit lets a phone in there.
  if (entry === 'missing' || entry === 'unreachable' || isRetired(entry))
    return (
      <GateScreen
        title={managedCopyHere.recover.title}
        text={
          typeof entry === 'object' ? goneNotice('retired', entry.name) : managedCopyHere.recover.notInOrg
        }
        actions={
          <Button label={managedCopyHere.connection.back} variant="secondary" size="lg" onPress={onBack} />
        }
      />
    );
  const shown = stop ?? (known && known.peerId !== entry.contentPeerId ? 'changed' : null);
  if (shown)
    return (
      <IdentityStopScreen
        stop={shown}
        onBack={onBack}
        {...(known && shown === 'changed' ? { onForget } : {})}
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
      endpoint: { label: phoneLabel(rawLocale), platform: PHONE_PLATFORM },
      openSession: (peerId) => openEnrollSession(env, keyPair, { orgId, device, peerId }),
    });
    if (result.kind === 'changed' || result.kind === 'mismatch') {
      setStop(result.kind === 'changed' ? 'changed' : 'kit');
      return null;
    }
    if (result.kind === 'missing')
      return input.kit ? managedCopyHere.recover.oldKit : managedCopyHere.recover.typedUnknown;
    if (result.kind === 'error') return managedCopyHere.recover.errors[result.error];
    if (result.kind === 'recovered') onRecovered(result.known);
    return null;
  };
  return (
    <RecoverScreen
      device={device}
      knownAccountId={known?.accountId ?? null}
      pickKit={documentKitPicker}
      onSubmit={submit}
      onBack={onBack}
    />
  );
}
