/**
 * Direct standalone Whombat Home claim + passkey setup inside `/add` (docs/decisions/home.md):
 * after a new Whombat Home is added to Whombat Link and gets its own web address (`https://<host>/c/<secret>`),
 * this flow stays in the same tab:
 * 1. Claim your Whombat Home — six letters on its screen + your name (prefilled from your account), sent directly
 *    over `wss://<host>/letters?claim=<secret>` with zero Whombat Appliances in the middle.
 * 2. Set up your passkey — runs with Whombat Link already active, leads with creating a new passkey when this browser
 *    has none yet (or adding to the existing passkey when it does), and always offers both choices explicitly.
 * 3. Opens the claimed Whombat Home at its assistant page as an optional last step (`/homebox/<box>/assistant?setup`),
 *    where Skip goes on to the home.
 */

import { homeLettersInput, homeLettersReady, PAIR_LETTERS_LENGTH } from '@whombat/client/home-box';
import { homeV2Lang } from '@whombat/client/home-box/v2';
import {
  createHomeConnection,
  fillWords,
  type HomeConnection,
  type HomeIdentityStore,
  type HomeRole,
  homeAppErrorText,
  homeBoxAppWords,
  homeRouteOpener,
  type JoinDirectInput,
  type JoinThroughOutcome,
  joinDirectly,
  type OwnHomeBox,
  type OwnHomeBoxStore,
  type PairLetters,
  type PeerIdString,
} from '@whombat/client/home-box-app';
import { useHomeConnectionState, useHomePasskeySetup } from '@whombat/client/home-box-app/react';
import {
  bindYourKey,
  type ControlApi,
  type PasskeyPlatform,
  type PersonalPasskeyListStore,
  personalPasskeyWords,
  type YourKeyHint,
} from '@whombat/client/managed';
import type { OpenRelayMemory } from '@whombat/client/session';
import { HOSTED_APP_RP_ID } from '@whombat/protocol/session';
import { type FormEvent, type Ref, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AuthLayout, type AuthStep } from '../../app/auth/AuthLayout';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Input } from '../../components/Input';
import { ADD_TEXT, BOX_SETUP_TEXT, WHOMBAT_LINK_TEXT as T } from '../../i18n/clientWords/managed';
import { currentLocale, useWebI18n } from '../../i18n/provider';
import { browserLabel } from '../../managed/keys';
import styles from '../../managed/managed.module.css';
import { webOpenRelays } from '../../managed/openRelays';
import { PASSKEYS, webAuthnExists } from '../../managed/passkeyEnv';
import { PERSONAL_LIST } from '../../managed/personalPasskey';
import hb from '../homeBox/HomeBox.module.css';
import a from './AddBoxDialog.module.css';
import { pageHomePasskeyRpId } from './passkey';
import { webHomeIdentity, webOwnHomeBoxes } from './stores';

/** Where a newly claimed home opens: its assistant, as the optional last step of setting it up. */
export const HOME_AGENT_SETUP_REST = '/assistant?setup=true';

/** The three setup steps for a new standalone Whombat Home on `/add`. */
export function homeLinkJourney(
  stage: 'link' | 'claim' | 'passkey',
  linkDone = false,
): {
  kicker: string;
  steps: AuthStep[];
} {
  const linkStep = BOX_SETUP_TEXT.steps.link;
  const claimStep = ADD_TEXT.home.claimStep;
  const passkeyStep = ADD_TEXT.home.passkeyStep;
  const at = stage === 'link' ? 0 : stage === 'claim' ? 1 : 2;
  const list = [linkStep, claimStep, passkeyStep];
  return {
    kicker: BOX_SETUP_TEXT.stepLabel(at, list.length),
    steps: list.map((s, i) => ({
      ...s,
      state: i < at || (stage === 'link' && i === 0 && linkDone) ? 'done' : i === at ? 'current' : 'todo',
    })),
  };
}

function handleOfFingerprint(fp: string): string {
  return fp.replace(/-/g, '').slice(0, 8).toLowerCase();
}

