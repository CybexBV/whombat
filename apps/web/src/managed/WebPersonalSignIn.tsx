/**
 * Unified one-touch personal passkey sign-in on `app.whombat.com`: opens every Whombat on the owner-signed list over
 * its direct door, saves opened boxes into this browser's registry (holding each backup key from the touch's PRF),
 * and shows a calm per-Whombat status screen when any box is offline, lacks Whombat Link, or needs an older-box touch.
 * The list's Home boxes open with the same touch; they are not Whombats, so they go into this browser's own Home list
 * (the client keeps them there), never into the Whombats' registry.
 */
import {
  type ApplianceRegistry,
  type ControlApi,
  holdBackupKey,
  type KnownAppliance,
  type LinkedBox,
  PASSKEY_PREPARED_MS,
  type PersonalSignIn,
  type PersonalSignInOutcome,
  PinConflictError,
  type PreparedPersonalSignIn,
  personalPasskeyOpenedWords,
  preparePersonalSignIn,
  signInWithPersonalPasskey,
} from '@whombat/client/managed/boot';
import { type ApplianceSession, ConnectError, createSecureSession } from '@whombat/client/session/boot';
import { unifiedWords } from '@whombat/client/unified/boot';
import {
  type AppProduct,
  HOSTED_APP_RP_ID,
  PERSONAL_PASSKEY_RP_ID,
  personalPasskeyRpIdFor,
} from '@whombat/protocol/session';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AuthLayout } from '../app/auth/AuthLayout';
import { Button } from '../components/Button';
import { StatusDot } from '../components/StatusDot';
import { HOME_KEY_SLOT, peekWebOwnHomeBoxes } from '../features/homeBoxApp/ownHomesPeek';
import { COPY } from '../i18n/managed';
import { useWebI18n } from '../i18n/provider';
import { type ConnectTarget, type ManagedEnvironment, WEB_CLIENT } from './connect';
import type { HostedOpenIntent } from './hostedOpenIntent';
import { browserLabel, type EndpointKey, loadOrCreateEndpointKey } from './keys';
import { webStartPath } from './lastBox';
import { lazyWebHomePersonalSignIn } from './lazyHomePasskey';
import styles from './managed.module.css';
import { PASSKEYS } from './passkeyEnv';
import { PERSONAL_LIST } from './personalPasskeyStore';

const PERSONAL_OPEN_DEADLINE_MS = 15_000;

/** An enrollment-channel session for claim, pairing, recovery and passkey sign-in. */
export function enrollSession(
  env: ManagedEnvironment,
  target: Omit<ConnectTarget, 'channel'>,
): ApplianceSession {
  return createSecureSession({
    connector: env.connector({ ...target, channel: 'enroll' }),
    client: WEB_CLIENT,
    expect: 'any',
    backoff: { initialMs: 500, maxMs: 5000 },
  });
}

/** Opens an enrollment session and waits until its handshake is done (the pinned PeerId answered). */
export function openEnrollSession(
  env: ManagedEnvironment,
  target: Omit<ConnectTarget, 'channel'>,
  deadlineMs?: number,
): Promise<ApplianceSession> {
  const session = enrollSession(env, target);
  return new Promise<ApplianceSession>((resolve, reject) => {
    const timer =
      deadlineMs !== undefined
        ? setTimeout(() => {
            off();
            session.close();
            reject(new ConnectError('offline'));
          }, deadlineMs)
        : null;
    const clear = () => {
      if (timer) clearTimeout(timer);
    };
    const off = session.onState((s) => {
      if (s.status === 'open') {
        clear();
        off();
        resolve(session);
      } else if (s.status === 'closed' || (s.status === 'reconnecting' && s.attempt >= 2)) {
        clear();
        off();
        session.close();
        reject(new ConnectError(s.reason));
      }
    });
    session.connect();
  });
}

function ownAddressUrlOf(host: string | null | undefined): string | null {
  const h = host?.trim().toLowerCase();
  return h && personalPasskeyRpIdFor(h) === PERSONAL_PASSKEY_RP_ID ? `https://${h}/` : null;
}

function hostOfUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return (
      url
        .trim()
        .replace(/^https?:\/\//i, '')
        .replace(/\/.*$/, '')
        .toLowerCase() || null
    );
  }
}

/**
 * Opens an enrollment session straight to one Whombat from a personal-passkey list (`ownAddress` from control's
 * hint, else this browser's stored record), pinned to the list's PeerId. Returns `null` when already enrolled.
 */
