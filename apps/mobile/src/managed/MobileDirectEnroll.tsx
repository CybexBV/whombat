/**
 * In-app direct-door enrollment for a locked Whombat Link box on mobile: discovers the box's PeerId via
 * `GET https://<host>/v1/direct`, opens a direct enrollment session over its own address, and completes enrollment via
 * 6-letter screen code (`ScreenSignInSteps`), approval on another device (`PairScreen`), or recovery kit
 * (`RecoverScreen`), saving the enrolled Whombat straight into the signed-in account's registry.
 */
import {
  type ApplianceRegistry,
  type KnownAppliance,
  PinConflictError,
  type PinSource,
  pairingFingerprint,
  recoveryEnrollRequest,
  recoveryErrorKey,
} from '@whombat/client/managed';
import { type ApplianceSession, createSecureSession, sessionOps } from '@whombat/client/session';
import { DIRECT_PATH, DirectIdentity } from '@whombat/protocol/direct';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { useEffect, useState } from 'react';
import { DustyMoment } from '../avatars/DustyMoment';
import { useI18n } from '../i18n';
import { Button, Loading } from '../ui/primitives';
import { phoneCommunityText } from './community';
import { APP_BUILD } from './config';
import { managedCopy } from './copy';
import { type EndpointKey, type ManagedEnvironment, PHONE_PLATFORM, phoneClient, phoneLabel } from './env';
import { ScreenSignInSteps } from './ScreenSignInScreens';
import { type KitInput, type KitPicker, PairScreen, RecoverScreen } from './screens';
import { ErrorLine, Frame } from './ui';

export interface MobileDirectEnrollIntent {
  device: string;
  host: string;
  name: string | null;
  way: 'screen' | 'pair' | 'recover';
}

const directKitPicker: KitPicker = async () => {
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
    try {
      file.delete();
    } catch {
      // already gone
    }
  }
};