export interface HomeBoxClaimFlowProps {
  /** Control device id (`wb-…`) of the linked Home box. */
  device: string;
  /** Own-address hostname (`<name>.whombat.app`) from `claimUrl`. */
  host: string;
  /** Six-letter claim secret from `claimUrl` (`/c/<secret>`). */
  claim: string;
  /** The Home box's content PeerId (from control or `#p=`), used to claim over the open route. */
  peerId?: string | null;
  /** Account name to prefill Your name. */
  initialName?: string;
  /** Opens the claimed Home box (`/homebox/<box>`), at the page of it `rest` names. */
  onOpenHome: (box: string, rest?: string) => void;
  /** Back to Your Whombats. */
  onAccount: () => void;
  /** Optional control client to respect and save the account's `yourKey` hint. */
  control?: Partial<Pick<ControlApi, 'session' | 'yourKey' | 'setYourKey'>>;
  /** Overrides for tests. */
  identity?: HomeIdentityStore;
  ownHomeBoxes?: OwnHomeBoxStore;
  openRelays?: OpenRelayMemory;
  joinDirect?: (input: JoinDirectInput) => Promise<JoinThroughOutcome>;
  makeConnection?: (box: string, host: string) => HomeConnection;
  passkeyPlatform?: Pick<PasskeyPlatform, 'create' | 'get' | 'prf' | 'forget'> | null;
  passkeyList?: PersonalPasskeyListStore | null;
  passkeyRpId?: string;
}

export function HomeBoxClaimFlow({
  device,
  host,
  claim,
  peerId,
  initialName = '',
  onOpenHome,
  onAccount,
  control,
  identity,
  ownHomeBoxes,
  openRelays,
  joinDirect = joinDirectly,
  makeConnection,
  passkeyPlatform,
  passkeyList,
  passkeyRpId,
}: HomeBoxClaimFlowProps) {
  const { tag } = useWebI18n();
  const words = useMemo(() => homeBoxAppWords(tag), [tag]);
  const j = words.join;
  const id = useId();
  const [letters, setLetters] = useState('');
  const [name, setName] = useState(initialName);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<{ letters: boolean; text: string } | null>(null);
  const [waiting, setWaiting] = useState<{ until: string; code: string; home: string } | null>(null);
  const [claimed, setClaimed] = useState<{ box: string; home: string; role: HomeRole } | null>(null);
  const lettersInput = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);

  const canPasskey =
    passkeyPlatform !== undefined
      ? passkeyPlatform !== null
      : webAuthnExists() && pageHomePasskeyRpId() !== undefined;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!homeLettersReady(letters) || !name.trim() || busy) return;
    setBusy(true);
    setProblem(null);
    const controller = new AbortController();
    abort.current = controller;
    try {
      const idStore = identity ?? webHomeIdentity();
      const homeStore = ownHomeBoxes ?? webOwnHomeBoxes();
      const relays = openRelays ?? webOpenRelays();
      const out = await joinDirect({
        transport: {
          ownLink: {
            ...(peerId ? { peerId } : {}),
            host,
            claim,
          },
          openRelays: relays,
        },
        ...(peerId ? { expectedHomeBoxPeerId: peerId as PeerIdString } : {}),
        whombat: null,
        letters: letters as PairLetters,
        name: name.trim(),
        identity: await idStore.get(),
        joiner: { kind: 'browser', device: browserLabel() },
        onWaiting: (w) => setWaiting(w),
        lang: currentLocale,
        signal: controller.signal,
      });
      if (out.ok === true) {
        const record: OwnHomeBox = {
          box: out.box,
          fingerprint: out.fingerprint,
          name: out.home,
          handle: handleOfFingerprint(out.fingerprint),
          address: null,
          ownLink: true,
          host,
          device,
          joined: new Date().toISOString(),
        };
        homeStore.put(record);
        if (canPasskey) {
          setClaimed({ box: out.box, home: out.home, role: out.role });
        } else {
          onOpenHome(out.box, HOME_AGENT_SETUP_REST);
        }
        return;
      }
      if (out.ok === 'waiting') {
        setWaiting((prev) => prev ?? { until: out.until, code: '', home: out.home });
        return;
      }
      const wrong = out.error.code === 'wrong_letters';
      if (wrong) {
        setLetters('');
        queueMicrotask(() => lettersInput.current?.focus());
      }
      setProblem({ letters: wrong, text: homeAppErrorText(out.error, { locale: tag }) });
    } catch (error) {
      setProblem({ letters: false, text: homeAppErrorText(error, { locale: tag }) });
    } finally {
      setBusy(false);
    }
  };

  if (claimed) {
    return (
      <ClaimPasskeyStep
        box={claimed.box}
        home={claimed.home}
        host={host}
        identity={identity}
        openRelays={openRelays}
        makeConnection={makeConnection}
        platform={passkeyPlatform === undefined ? PASSKEYS : passkeyPlatform}
        list={passkeyList === undefined ? PERSONAL_LIST : passkeyList}
        rpId={passkeyRpId ?? pageHomePasskeyRpId()}
        control={control}
        onDone={() => onOpenHome(claimed.box, HOME_AGENT_SETUP_REST)}
      />
    );
  }

  if (waiting) {
    const journey = homeLinkJourney('claim');
    return (
      <AuthLayout
        kicker={journey.kicker}
        title={j.waitingTitle}
        sub={j.waitingLine}
        tip={T.tip}
        steps={journey.steps}
      >
        <div className={styles.form} data-home-claim="waiting">
          {waiting.code ? <p className={styles.code}>{waiting.code}</p> : null}
          <p className={styles.hint}>{j.waitingLeave}</p>
          <div className={styles.actions}>
            <Button variant="primary" size="lg" onClick={onAccount}>
              {T.toAccount}
            </Button>
          </div>
        </div>
      </AuthLayout>
    );
  }

  const journey = homeLinkJourney('claim');
  const ready = homeLettersReady(letters) && name.trim().length > 0;
  return (
    <AuthLayout
      kicker={journey.kicker}
      title={ADD_TEXT.home.claimTitle}
      sub={ADD_TEXT.home.claimSub}
      tip={T.tip}
      steps={journey.steps}
    >
      <form className={styles.form} onSubmit={(e) => void submit(e)} data-home-claim="letters">
        <div className={hb.field}>
          <label className={a.label} htmlFor={`${id}-letters`}>
            {j.letters}
          </label>
          <ClaimLetters
            id={`${id}-letters`}
            inputRef={lettersInput}
            value={letters}
            onChange={(v) => {
              setLetters(v);
              if (problem?.letters) setProblem(null);
            }}
            invalid={problem?.letters === true}
            describedBy={problem ? `${id}-problem` : undefined}
          />
        </div>
        <div className={hb.field}>
          <label className={a.label} htmlFor={`${id}-name`}>
            {j.yourName}
          </label>
          <Input
            id={`${id}-name`}
            size="lg"
            value={name}
            maxLength={80}
            autoComplete="name"
            onChange={(e) => setName(e.target.value)}
            aria-describedby={`${id}-name-hint`}
            data-home-claim-name=""
          />
          <span className={hb.fieldHint} id={`${id}-name-hint`}>
            {j.yourNameHint}
          </span>
        </div>
        {problem ? (
          <p className={hb.problem} id={`${id}-problem`} role="alert">
            {problem.text}
          </p>
        ) : null}
        <div className={styles.actions}>
          <Button
            variant="primary"
            size="lg"
            type="submit"
            disabled={!ready || busy}
            data-home-claim-submit=""
          >
            {busy ? ADD_TEXT.home.claiming : ADD_TEXT.home.claimButton}
          </Button>
          <Button variant="link" disabled={busy} onClick={onAccount}>
            {T.toAccount}
          </Button>
        </div>
      </form>
    </AuthLayout>
  );
}

