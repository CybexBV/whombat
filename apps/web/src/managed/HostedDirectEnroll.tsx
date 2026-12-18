/**
 * Hosted enrollment for `app.whombat.com` (docs/decisions/unified-app.md): lets an owner or invited member enroll this
 * browser straight against a Whombat, through the relay by its PeerId (the open route, open-route.md) or its own-address
 * door (`wss://<name>.whombat.app/v1/direct`), without requiring a Whombat Link billing account or email.
 *
 * Covers three entry paths:
 * 1. Handoff from a box's own page (`/?open=<host>#peer=<peerId>&name=<name>`): passkey, screen letters, pairing,
 *    or recovery key enrolls the browser into the active registry (`direct` or the signed-in Link account's).
 * 2. Member invite or device link (`/join#…`, `/add-device#…`, or pasted on the account-free screen): carries the
 *    pinned PeerId, one-time secret and the box's ways (its own address when it has one) in the hash fragment, and
 *    enrolls by the PeerId.
 * 3. Account-free sign-in from `SignInScreen`: paste an invite/device link or pick a Whombat from this browser's
 *    personal-passkey places list.
 */

import {
  type ApplianceRegistry,
  holdBackupKey,
  joinWithPersonalPasskey,
  type KnownAppliance,
  linkErrorText,
  linkedBoxIdentity,
  linkedBoxOf,
  PasskeyCancelled,
  PinConflictError,
  type PinSource,
  passkeyErrorOf,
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
import { liveT } from '../i18n/live';
import { COPY } from '../i18n/managed';
import { useWebI18n } from '../i18n/provider';
import { type DirectEnvironment, WEB_CLIENT } from './connect';
import {
  findEnrolledForIntent,
  type HostedOpenIntent,
  linkIntentOf,
  normalizeHost,
  parseHostedOpenIntent,
} from './hostedOpenIntent';
import { InviteJoinScreen } from './InviteJoin';
import { type EndpointKey, browserLabel as label } from './keys';
import styles from './managed.module.css';
import { PASSKEYS } from './passkeyEnv';
import { PERSONAL_LIST } from './personalPasskey';
import { ConnectionGate, ErrorLine, Field, RecoverScreen, ScreenSignInScreen } from './screens';

export { findEnrolledForIntent, type HostedOpenIntent, parseHostedOpenIntent };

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
 * Unpinned enrollment inside `app.whombat.com` when the browser doesn't know this box's PeerId yet: takes it from
 * control's linked box (`LinkedBox.peerId`), or for an older control from `GET https://<host>/v1/direct` (CORS allowed
 * for `app.whombat.com`), and requires cryptographic proof via either the 6 letters on the box's screen (CPace) or a
 * recovery kit before pinning. Never bounces out to `<host>` unless the box itself cannot be reached.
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
    const control = env.control;
    void (async () => {
      const account = control?.linkAccount ? await control.linkAccount().catch(() => null) : null;
      if (!live) return;
      const hit = linkedBoxOf(account, { host });
      if (hit) {
        setLinkedDeviceId(hit.device);
        if (hit.name) setLinkedName(hit.name);
      }
      // Control's PeerId for a box the account linked; the box's own address says it for an older control.
      const found = await linkedBoxIdentity({ host, account });
      if (!live) return;
      setPeerId(found?.peerId ?? null);
      setProbeError(!found);
    })();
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
    // `?direct=1`: the box's page stays there instead of sending the browser back here (its “open in the app” page).
    const boxUrl = `https://${host}/?direct=1`;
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

  const ownUrl = intent.host ? `https://${intent.host}/` : null;
  const direct = intent.kind === 'open' ? undefined : intent.direct;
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
        const hit = linkedBoxOf(account, { peerId: intent.peerId, host: intent.host });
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
  }, [env.control, intent.host, intent.peerId]);

  // Through the relay by the PeerId first, the link's ways and the box's own address beside it.
  useEffect(() => {
    const s = createSecureSession({
      connector: env.connector({
        orgId: '',
        device: intent.peerId,
        peerId: intent.peerId,
        channel: 'enroll',
        key: keyPair,
        ownAddress: () => ownUrl,
        ...(direct && { direct: () => direct }),
      }),
      client: WEB_CLIENT,
      expect: 'any',
    });
    s.connect();
    setSession(s);
    return () => s.close();
  }, [env, intent.peerId, keyPair, ownUrl, direct]);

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
        ...(ownUrl
          ? { ownAddress: ownUrl }
          : existing?.ownAddress
            ? { ownAddress: existing.ownAddress }
            : {}),
        ...(existing?.direct ? { direct: existing.direct } : direct ? { direct } : {}),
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
    [registry, deviceId, intent.host, intent.peerId, ownUrl, direct, onEnrolled],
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
        // The link opened here, never at the box's address: what keeps it safe is that the person made it themselves.
        tip={liveT('box.deviceLinkTip')}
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

  // A link (invite, device) took its own screen above: what is left opens a Whombat this person has.
  if (intent.kind !== 'open') return null;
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
    // Any invite or device link, opened by the PeerId it names (with its own address and ways beside it).
    const parsedLink = linkIntentOf(raw);
    if (parsedLink) {
      setError(null);
      onIntent(parsedLink);
      return;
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
              placeholder="https://app.whombat.com/join#…"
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