export async function openWebPersonalEnroll(
  env: ManagedEnvironment,
  keyPair: EndpointKey,
  registry: ApplianceRegistry,
  target: { appliance: string; host: string | null },
): Promise<ApplianceSession | null> {
  const existing =
    registry.list().find((a) => a.peerId === target.appliance) ?? registry.get(target.appliance);
  if (existing?.enrolled && existing.peerId === target.appliance) return null;
  // The open route by the list's PeerId is always tried; the own address and kept ways beside it.
  const own = ownAddressUrlOf(target.host) ?? existing?.ownAddress ?? null;
  const direct = existing?.direct ?? null;
  return openEnrollSession(
    env,
    {
      orgId: '',
      device: existing?.device ?? target.appliance,
      peerId: target.appliance,
      key: keyPair,
      ...(own && { ownAddress: () => own }),
      ...(direct && { direct: () => direct }),
    },
    PERSONAL_OPEN_DEADLINE_MS,
  );
}

/**
 * Persists every opened Whombat from a personal-passkey sign-in into `registry`, reconciles Control's device ID when
 * `linkBoxes` are known, saves the signed list in `PERSONAL_LIST`, and holds each Whombat's backup key from PRF. Home
 * boxes it opened (`homes`, their PeerIds) are kept in this browser's own Home list already, never in the registry.
 */
export function keepWebPersonalSignedIn(
  registry: ApplianceRegistry,
  result: PersonalSignIn,
  linkBoxes?: readonly LinkedBox[],
): { opened: string[]; homes: string[]; open: string | null; needsResult: boolean } {
  PERSONAL_LIST.put(result.list);
  const opened: string[] = [];
  const homes: string[] = [];
  for (const outcome of result.outcomes) {
    if (outcome.kind !== 'open') continue;
    if (outcome.homeBox) {
      homes.push(outcome.appliance);
      continue;
    }
    const existing =
      registry.list().find((a) => a.peerId === outcome.appliance) ?? registry.get(outcome.appliance);
    const own = ownAddressUrlOf(outcome.host) ?? existing?.ownAddress ?? null;
    const host = outcome.host?.toLowerCase() ?? hostOfUrl(own);
    const linked = host ? linkBoxes?.find((b) => b.host?.toLowerCase() === host) : undefined;
    const device = existing?.device ?? linked?.device ?? outcome.appliance;
    const accountId = outcome.enrolled?.accountId ?? existing?.accountId;
    const record: KnownAppliance = {
      device,
      orgId: existing?.orgId ?? '',
      name: existing?.name ?? linked?.name ?? null,
      peerId: outcome.appliance,
      pinSource: existing?.pinSource ?? 'passkey',
      enrolled: true,
      kitPending: false,
      ...(accountId && { accountId }),
      ...(existing?.purpose && { purpose: existing.purpose }),
      ...(existing?.accent && { accent: existing.accent }),
      ...(existing?.direct !== undefined && { direct: existing.direct }),
      ...(own && { ownAddress: own }),
    };
    try {
      registry.put(record);
      opened.push(device);
      if (outcome.backupKey) holdBackupKey(device, outcome.backupKey);
    } catch (error) {
      if (!(error instanceof PinConflictError)) throw error;
    }
  }
  const last = registry.lastUsed();
  const open = last && opened.includes(last) ? last : (opened[0] ?? null);
  if (open) registry.setLastUsed(open);
  const needsResult = result.outcomes.length === 0 || result.outcomes.some((o) => o.kind !== 'open');
  return { opened, homes, open, needsResult };
}

/**
 * Pre-fetches discoverable `app.whombat.com` sign-in options while an unlock button is shown, so clicking it calls
 * `navigator.credentials.get` synchronously inside the click gesture (matching `SignInScreen`).
 */