function ClaimPasskeyStep({
  box,
  home,
  host,
  identity,
  openRelays,
  makeConnection,
  platform,
  list,
  rpId,
  control,
  onDone,
}: {
  box: string;
  home: string;
  host: string;
  identity?: HomeIdentityStore | undefined;
  openRelays?: OpenRelayMemory | undefined;
  makeConnection?: ((box: string, host: string) => HomeConnection) | undefined;
  platform: Pick<PasskeyPlatform, 'create' | 'get' | 'prf' | 'forget'> | null;
  list: PersonalPasskeyListStore | null;
  rpId?: string | undefined;
  control?: Partial<Pick<ControlApi, 'session' | 'yourKey' | 'setYourKey'>> | undefined;
  onDone: () => void;
}) {
  const { tag } = useWebI18n();
  const words = useMemo(() => homeBoxAppWords(tag), [tag]);
  const p = words.passkey;
  const setup = personalPasskeyWords(tag).setup;
  const [connection, setConnection] = useState<HomeConnection | null>(null);
  const [yourKey, setYourKey] = useState<YourKeyHint | null | undefined>(undefined);
  const [accountId, setAccountId] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    if (control?.yourKey) {
      void control.yourKey().then(
        (k) => live && setYourKey(k),
        () => live && setYourKey(null),
      );
    } else {
      setYourKey(null);
    }
    if (control?.session) {
      void control.session().then(
        (s) => live && setAccountId(s?.account.accountId ?? null),
        () => live && setAccountId(null),
      );
    }
    return () => {
      live = false;
    };
  }, [control]);

  useEffect(() => {
    const idStore = identity ?? webHomeIdentity();
    const relays = openRelays ?? webOpenRelays();
    const conn =
      makeConnection?.(box, host) ??
      createHomeConnection({
        box: box as PeerIdString,
        reach: () => [{ route: 'own_link', host }],
        openRoute: homeRouteOpener({ lang: currentLocale, ownLink: { openRelays: relays } }),
        openRelays: relays,
        identity: () => idStore.get(),
        appKind: 'browser',
        appVersion: import.meta.env.VITE_WHOMBAT_VERSION || '0.0.0',
        lang: () => homeV2Lang(currentLocale()),
      });
    setConnection(conn);
    return () => conn.close();
  }, [box, host, identity, makeConnection, openRelays]);

  const state = useHomeConnectionState(connection);
  const ps = useHomePasskeySetup({
    connection,
    platform,
    box,
    home,
    name: browserLabel(),
    list,
    ...(rpId && { rpId }),
    hasExistingKey: yourKey === undefined ? null : yourKey !== null || Boolean(list?.get()),
    credentialId: yourKey?.credentialId ?? null,
    bindAccountId: accountId,
    locale: tag,
    onDone: (_way, yourKeyBind) => {
      if (yourKeyBind && rpId === HOSTED_APP_RP_ID) {
        void bindYourKey(control, yourKeyBind);
      }
      onDone();
    },
  });
  const make = ps.way === 'make';
  const ready = state.phase === 'open';
  const journey = homeLinkJourney('passkey');
  return (
    <AuthLayout
      kicker={journey.kicker}
      title={make ? setup.makeTitle : setup.title}
      sub={make ? p.offerMakeLine : fillWords(p.offerLine, { home })}
      tip={T.tip}
      steps={journey.steps}
    >
      <div className={styles.form} data-home-claim-passkey={ps.way}>
        {ready ? null : (
          <p className={styles.hint} role="status">
            {fillWords(words.standalone.web.linkReaching, { home })}
          </p>
        )}
        {ps.prompt ? (
          <p className={styles.hint} role="status">
            {ps.prompt}
          </p>
        ) : null}
        {ps.problem ? (
          <p className={hb.problem} role="alert">
            {ps.problem}
          </p>
        ) : null}
        <div className={styles.actions}>
          <Button
            variant="primary"
            size="lg"
            disabled={!ready || ps.busy}
            onClick={() => void ps.run()}
            data-home-claim-passkey-run=""
          >
            {ps.busy ? (make ? setup.making : setup.finding) : make ? p.make : p.use}
          </Button>
          <Button
            variant="secondary"
            size="lg"
            disabled={ps.busy}
            onClick={onDone}
            data-home-claim-passkey-later=""
          >
            {setup.later}
          </Button>
        </div>
        <div className={styles.actions}>
          <Button
            variant="link"
            disabled={ps.busy}
            onClick={make ? ps.again : ps.makeNew}
            data-home-claim-passkey-switch=""
          >
            {make ? setup.again : setup.makeInstead}
          </Button>
        </div>
      </div>
    </AuthLayout>
  );
}