export function MobileDirectEnroll({
  env,
  orgId,
  keyPair,
  registry,
  intent,
  onEnrolled,
  onBack,
}: {
  env: ManagedEnvironment;
  orgId: string;
  keyPair: EndpointKey;
  registry: ApplianceRegistry;
  intent: MobileDirectEnrollIntent;
  onEnrolled: (device: string) => void;
  onBack: () => void;
}) {
  const { rawLocale } = useI18n();
  const P = phoneCommunityText(rawLocale);
  const M = managedCopy(rawLocale);
  const host = intent.host.trim().toLowerCase();
  const ownUrl = `https://${host}/`;

  const [attempt, setAttempt] = useState(0);
  const [peerId, setPeerId] = useState<string | null>(null);
  const [probeFailed, setProbeFailed] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [session, setSession] = useState<ApplianceSession | null>(null);
  const [way, setWay] = useState<'screen' | 'pair' | 'recover'>(intent.way);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` retries the direct probe.
  useEffect(() => {
    let live = true;
    setPeerId(null);
    setProbeFailed(false);
    void fetch(`https://${host}${DIRECT_PATH}`, { headers: { accept: 'application/json' } })
      .then(async (res) => {
        const parsed = res.ok ? DirectIdentity.safeParse(await res.json()) : null;
        if (!live) return;
        if (parsed?.success && parsed.data.appliance) {
          setPeerId(parsed.data.appliance);
          setProbeFailed(false);
        } else {
          setProbeFailed(true);
        }
      })
      .catch(() => {
        if (live) setProbeFailed(true);
      });
    return () => {
      live = false;
    };
  }, [host, attempt]);

  useEffect(() => {
    if (!peerId) return;
    const s = createSecureSession({
      connector: env.connector({
        orgId,
        device: intent.device,
        peerId,
        channel: 'enroll',
        key: keyPair,
        own: () => ownUrl,
        directOnly: true,
      }),
      client: phoneClient(APP_BUILD),
      expect: 'any',
      backoff: { initialMs: 500, maxMs: 5000 },
    });
    s.connect();
    setSession(s);
    return () => {
      s.close();
      setSession(null);
    };
  }, [env, intent.device, keyPair, orgId, ownUrl, peerId]);

  const finish = (accountId: string | null, pinSource: PinSource) => {
    if (!peerId) return;
    const existing = registry.get(intent.device) ?? registry.list().find((a) => a.peerId === peerId);
    const device = existing?.device ?? intent.device;
    const record: KnownAppliance = {
      device,
      orgId: existing?.orgId || orgId,
      name: existing?.name ?? intent.name ?? null,
      peerId,
      pinSource: existing?.pinSource ?? pinSource,
      enrolled: true,
      kitPending: false,
      ...(accountId ? { accountId } : existing?.accountId ? { accountId: existing.accountId } : {}),
      ...(existing?.purpose && { purpose: existing.purpose }),
      ...(existing?.accent && { accent: existing.accent }),
      ...(existing?.direct !== undefined && { direct: existing.direct }),
      ownAddress: ownUrl,
    };
    try {
      registry.put(record);
    } catch (err) {
      if (err instanceof PinConflictError) {
        setPinError(M.identity.changed);
        return;
      }
      throw err;
    }
    registry.setLastUsed(device);
    onEnrolled(device);
  };

  const back = { label: M.connection.back, onPress: onBack };

  if (pinError) {
    return (
      <Frame kicker={host} title={M.identity.changedTitle} back={back}>
        <ErrorLine text={pinError} />
        <Button label={M.connection.back} variant="secondary" size="lg" onPress={onBack} />
      </Frame>
    );
  }

  if (probeFailed) {
    return (
      <Frame
        kicker={host}
        title={P.unreachableTitle}
        sub={P.address.unreachable}
        back={back}
        hero={<DustyMoment pose="unplugged" />}
      >
        <Button label={P.tryAgain} size="lg" onPress={() => setAttempt((n) => n + 1)} />
      </Frame>
    );
  }

  if (!peerId || !session) {
    return (
      <Frame kicker={host} title={P.address.reaching} back={back}>
        <Loading />
      </Frame>
    );
  }

  if (way === 'screen') {
    return (
      <ScreenSignInSteps
        session={session}
        device={intent.device}
        appliancePeerId={peerId}
        clientPeerId={keyPair.peerId}
        endpoint={{ label: phoneLabel(rawLocale), platform: PHONE_PLATFORM }}
        onBack={onBack}
        onIn={(accountId) => finish(accountId, 'screen')}
        onAlready={() => finish(null, 'screen')}
      />
    );
  }

  if (way === 'recover') {
    const existing = registry.get(intent.device);
    return (
      <RecoverScreen
        device={intent.device}
        knownAccountId={existing?.accountId ?? null}
        pickKit={directKitPicker}
        onSubmit={async (input: KitInput) => {
          if (input.kit?.appliancePeerId && input.kit.appliancePeerId !== peerId) {
            return M.recover.otherWhombat;
          }
          try {
            const done = await sessionOps.recoveryEnroll(
              session,
              recoveryEnrollRequest({
                secretKeyHex: input.secretKeyHex,
                appliancePeerId: peerId,
                endpointPeerId: keyPair.peerId,
                accountId: input.accountId,
                endpoint: { label: phoneLabel(rawLocale), platform: PHONE_PLATFORM },
              }),
            );
            finish(done.accountId, 'kit');
            return null;
          } catch (err) {
            return M.recover.errors[recoveryErrorKey(err)];
          }
        }}
        onBack={onBack}
      />
    );
  }

  return (
    <PairScreen
      session={session}
      label={phoneLabel(rawLocale)}
      platform={PHONE_PLATFORM}
      fingerprint={pairingFingerprint(keyPair.peerId)}
      onApproved={(accountId) => finish(accountId, 'box')}
      onBack={onBack}
      onScreen={() => setWay('screen')}
      onRecover={() => setWay('recover')}
    />
  );
}
