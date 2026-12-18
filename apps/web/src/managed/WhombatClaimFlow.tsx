/**
 * In-tab claim + single-passkey setup for a new regular Whombat inside `app.whombat.com/add`:
 * mirrors `HomeBoxClaimFlow.tsx` so claiming a newly linked Whombat never redirects out to `<name>.whombat.app`.
 *
 * 1. Takes the box's PeerId from control's linked box (`LinkedBox.peerId`); only an older control that leaves it out
 *    makes it ask `GET https://<host>/v1/direct` (CORS allowed for `app.whombat.com`) instead (open-route.md ORT-10).
 *    With the PeerId the box's own address isn't needed at all: without one, the claim goes by the open route alone.
 * 2. Runs CPace `runLocalClaim` with the letters on its screen + account name/email, over the relay by that PeerId (the
 *    open route) or the box's door `wss://<host>/v1/direct`, the claim link's secret in the session's hello either way.
 * 3. Links (or creates on first box) the single `app.whombat.com` passkey and saves the account's `yourKey` hint.
 * 4. Opens the new Whombat straight inside `app.whombat.com`.
 */
import {
  type ApplianceRegistry,
  type ControlSession,
  type KnownAppliance,
  linkedBoxIdentity,
  localClaimAccountProblem,
  localClaimLettersReady,
  localClaimNext,
  runLocalClaim,
  type YourKeyHint,
} from '@whombat/client/managed';
import { type ApplianceSession, createSecureSession } from '@whombat/client/session';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { AuthLayout, type AuthStep } from '../app/auth/AuthLayout';
import { Button, ButtonLink } from '../components/Button';
import { Input } from '../components/Input';
import {
  BOX_SETUP_TEXT,
  COMMUNITY_TEXT,
  OWN_ADDRESS_TEXT,
  PERSONAL_PASSKEY_TEXT,
  WHOMBAT_LINK_TEXT as T,
} from '../i18n/clientWords/managed';
import { claimantLocale } from '../i18n/locale';
import { useWebLocaleControl } from '../i18n/provider';
import { type ManagedEnvironment, WEB_CLIENT } from './connect';
import { type EndpointKey, browserLabel as label } from './keys';
import { LettersInput } from './LettersInput';
import styles from './managed.module.css';
import { webAuthnExists } from './passkeyEnv';
import { PERSONAL_LIST, usePersonalPasskeySetup } from './personalPasskey';
import { ErrorLine, Field } from './screens';

function claimSteps(stage: 'claim' | 'passkey'): { kicker: string; steps: AuthStep[] } {
  const list = [BOX_SETUP_TEXT.steps.link, BOX_SETUP_TEXT.steps.claim, PERSONAL_PASSKEY_TEXT.setup.step];
  const at = stage === 'claim' ? 1 : 2;
  return {
    kicker: BOX_SETUP_TEXT.stepLabel(at, list.length),
    steps: list.map((s, i) => ({
      ...s,
      state: i < at ? 'done' : i === at ? 'current' : 'todo',
    })),
  };
}

