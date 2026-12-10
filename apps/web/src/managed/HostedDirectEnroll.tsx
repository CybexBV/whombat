/**
 * Hosted direct-door enrollment for `app.whombat.com` (docs/decisions/unified-app.md): lets an owner or invited
 * member enroll this browser straight against a Whombat's own-address door (`wss://<name>.whombat.app/v1/direct`)
 * without requiring a Whombat Link billing account or email.
 *
 * Covers three entry paths:
 * 1. Handoff from a box's own page (`/?open=<host>#peer=<peerId>&name=<name>`): passkey, screen letters, pairing,
 *    or recovery key enrolls the browser into the active registry (`direct` or the signed-in Link account's).
 * 2. Member invite or device link (`/invite#…`, `/add-device#…`, or pasted on the account-free screen): carries the
 *    pinned PeerId, host and one-time secret in the hash fragment and enrolls directly over the door.
 * 3. Account-free sign-in from `SignInScreen`: paste an invite/device link or pick a Whombat from this browser's
 *    personal-passkey places list.
 */

import {
  type ApplianceRegistry,
  holdBackupKey,
  joinWithPersonalPasskey,
  type KnownAppliance,
  linkErrorText,
  ownAddressRoute,
  ownAddressText,
  PasskeyCancelled,
  PinConflictError,
  type PinSource,
  passkeyErrorOf,
  readLocalLink,
  recoveryEnrollRequest,
  recoveryErrorKey,
} from '@whombat/client/managed';
import { type ApplianceSession, createSecureSession, sessionOps } from '@whombat/client/session';
import { unifiedWords } from '@whombat/client/unified';
import { pairingFingerprint } from '@whombat/protocol/session';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { AuthLayout } from '../app/auth/AuthLayout';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import {
  COMMUNITY_TEXT,
  LINK_TEXT,
  OWN_ADDRESS_TEXT,
  PERSONAL_PASSKEY_TEXT,
} from '../i18n/clientWords/managed';
import { COPY } from '../i18n/managed';
import { useWebI18n } from '../i18n/provider';
import { type DirectEnvironment, WEB_CLIENT } from './connect';
import { InviteJoinScreen } from './InviteJoin';
import { type EndpointKey, browserLabel as label } from './keys';
import styles from './managed.module.css';
import { PASSKEYS } from './passkeyEnv';
import { PERSONAL_LIST } from './personalPasskey';
import { ConnectionGate, ErrorLine, Field, RecoverScreen, ScreenSignInScreen } from './screens';

export type HostedOpenIntent =
  | { kind: 'invite' | 'device'; host: string; peerId: string; secret: string }
  | { kind: 'open'; host: string; peerId: string }
  | { kind: 'open-need-pin'; host: string; way?: 'screen' | 'recover' };

function normalizeHost(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .toLowerCase();
  if (!trimmed) return null;
  return ownAddressRoute(`https://${trimmed}/`) ? trimmed : null;
}

/** Parses an invite link, device link, or `/?open=<host>#peer=<peerId>` handoff URL for hosted direct-door enrollment. */
export function parseHostedOpenIntent(
  pathname: string,
  search: string,
  hash: string,
): HostedOpenIntent | null {
  // 1. Invite or device link in path + fragment (`/invite#…` or `/add-device#…`).
  const link = readLocalLink(`https://app.whombat.com${pathname}${search}${hash}`);
  if (link) {
    const host = normalizeHost(link.own);
    if (host) {
      return {
        kind: link.kind,
        host,
        peerId: link.appliance,
        secret: link.secret,
      };
    }
  }
  // 2. Box handoff (`/?open=<host>#peer=<peerId>`): ignore untrusted name/device parameters and keep peer in fragment only.
  if (pathname !== '/') return null;
  const params = new URLSearchParams(search);
  const host = normalizeHost(params.get('open'));
  if (!host) return null;
  const hashParams = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  const rawPeer =
    hashParams.get('peer') ??
    PERSONAL_LIST.get()?.places.find((p) => normalizeHost(p.host) === host)?.appliance ??
    null;
  const peer = rawPeer?.trim() || null;
  if (!peer) return { kind: 'open-need-pin', host };
  return { kind: 'open', host, peerId: peer };
}