export function usePreparedPersonalSignIn(
  control: Pick<ControlApi, 'personalPasskeyOptions'> | null | undefined,
  endpoint: string | null | undefined,
  active: boolean,
): { take(): PreparedPersonalSignIn | null; refresh(): void } {
  const readyRef = useRef<{ ready: PreparedPersonalSignIn; at: number } | null>(null);
  const seqRef = useRef(0);

  const load = useCallback(() => {
    if (!active || !control?.personalPasskeyOptions || !endpoint) {
      readyRef.current = null;
      return;
    }
    const seq = ++seqRef.current;
    void preparePersonalSignIn(control, endpoint, HOSTED_APP_RP_ID)
      .then((ready) => {
        if (seqRef.current === seq) readyRef.current = { ready, at: Date.now() };
      })
      .catch(() => {
        if (seqRef.current === seq) readyRef.current = null;
      });
  }, [active, control, endpoint]);

  useEffect(() => {
    load();
    return () => {
      seqRef.current += 1;
      readyRef.current = null;
    };
  }, [load]);

  const take = useCallback((): PreparedPersonalSignIn | null => {
    const cur = readyRef.current;
    readyRef.current = null;
    if (!cur || !endpoint) return null;
    if (cur.ready.endpoint !== endpoint || Date.now() - cur.at >= PASSKEY_PREPARED_MS) return null;
    return cur.ready;
  }, [endpoint]);

  return useMemo(() => ({ take, refresh: load }), [take, load]);
}

/**
 * Which boxes of your passkey's list a sign-in opens (`@whombat/client/managed` `PersonalSignInScope`): Whombat Home's
 * pages open homes only. Left out, the combined site opens every box of the list, as it always has.
 */
export interface WebPersonalScope {
  app: AppProduct;
  /** Boxes of the other product the person approved for one integration just now, by PeerId. */
  integration?: readonly string[];
  /** Only these boxes open (connecting the assistant a person picked for a home opens just that Whombat). */
  only?: readonly string[];
}

/** This browser's own key for Home, loaded while `active`; null until it is there (or where it can't be made). */
export function useWebHomeKey(active: boolean): EndpointKey | null {
  const [key, setKey] = useState<EndpointKey | null>(null);
  useEffect(() => {
    if (!active) return;
    let live = true;
    loadOrCreateEndpointKey({ slot: HOME_KEY_SLOT }).then(
      (k) => live && setKey((prev) => (prev?.peerId === k.peerId ? prev : k)),
      () => live && setKey(null),
    );
    return () => {
      live = false;
    };
  }, [active]);
  return key;
}

/** Runs `signInWithPersonalPasskey` under `app.whombat.com` from `HomeFlow` or invited-member unlock. */
export async function openAllWithPersonalPasskey(input: {
  env: ManagedEnvironment;
  keyPair: EndpointKey;
  registry: ApplianceRegistry;
  linkBoxes?: readonly LinkedBox[];
  /** Pre-fetched discoverable options so `navigator.credentials.get` fires inside the user's click gesture. */
  prepared?: PreparedPersonalSignIn | null;
  /** Optional `app.whombat.com` credential id filter (omitted for discoverable sign-in so password managers intercept). */
  allowCredentialIds?: readonly string[];
  /** The product signing in; left out on the combined site's own sign-in. */
  scope?: WebPersonalScope;
  /** This browser's Home key: with Home's scope the touch names it, and each home is opened with it. */
  homeKey?: EndpointKey;
}): Promise<{ result: PersonalSignIn; kept: ReturnType<typeof keepWebPersonalSignedIn> }> {
  const homeScoped = input.scope?.app === 'home' && input.homeKey;
  const touchKey = homeScoped && input.homeKey ? input.homeKey : input.keyPair;
  const deps = {
    control: input.env.control,
    platform: PASSKEYS,
    endpoint: { peerId: touchKey.peerId, label: browserLabel(), platform: 'web' as const },
    openEnroll: (target: { appliance: string; host: string | null }) =>
      openWebPersonalEnroll(input.env, input.keyPair, input.registry, target),
    home: lazyWebHomePersonalSignIn(touchKey.identity),
    // The sign-in tells the list's boxes apart by what this browser was let in to itself.
    whombats: input.registry.list().map((a) => a.peerId),
    ...(input.scope && { scope: input.scope }),
  };
  const result = await signInWithPersonalPasskey(deps, {
    rpId: HOSTED_APP_RP_ID,
    ...(input.prepared ? { prepared: input.prepared } : {}),
    ...(input.allowCredentialIds && input.allowCredentialIds.length > 0
      ? { allowCredentialIds: input.allowCredentialIds }
      : {}),
  });
  const kept = keepWebPersonalSignedIn(input.registry, result, input.linkBoxes);
  return { result, kept };
}

function outcomeStatusText(outcome: PersonalSignInOutcome, locale?: string | null): string {
  const w = unifiedWords(locale).signIn;
  if (outcome.kind === 'open') return w.personalStateOpen;
  if (outcome.needsBoxTouch) return w.personalStateOlderBox;
  if (outcome.noHost) return w.personalStateNoHost;
  if (outcome.kind === 'offline') return w.personalStateOffline;
  if (outcome.kind === 'refused') return w.personalStateRefused;
  return w.personalStateFailed;
}