/** Six letter boxes grouped 3 + 3 as the Home box's screen shows them (`KXQ MTR`). */
function ClaimLetters({
  id,
  value,
  onChange,
  invalid,
  describedBy,
  inputRef,
}: {
  id: string;
  value: string;
  inputRef?: Ref<HTMLInputElement>;
  onChange: (value: string) => void;
  invalid?: boolean;
  describedBy?: string | undefined;
}) {
  const [focused, setFocused] = useState(false);
  const cur = Math.min(value.length, PAIR_LETTERS_LENGTH - 1);
  return (
    <div className={cx(hb.letters, invalid && hb.lettersInvalid)}>
      {Array.from({ length: PAIR_LETTERS_LENGTH }, (_, i) => (
        <span
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed 6 positions
          key={i}
          className={cx(hb.letter, i === 3 && a.letterGap, focused && i === cur && hb.letterCur)}
          aria-hidden="true"
        >
          {value[i] ?? ''}
        </span>
      ))}
      <input
        id={id}
        className={hb.lettersInput}
        ref={inputRef}
        value={value}
        onChange={(e) => onChange(homeLettersInput(e.target.value))}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        autoComplete="off"
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        inputMode="text"
        maxLength={16}
        data-home-claim-letters=""
      />
    </div>
  );
}