/**
 * Looks up an already-enrolled Whombat matching a handoff intent.
 * When the intent carries a pinned PeerId, matches strictly by PeerId so a rotated or swapped box at the
 * same hostname never opens a stale pin.
 */
export function findEnrolledForIntent(
  appliances: readonly KnownAppliance[],
  intent: HostedOpenIntent,
): KnownAppliance | null {
  if ('peerId' in intent) {
    return appliances.find((a) => a.enrolled && a.peerId === intent.peerId) ?? null;
  }
  return appliances.find((a) => a.enrolled && normalizeHost(a.ownAddress) === intent.host) ?? null;
}

/** Direct-door enrollment screen on `app.whombat.com` for an owner handoff, device link, or member invite. */
export function HostedDirectEnroll({
  env,
  keyPair,
  registry,
  intent,
  onEnrolled,
  onBack,
}: {
  env: DirectEnvironment;
  keyPair: EndpointKey;
  registry: ApplianceRegistry;
  intent: HostedOpenIntent;
  onEnrolled: (device: string) => void;
  onBack: () => void;
}) {
  if (intent.kind === 'open-need-pin') {
    return (
      <UnpinnedDoorEnroll
        env={env}
        keyPair={keyPair}
        registry={registry}
        host={intent.host}
        initialWay={intent.way ?? 'screen'}
        onEnrolled={onEnrolled}
        onBack={onBack}
      />
    );
  }

  return (
    <PinnedDoorEnroll
      env={env}
      keyPair={keyPair}
      registry={registry}
      intent={intent}
      onEnrolled={onEnrolled}
      onBack={onBack}
    />
  );
}

/**
 * Unpinned door enrollment inside `app.whombat.com` when the browser doesn't know this box's PeerId yet:
 * discovers the box's PeerId from `GET https://<host>/v1/direct` (CORS allowed for `app.whombat.com`) and requires
 * cryptographic proof via either the 6 letters on the box's screen (CPace) or a recovery kit before pinning.
 * Never bounces out to `<host>` unless the box itself cannot be reached directly.
 */