export function WhombatClaimFlow({
  env,
  session: cloud,
  keyPair,
  registry,
  device,
  peerId: knownPeerId = null,
  host,
  claim,
  fallbackUrl,
  onOpenBox,
  onAccount,
}: {
  env: ManagedEnvironment;
  session: ControlSession;
  keyPair: EndpointKey;
  registry: ApplianceRegistry;
  device: string;
  /** Control's PeerId for the box, when the caller read it already. */
  peerId?: string | null;
  /** The box's own address, when the claim link is on it; null: by the open route alone. */
  host: string | null;
  claim: string;
  /** The box's claim page to open when it can't be claimed here; null without an address. */
  fallbackUrl: string | null;
  onOpenBox: (device: string) => void;
  onAccount: () => void;
}) {
  const localeControl = useWebLocaleControl();
  const [peerId, setPeerId] = useState<string | null>(knownPeerId);
  const [probeFailed, setProbeFailed] = useState(false);
  const [stage, setStage] = useState<'claim' | 'passkey'>('claim');
  const [letters, setLetters] = useState('');
  const [name, setName] = useState(cloud.account.name ?? '');
  const [email, setEmail] = useState(cloud.account.email);
  const [askEmail, setAskEmail] = useState(!cloud.account.email);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [enrol, setEnrol] = useState<ApplianceSession | null>(null);
  const [app, setApp] = useState<ApplianceSession | null>(null);
  const [yourKey, setYourKey] = useState<YourKeyHint | null | undefined>(undefined);
  const ownUrl = host ? `https://${host}/` : null;
  const lettersId = useId();

  // The box's PeerId from control's linked box (its own address only for an older control), and the account's
  // `yourKey` hint.
  useEffect(() => {
    let live = true;
    if (!knownPeerId)
      void linkedBoxIdentity({ device, host, linkAccount: env.control.linkAccount?.bind(env.control) }).then(
        (found) => {
          if (!live) return;
          setPeerId(found?.peerId ?? null);
          setProbeFailed(!found);
        },
      );
    const loadKey = env.control.yourKey;
    if (loadKey) {
      void loadKey().then(
        (k) => live && setYourKey(k),
        () => live && setYourKey(null),
      );
    } else {
      setYourKey(null);
    }
    return () => {
      live = false;
    };
  }, [device, host, knownPeerId, env.control]);

  useEffect(() => {
    if (!peerId) return;
    const isApp = stage === 'passkey';
    const s = createSecureSession({
      connector: env.connector({
        orgId: '',
        device,
        peerId,
        channel: isApp ? 'app' : 'enroll',
        key: keyPair,
        ownAddress: () => ownUrl,
      }),
      client: WEB_CLIENT,
      expect: isApp ? 'app' : 'any',
      ...(isApp ? {} : { claimLink: claim }),
    });
    s.connect();
    if (isApp) setApp(s);
    else setEnrol(s);
    return () => s.close();
  }, [env, device, peerId, keyPair, ownUrl, stage, claim]);

  const submitClaim = async (e: FormEvent) => {
    e.preventDefault();
    if (!enrol || !peerId || busy) return;
    if (!localClaimLettersReady(letters)) {
      setError(COMMUNITY_TEXT.claim.errors.letters);
      return;
    }
    const trimmedName = name.trim();
    const trimmedEmail = email.trim();
    const problem = localClaimAccountProblem({ name: trimmedName, email: trimmedEmail });
    if (problem) {
      setAskEmail(true);
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const out = await runLocalClaim({
        session: enrol,
        letters,
        link: claim,
        appliancePeerId: peerId,
        clientPeerId: keyPair.peerId,
        account: { name: trimmedName, email: trimmedEmail },
        endpoint: { label: label(), platform: 'web' },
        locale: claimantLocale(localeControl?.chosenLocale() ?? null),
      });
      const record: KnownAppliance = {
        device,
        orgId: '',
        name: null,
        peerId,
        pinSource: 'claim',
        enrolled: true,
        kitPending: false,
        ...(ownUrl && { ownAddress: ownUrl }),
        accountId: out.accountId,
      };
      registry.put(record);
      registry.setLastUsed(device);
      if (webAuthnExists()) {
        setStage('passkey');
      } else {
        onOpenBox(device);
      }
    } catch (err) {
      const next = localClaimNext(err);
      if (next.to === 'taken') {
        onAccount();
        return;
      }
      if (next.to === 'letters') setLetters('');
      setError(next.text);
    } finally {
      setBusy(false);
    }
  };

  if (probeFailed) {
    const journey = claimSteps('claim');
    return (
      <AuthLayout
        kicker={journey.kicker}
        title={OWN_ADDRESS_TEXT.claim.title}
        sub={T.addressOpen}
        tip={T.tip}
        steps={journey.steps}
      >
        <div className={styles.actions}>
          {fallbackUrl ? (
            <ButtonLink variant="primary" size="lg" href={fallbackUrl} data-testid="link-claim-fallback">
              {T.claimNow}
            </ButtonLink>
          ) : null}
          <Button variant="link" onClick={onAccount}>
            {T.toAccount}
          </Button>
        </div>
      </AuthLayout>
    );
  }

  if (stage === 'passkey' && peerId) {
    return (
      <WhombatClaimPasskeyStep
        session={app}
        appliance={peerId}
        endpoint={keyPair.peerId}
        yourKey={yourKey ?? null}
        yourKeyLoaded={yourKey !== undefined}
        control={env.control}
        onDone={() => onOpenBox(device)}
      />
    );
  }

  const journey = claimSteps('claim');
  const askName = !cloud.account.name;
  return (
    <AuthLayout
      kicker={journey.kicker}
      title={OWN_ADDRESS_TEXT.claim.title}
      sub={OWN_ADDRESS_TEXT.claim.sub}
      tip={OWN_ADDRESS_TEXT.claim.tip}
      steps={journey.steps}
    >
      <form className={styles.form} onSubmit={(e) => void submitClaim(e)} data-whombat-claim="letters">
        <Field label={COMMUNITY_TEXT.claim.letters}>
          {() => (
            <LettersInput
              id={lettersId}
              value={letters}
              onChange={(v) => {
                setLetters(v);
                setError(null);
              }}
              placeholder={COMMUNITY_TEXT.claim.lettersPlaceholder}
              invalid={error !== null}
              autoFocus
            />
          )}
        </Field>
        {(askName || askEmail) && (
          <Field label={COMMUNITY_TEXT.account.name} hint={BOX_SETUP_TEXT.name.hint}>
            {(id) => (
              <Input
                id={id}
                size="lg"
                autoComplete="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </Field>
        )}
        {askEmail && (
          <Field label={COMMUNITY_TEXT.account.email}>
            {(id) => (
              <Input
                id={id}
                type="email"
                size="lg"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            )}
          </Field>
        )}
        <ErrorLine text={error} />
        <div className={styles.actions}>
          <Button
            variant="primary"
            size="lg"
            type="submit"
            disabled={busy || !enrol || letters.length < 4 || !name.trim()}
          >
            {busy ? COMMUNITY_TEXT.account.claiming : COMMUNITY_TEXT.account.claim}
          </Button>
          <Button variant="link" disabled={busy} onClick={onAccount}>
            {T.toAccount}
          </Button>
        </div>
      </form>
    </AuthLayout>
  );
}

function WhombatClaimPasskeyStep({
  session,
  appliance,
  endpoint,
  yourKey,
  yourKeyLoaded,
  control,
  onDone,
}: {
  session: ApplianceSession | null;
  appliance: string;
  endpoint: string;
  yourKey: YourKeyHint | null;
  yourKeyLoaded: boolean;
  control: ManagedEnvironment['control'];
  onDone: () => void;
}) {
  const P = PERSONAL_PASSKEY_TEXT.setup;
  const hasKey = yourKey !== null || PERSONAL_LIST.get()?.record.credentialId !== undefined;
  const ps = usePersonalPasskeySetup({
    session,
    appliance,
    endpoint,
    armBackups: true,
    hasExistingKey: yourKeyLoaded ? hasKey : null,
    credentialId: yourKey?.credentialId ?? null,
    control,
    onDone,
  });
  const make = ps.way === 'make';
  const journey = claimSteps('passkey');
  return (
    <AuthLayout
      kicker={journey.kicker}
      title={make ? P.makeTitle : P.title}
      sub={make ? P.makeSub : P.sub}
      tip={T.tip}
      steps={journey.steps}
    >
      <div className={styles.form} data-whombat-claim-passkey={ps.way}>
        <p className={styles.hint}>{P.words}</p>
        {ps.prompt ? (
          <p className={styles.hint} role="status">
            {ps.prompt}
          </p>
        ) : null}
        <ErrorLine text={ps.problem} />
        <div className={styles.actions}>
          <Button
            variant="primary"
            size="lg"
            disabled={!session || ps.busy}
            onClick={() => void ps.run()}
            data-whombat-claim-passkey-run=""
          >
            {ps.busy ? (make ? P.making : P.finding) : make ? P.make : P.use}
          </Button>
          <Button variant="secondary" size="lg" disabled={ps.busy} onClick={onDone}>
            {P.later}
          </Button>
        </div>
        <div className={styles.actions}>
          <Button variant="link" disabled={ps.busy} onClick={make ? ps.again : ps.makeNew}>
            {make ? P.again : P.makeInstead}
          </Button>
        </div>
      </div>
    </AuthLayout>
  );
}