function outcomeTone(outcome: PersonalSignInOutcome): 'ok' | 'warn' | 'mut' {
  if (outcome.kind === 'open') return 'ok';
  if (outcome.needsBoxTouch || outcome.kind === 'refused') return 'warn';
  return 'mut';
}

export function WebPersonalResultScreen({
  result,
  openedCount,
  nameOf,
  onContinue,
  onTryAgain,
  onOtherWay,
  onSignInBox,
}: {
  result: PersonalSignIn;
  openedCount: number;
  nameOf: (appliance: string) => string | null | undefined;
  onContinue: (() => void) | null;
  onTryAgain: () => void;
  onOtherWay: () => void;
  onSignInBox?: (intent: HostedOpenIntent) => void;
}) {
  const { locale } = useWebI18n();
  const w = unifiedWords(locale).signIn;
  const opened = result.outcomes.some((o) => o.kind === 'open');
  const title = openedCount > 0 || opened ? w.personalDoneTitle : w.personalNoneTitle;
  const sub =
    openedCount > 0 || opened ? personalPasskeyOpenedWords(result.outcomes, locale) : w.personalNoneText;
  return (
    <AuthLayout kicker={COPY.signIn.kicker} title={title} sub={sub} tip={COPY.signIn.tip}>
      <ul className={styles.card} data-testid="personal-passkey-results">
        {result.outcomes.map((o) => {
          // A home that didn't answer is named as a home, never by its address.
          const name =
            (o.kind === 'open' && o.homeBox ? o.homeName : null) ||
            nameOf(o.appliance) ||
            (o.homeBox ? w.unnamedHome : o.host || w.unnamedWhombat);
          const text = outcomeStatusText(o, locale);
          const canSignInDirectly = o.kind !== 'open' && o.needsBoxTouch && o.host && onSignInBox;
          return (
            <li
              key={o.appliance}
              className={styles.row}
              data-outcome={o.kind}
              data-homebox={o.homeBox ? '' : undefined}
            >
              <div className={styles.rowMain}>
                <span className={styles.rowTitle}>{name}</span>
                <span className={styles.rowMeta}>
                  <StatusDot tone={outcomeTone(o)} size={8} label={text} /> {text}
                </span>
              </div>
              {canSignInDirectly ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    onSignInBox({
                      kind: 'open',
                      host: o.host as string,
                      peerId: o.appliance,
                    })
                  }
                >
                  {w.personalSignInHere}
                </Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      <div className={styles.actions}>
        {onContinue ? (
          <Button variant="primary" size="lg" onClick={onContinue}>
            {w.personalContinue}
          </Button>
        ) : null}
        <Button variant={onContinue ? 'secondary' : 'primary'} size="lg" onClick={onTryAgain}>
          {w.personalTryAgain}
        </Button>
        <Button variant="link" onClick={onOtherWay}>
          {w.personalOtherWay}
        </Button>
      </div>
    </AuthLayout>
  );
}

/** A box's name as this browser knows it: a Whombat's from the registry, a Home box's from its own Home list. */
export function nameOfBox(registry: ApplianceRegistry, peer: string): string | null {
  return (
    registry.list().find((a) => a.peerId === peer)?.name ??
    peekWebOwnHomeBoxes().find((b) => b.box === peer)?.name ??
    null
  );
}

export function renderPersonalResult({
  registry,
  result,
  openedCount,
  continueTo,
  navigate,
  onClear,
  onRetry,
  onSignInBox,
}: {
  registry: ApplianceRegistry;
  result: PersonalSignIn;
  openedCount: number;
  continueTo?: string | null;
  navigate: (to: string) => void;
  onClear: () => void;
  onRetry: () => void;
  onSignInBox: (intent: HostedOpenIntent) => void;
}) {
  const target =
    continueTo !== undefined ? continueTo : openedCount > 0 ? (openedCount >= 2 ? '/all' : '/') : null;
  return (
    <WebPersonalResultScreen
      result={result}
      openedCount={openedCount}
      nameOf={(peer) => nameOfBox(registry, peer)}
      onContinue={
        target
          ? () => {
              onClear();
              navigate(webStartPath(registry));
            }
          : null
      }
      onTryAgain={onRetry}
      onOtherWay={onClear}
      onSignInBox={(intent) => {
        onClear();
        onSignInBox(intent);
      }}
    />
  );
}