function UnpinnedDoorEnroll({
  env,
  keyPair,
  registry,
  host,
  initialWay,
  onEnrolled,
  onBack,
}: {
  env: DirectEnvironment;
  keyPair: EndpointKey;
  registry: ApplianceRegistry;
  host: string;
  initialWay: 'screen' | 'recover';
  onEnrolled: (device: string) => void;
  onBack: () => void;
}) {
  const { locale } = useWebI18n();
  const w = unifiedWords(locale);
  const [peerId, setPeerId] = useState<string | null>(null);
  const [probeError, setProbeError] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [session, setSession] = useState<ApplianceSession | null>(null);
  const [way, setWay] = useState<'screen' | 'recover'>(initialWay);
  const [linkedDeviceId, setLinkedDeviceId] = useState<string | null>(null);
  const [linkedName, setLinkedName] = useState<string | null>(null);
  const ownUrl = `https://${host}/`;

  useEffect(() => {
    let live = true;
    const loadLink = env.control?.linkAccount;
    if (loadLink) {
      void loadLink()
        .then((account) => {
          if (!live) return;
          const hit = account.boxes.find((b) => normalizeHost(b.host) === host);
          if (hit) {
            setLinkedDeviceId(hit.device);
            if (hit.name) setLinkedName(hit.name);
          }
        })
        .catch(() => {});
    }
    void fetch(`https://${host}/v1/direct`, { mode: 'cors', credentials: 'omit' })
      .then((res) => (res.ok ? (res.json() as Promise<{ appliance?: unknown }>) : null))
      .then((data) => {
        if (!live) return;
        if (typeof data?.appliance === 'string' && data.appliance.length > 0) {
          setPeerId(data.appliance);
          setProbeError(false);
        } else {
          setProbeError(true);
        }
      })
      .catch(() => {
        if (live) setProbeError(true);
      });
    return () => {
      live = false;
    };
  }, [env.control, host]);

  useEffect(() => {
    if (!peerId) return;
    const s = createSecureSession({
      connector: env.connector({
        orgId: '',
        device: peerId,
        peerId,
        channel: 'enroll',
        key: keyPair,
        ownAddress: () => ownUrl,
      }),
      client: WEB_CLIENT,
      expect: 'any',
    });
    s.connect();
    setSession(s);
    return () => s.close();
  }, [env, peerId, keyPair, ownUrl]);

  const finish = useCallback(
    (accountId: string | null, source: PinSource) => {
      if (!peerId) return;
      const existing = registry.list().find((a) => a.peerId === peerId);
      const deviceId = existing?.device ?? linkedDeviceId ?? peerId;
      const next: KnownAppliance = {
        device: deviceId,
        orgId: existing?.orgId ?? '',
        name: existing?.name ?? linkedName ?? host,
        peerId,
        pinSource: existing?.pinSource ?? source,
        enrolled: true,
        kitPending: false,
        ownAddress: ownUrl,
        ...(existing?.purpose !== undefined ? { purpose: existing.purpose } : {}),
        ...(existing?.accent !== undefined ? { accent: existing.accent } : {}),
        ...(accountId ? { accountId } : existing?.accountId ? { accountId: existing.accountId } : {}),
      };
      try {
        registry.put(next);
      } catch (err) {
        setPinError(err instanceof PinConflictError ? COPY.identity.changedTitle : COPY.claim.errors.failed);
        return;
      }
      window.history.replaceState(null, '', `/?box=${encodeURIComponent(next.device)}`);
      onEnrolled(next.device);
    },
    [peerId, registry, linkedDeviceId, linkedName, host, ownUrl, onEnrolled],
  );

  if (pinError) {
    return (
      <ConnectionGate
        title={linkedName ?? host}
        text={pinError}
        actions={
          <Button variant="primary" size="lg" onClick={onBack}>
            {COPY.connection.back}
          </Button>
        }
      />
    );
  }

  if (probeError) {
    const boxUrl = `https://${host}/`;
    return (
      <ConnectionGate
        title={linkedName ?? host}
        text={w.handoff.body}
        actions={
          <>
            <Button variant="primary" size="lg" onClick={() => window.location.assign(boxUrl)}>
              {w.handoff.stayDirect}
            </Button>
            <Button variant="link" onClick={onBack}>
              {COPY.connection.back}
            </Button>
          </>
        }
      />
    );
  }

  if (!peerId || !session) {
    return (
      <AuthLayout kicker={host} title={linkedName ?? host} sub={w.switcher.connecting} tip={COPY.signIn.tip}>
        <div className={styles.actions}>
          <Button variant="link" onClick={onBack}>
            {COPY.connection.back}
          </Button>
        </div>
      </AuthLayout>
    );
  }

  if (way === 'recover') {
    return (
      <RecoverScreen
        device={null}
        knownAccountId={null}
        onSubmit={async (input) => {
          if (input.kit?.appliancePeerId && input.kit.appliancePeerId !== peerId)
            return COPY.recover.otherWhombat;
          try {
            const done = await sessionOps.recoveryEnroll(
              session,
              recoveryEnrollRequest({
                secretKeyHex: input.secretKeyHex,
                appliancePeerId: peerId,
                endpointPeerId: keyPair.peerId,
                accountId: input.accountId,
                endpoint: { label: label(), platform: 'web' },
              }),
            );
            finish(done.accountId, 'kit');
            return null;
          } catch (err) {
            return COPY.recover.errors[recoveryErrorKey(err)];
          }
        }}
        onBack={() => setWay('screen')}
      />
    );
  }

  return (
    <ScreenSignInScreen
      deps={{
        session,
        device: null,
        appliancePeerId: peerId,
        clientPeerId: keyPair.peerId,
        endpoint: { label: label(), platform: 'web' },
      }}
      onDone={(step) => finish(step.kind === 'enrolled' ? step.output.accountId : null, 'screen')}
      onBack={onBack}
    />
  );
}

function PinnedDoorEnroll({
  env,
  keyPair,
  registry,
  intent,
  onEnrolled,
  onBack,
}: {
  env: DirectEnvironment;
  keyPair: EndpointKey;
  registry: ApplianceRegistry;
  intent: Exclude<HostedOpenIntent, { kind: 'open-need-pin' }>;
  onEnrolled: (device: string) => void;
  onBack: () => void;
}) {
  const { locale } = useWebI18n();
  const w = unifiedWords(locale);
  const [session, setSession] = useState<ApplianceSession | null>(null);
  const [way, setWay] = useState<'passkey' | 'screen' | 'recover'>('passkey');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [linkedDeviceId, setLinkedDeviceId] = useState<string | null>(null);
  const [notInAccount, setNotInAccount] = useState(false);

  const ownUrl = `https://${intent.host}/`;
  // Reuse any existing local record already pinned to this exact PeerId so re-enrollment doesn't create duplicates.
  const existingByPeer = registry.list().find((a) => a.peerId === intent.peerId);
  const deviceId = existingByPeer?.device ?? linkedDeviceId ?? intent.peerId;

  // When signed in to a Link account, check Control's linked boxes to adopt its real device ID (for Web Push `from`
  // routing) and warn clearly if this handoff link points at a Whombat not linked to the signed-in account.
  useEffect(() => {
    const loadLink = env.control?.linkAccount;
    if (!loadLink) return;
    let live = true;
    void loadLink()
      .then((account) => {
        if (!live) return;
        const hit = account.boxes.find((b) => normalizeHost(b.host) === intent.host);
        if (hit?.device) {
          setLinkedDeviceId(hit.device);
          setNotInAccount(false);
        } else {
          setNotInAccount(true);
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [env.control, intent.host]);

  useEffect(() => {
    const s = createSecureSession({
      connector: env.connector({
        orgId: '',
        device: intent.peerId,
        peerId: intent.peerId,
        channel: 'enroll',
        key: keyPair,
        ownAddress: () => ownUrl,
      }),
      client: WEB_CLIENT,
      expect: 'any',
    });
    s.connect();
    setSession(s);
    return () => s.close();
  }, [env, intent.peerId, keyPair, ownUrl]);

  const finish = useCallback(
    (accountId: string | null, source: PinSource = 'box') => {
      const existing = registry.list().find((a) => a.peerId === intent.peerId) ?? registry.get(deviceId);
      const next: KnownAppliance = {
        device: existing?.device ?? deviceId,
        orgId: existing?.orgId ?? '',
        name: existing?.name ?? intent.host,
        peerId: intent.peerId,
        pinSource: existing?.pinSource ?? source,
        enrolled: true,
        kitPending: false,
        ownAddress: ownUrl,
        ...(existing?.purpose !== undefined ? { purpose: existing.purpose } : {}),
        ...(existing?.accent !== undefined ? { accent: existing.accent } : {}),
        ...(accountId ? { accountId } : existing?.accountId ? { accountId: existing.accountId } : {}),
      };
      try {
        registry.put(next);
      } catch (err) {
        setError(err instanceof PinConflictError ? COPY.identity.changedTitle : COPY.claim.errors.failed);
        setBusy(false);
        return;
      }
      window.history.replaceState(null, '', `/?box=${encodeURIComponent(next.device)}`);
      onEnrolled(next.device);
    },
    [registry, deviceId, intent.host, intent.peerId, ownUrl, onEnrolled],
  );

  if (!session) return null;

  if (intent.kind === 'invite') {
    return (
      <InviteJoinScreen
        session={session}
        secret={intent.secret}
        onEnrolled={(id) => finish(id, 'add-link')}
        onBack={onBack}
      />
    );
  }

  if (intent.kind === 'device') {
    const t = LINK_TEXT.device;
    const submitLink = async (e: FormEvent) => {
      e.preventDefault();
      setBusy(true);
      setError(null);
      try {
        const done = await sessionOps.linkAccept(session, {
          secret: intent.secret,
          endpoint: { label: label(), platform: 'web' },
        });
        finish(done.accountId, 'add-link');
      } catch (err) {
        setError(linkErrorText(err));
        setBusy(false);
      }
    };
    return (
      <AuthLayout
        kicker={COMMUNITY_TEXT.welcome.kicker}
        title={t.title}
        sub={t.sub}
        tip={OWN_ADDRESS_TEXT.onlyContinue(ownAddressText(intent.host))}
      >
        <form className={styles.form} onSubmit={(e) => void submitLink(e)}>
          <ErrorLine text={error} />
          <div className={styles.actions}>
            <Button variant="primary" size="lg" type="submit" disabled={busy}>
              {busy ? t.joining : t.join}
            </Button>
            <Button variant="link" onClick={onBack}>
              {COPY.connection.back}
            </Button>
          </div>
        </form>
      </AuthLayout>
    );
  }

  if (way === 'screen') {
    return (
      <ScreenSignInScreen
        deps={{
          session,
          device: null,
          appliancePeerId: intent.peerId,
          clientPeerId: keyPair.peerId,
          endpoint: { label: label(), platform: 'web' },
        }}
        onDone={(step) => finish(step.kind === 'enrolled' ? step.output.accountId : null, 'screen')}
        onBack={() => setWay('passkey')}
      />
    );
  }

  if (way === 'recover') {
    return (
      <RecoverScreen
        device={null}
        knownAccountId={null}
        onSubmit={async (input) => {
          if (input.kit?.appliancePeerId && input.kit.appliancePeerId !== intent.peerId)
            return COPY.recover.otherWhombat;
          try {
            const done = await sessionOps.recoveryEnroll(
              session,
              recoveryEnrollRequest({
                secretKeyHex: input.secretKeyHex,
                appliancePeerId: intent.peerId,
                endpointPeerId: keyPair.peerId,
                accountId: input.accountId,
                endpoint: { label: label(), platform: 'web' },
              }),
            );
            finish(done.accountId, 'kit');
            return null;
          } catch (err) {
            return COPY.recover.errors[recoveryErrorKey(err)];
          }
        }}
        onBack={() => setWay('passkey')}
      />
    );
  }

  const runPasskey = async () => {
    setBusy(true);
    setError(null);
    try {
      const done = await joinWithPersonalPasskey({
        session,
        platform: PASSKEYS,
        endpointPeerId: keyPair.peerId,
        endpoint: { label: label(), platform: 'web' },
        appliance: intent.peerId,
        // On app.whombat.com we can only ask for the app.whombat.com personal passkey, never a box-host passkey.
        fallback: false,
      });
      if (done.backupKey) holdBackupKey(deviceId, done.backupKey);
      finish(done.enrolled.accountId, 'passkey');
    } catch (err) {
      if (!(err instanceof PasskeyCancelled)) {
        const words = PERSONAL_PASSKEY_TEXT.signIn;
        setError(passkeyErrorOf(err) === 'unsupported' ? words.none : words.failed);
      }
      setBusy(false);
    }
  };

  const t = OWN_ADDRESS_TEXT.join;
  const P = PERSONAL_PASSKEY_TEXT.signIn;
  const unfamiliar = !existingByPeer;
  return (
    <AuthLayout
      kicker={intent.host}
      title={existingByPeer?.name ?? w.handoff.unfamiliarTitle}
      sub={
        unfamiliar
          ? w.handoff.unfamiliarBody(intent.host, pairingFingerprint(intent.peerId))
          : COMMUNITY_TEXT.welcome.sub
      }
      tip={notInAccount ? w.handoff.notInAccount : COMMUNITY_TEXT.welcome.tip}
    >
      <div className={styles.form}>
        <ErrorLine text={error} />
        <div className={styles.actions}>
          <Button variant="primary" size="lg" disabled={busy} onClick={() => void runPasskey()}>
            {busy ? t.signingIn : P.use}
          </Button>
          <Button variant="link" onClick={() => setWay('screen')}>
            {COPY.screen.use}
          </Button>
          <Button variant="link" onClick={() => setWay('recover')}>
            {COPY.recover.entry}
          </Button>
          <Button variant="link" onClick={onBack}>
            {COPY.connection.back}
          </Button>
        </div>
      </div>
    </AuthLayout>
  );
}

/**
 * Account-free entry on `app.whombat.com` for invited members and passkey owners without a Link billing account:
 * paste an invite or device link, or pick a previously linked Whombat from this browser's personal-passkey places.
 */
export function AccountFreeEntryScreen({
  onIntent,
  onBack,
  onSignIn,
}: {
  onIntent: (intent: HostedOpenIntent) => void;
  onBack: () => void;
  onSignIn?: () => void;
}) {
  const { locale } = useWebI18n();
  const w = unifiedWords(locale);
  const [linkInput, setLinkInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const places = PERSONAL_LIST.get()?.places ?? [];

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const raw = linkInput.trim();
    if (!raw) return;
    const parsedLink = readLocalLink(raw);
    if (parsedLink) {
      const host = normalizeHost(parsedLink.own);
      if (host) {
        setError(null);
        onIntent({
          kind: parsedLink.kind,
          host,
          peerId: parsedLink.appliance,
          secret: parsedLink.secret,
        });
        return;
      }
    }
    try {
      const u = new URL(raw);
      const fromUrl = parseHostedOpenIntent(u.pathname, u.search, u.hash);
      if (fromUrl) {
        setError(null);
        onIntent(fromUrl);
        return;
      }
    } catch {
      // Not a URL; fall through to error below.
    }
    setError(LINK_TEXT.errors.invalid);
  };

  return (
    <AuthLayout
      kicker={w.signIn.title}
      title={w.signIn.noAccount}
      sub={w.signIn.subtitle}
      tip={w.signIn.memberHint}
    >
      <form className={styles.form} onSubmit={submit}>
        <Field label={LINK_TEXT.device.title} hint={w.signIn.memberHint}>
          {(id) => (
            <Input
              id={id}
              size="lg"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://home.whombat.app/invite#…"
              value={linkInput}
              onChange={(e) => {
                setLinkInput(e.target.value);
                setError(null);
              }}
              autoFocus
            />
          )}
        </Field>
        <ErrorLine text={error} />
        <div className={styles.actions}>
          <Button variant="primary" size="lg" type="submit" disabled={!linkInput.trim()}>
            {w.signIn.passkeyButton}
          </Button>
          {onSignIn && (
            <Button variant="secondary" size="lg" onClick={onSignIn}>
              {w.signIn.signInAccount}
            </Button>
          )}
          <Button variant="link" onClick={onBack}>
            {COPY.connection.back}
          </Button>
        </div>
      </form>
      {places.length > 0 && (
        <ul className={styles.card}>
          {places.map((p) => {
            const host = normalizeHost(p.host);
            if (!host) return null;
            return (
              <li key={p.appliance} className={styles.row}>
                <div className={styles.rowMain}>
                  <span className={styles.rowTitle}>{host}</span>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onIntent({ kind: 'open', host, peerId: p.appliance })}
                >
                  {w.handoff.open}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </AuthLayout>
  );
}
