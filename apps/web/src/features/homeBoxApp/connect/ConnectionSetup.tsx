/**
 * Connecting one thing with a login of its own (Home API 2.60), in the connector's card: where it is, who answers, the
 * login, what to use of it, the check and the save. The steps are `useConnectionGuide`'s; this draws the one it is at. A
 * login is only in its own field: it is emptied as it is sent, when the page goes out of sight and when the card closes.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  CONNECTION_LOGINS,
  type ConnectionFamily,
  type ConnectionGuideStart,
  type ConnectionLoginProblem,
  type ConnectionRow,
  type ConnectionsWords,
  connectionAsksName,
  connectionChangeProblemText,
  connectionGuideProblemText,
  connectionHasPort,
  connectionLoginHint,
  connectionLoginOf,
  connectionNeedsUnderstood,
  connectionPreviewView,
  connectionRiskLines,
  connectionSecretLabel,
  connectionsWords,
  connectionWithTls,
  fillWords,
  isCameraFamily,
  isPlayerFamily,
  type StoryLoginStep,
  storyLink,
} from '@whombat/client/home-box-app';
import {
  type ConnectionGuideHook,
  useConnectionCameras,
  useConnectionGuide,
  useLoginFields,
} from '@whombat/client/home-box-app/react';
import type { HomeConnectorStep } from '@whombat/core';
import { CircleAlert, ExternalLink } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { useHouseholdOptions } from '../../homeBox/householdParts';
import type { HomeBoxHere } from '../context';
import {
  AccessNotice,
  ChangeOutcome,
  Identities,
  SecretField,
  SelectField,
  TextField,
  Tick,
  useHidden,
} from '../HomeConnectionParts';
import c from '../HomeConnections.module.css';
import { AddressField } from './AddressField';
import s from './Connect.module.css';
import { ConnectedCard } from './Connected';
import { ConnectionChoose } from './ConnectionChoose';
import { Busy, Button, Note, StepCard, useConnectFrame, useConnectWords } from './frame';
import { Copyable } from './Help';
import { type ConnectPlace, useStepTrail } from './place';

export interface ConnectionChoices {
  rooms: readonly { id: string; name: string }[];
  /** Home's own blinds and switches, for a screen one of them moves or powers. */
  screens: readonly { value: string; name: string; room: string | null }[];
  brokers: readonly ConnectionRow[];
}
export interface ConnectionSetupProps {
  here: HomeBoxHere;
  place: ConnectPlace;
  family: ConnectionFamily;
  start: ConnectionGuideStart;
  /** Where it is, when the person already said so: found by Home, typed on the page or known by their Whombat. */
  address?: string | undefined;
  choices: ConnectionChoices;
  /** Frigate needs a broker first. */
  addBroker: () => void;
  close: () => void;
}
export interface ConnectionStep extends ConnectionSetupProps {
  g: ConnectionGuideHook;
  w: ConnectionsWords;
  o: HomeViewOptions;
  busy: boolean;
  back: () => void;
}

const STEPS = ['where', 'identity', 'signIn', 'choose', 'check', 'done'] as const;
const CHANGE_STEPS = ['choose', 'check', 'done'] as const;
const SAYS: Record<(typeof STEPS)[number], HomeConnectorStep> = {
  where: 'find',
  identity: 'find',
  signIn: 'sign_in',
  choose: 'choose',
  check: 'check',
  done: 'done',
};

export function ConnectionSetup(props: ConnectionSetupProps) {
  const { here, place, family, start, address, close } = props;
  const o = useHouseholdOptions();
  const w = connectionsWords(o.locale);
  const frame = useConnectFrame();
  const g = useConnectionGuide(here, family, start, o.locale);
  const { guide } = g;
  const hasLogin = CONNECTION_LOGINS[family].kind !== 'none';
  const changing = start.kind === 'change' && !g.draft;
  // Without a login of its own that step passes by itself, so it is never one to stand on or go back to.
  const passing = g.step === 'signIn' && !hasLogin && !g.problem;
  const step = passing || (start.kind === 'change' && g.step === 'where' && !g.problem) ? 'where' : g.step;
  const steps = start.kind === 'change' ? CHANGE_STEPS : STEPS;

  const back = () => {
    if (g.busy || g.change.busy) return;
    if (g.step === 'where' || g.step === 'done' || (changing && g.step === 'choose')) return place.up();
    // The same device takes another login, so nobody has to look it up again.
    if (g.step === 'choose' && hasLogin && g.draft) return void guide.accept();
    guide.back();
  };
  const ready = useStepTrail(place, steps, step === 'where' ? (steps[0] as string) : step, back);

  const moved = useRef(false);
  if (g.step !== 'where' || g.problem) moved.current = true;
  const begun = useRef<typeof guide | null>(null);
  // Where it is was the person's own press, on the page before.
  useEffect(() => {
    if (!address || !ready || moved.current || begun.current === guide || g.access !== 'ready') return;
    // A moment later, so a page that opens twice in development doesn't ask twice.
    const timer = setTimeout(() => {
      begun.current = guide;
      const { where } = guide.state();
      if (where.address !== address) guide.setWhere({ ...where, address });
      void guide.begin();
    });
    return () => clearTimeout(timer);
  }, [address, ready, guide, g.access]);

  // The look the person already asked for starts in a moment. A form in between would only flash.
  const starting = !!address && !moved.current && !g.busy && g.access === 'ready';

  const all: ConnectionStep = {
    ...props,
    g,
    w,
    o,
    back,
    busy: !!g.busy || !!g.change.busy || g.access !== 'ready',
  };
  const problem = connectionGuideProblemText(g, family, w);
  const story = frame?.story;
  const title = {
    where: family === 'home_screen' ? w.where.which : w.where.title,
    identity: w.identity.title,
    signIn: story?.login?.title ?? w.login.title,
    choose: isCameraFamily(family)
      ? w.choose.cameras
      : isPlayerFamily(family)
        ? w.choose.players
        : w.choose.title,
    check: w.check.title,
    done: '',
  }[step];
  if (step === 'done') return <Done {...all} />;
  const things = isCameraFamily(family) || isPlayerFamily(family);
  const why = g.problem?.is === 'problem' ? g.problem.problem : null;
  return (
    <StepCard
      id={step}
      title={title}
      // A broker or a node has only its name to give here, so what people ask is about saving it, not about a list.
      step={start.kind !== 'add' ? 'repair' : step === 'choose' && !things ? 'check' : SAYS[step]}
      steps={start.kind === 'add'}
      problem={why}
      address={g.draft?.address ?? g.where.address}
      mine={step === 'identity'}
      busy={!!g.busy}
      data={{ 'data-home-connection-guide': family, 'data-step': step }}
    >
      <AccessNotice access={g.access} w={w} />
      {problem ? (
        <Note icon={CircleAlert} tone="warn" role="status" data="guide-problem">
          {problem}
        </Note>
      ) : null}
      {g.busy || starting ? (
        <Busy>
          {starting || (g.busy === 'begin' && g.where.address)
            ? fillWords(w.busy.begin, { address: g.where.address || (address ?? '') })
            : g.busy === 'signIn' || g.busy === 'items'
              ? w.login.busy
              : w.access.loading}
        </Busy>
      ) : null}
      {step === 'where' && g.busy !== 'load' && g.busy !== 'begin' && !passing && !starting ? (
        <Where {...all} />
      ) : null}
      {step === 'identity' ? <Identity {...all} /> : null}
      {step === 'signIn' ? <SignIn {...all} /> : null}
      {step === 'choose' && g.settings ? <ConnectionChoose {...all} settings={g.settings} /> : null}
      {step === 'check' ? <Check {...all} /> : null}
      {g.busy === 'begin' ? (
        <div className={s.actions}>
          <Button onClick={close}>{w.cancel}</Button>
        </div>
      ) : null}
    </StepCard>
  );
}

function Where({ family, choices, g, w, busy }: ConnectionStep) {
  const { where, problem, guide } = g;
  const wrong = problem?.is === 'where' ? problem.why : null;
  const words = useConnectWords();
  if (family === 'home_screen') {
    if (!choices.screens.length) return <p>{w.where.whichEmpty}</p>;
    const { screen } = where;
    return (
      <form
        className={c.body}
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && screen) void guide.begin();
        }}
      >
        <SelectField
          label={w.where.whichHint}
          value={screen?.value ?? ''}
          onChange={(event) => {
            const { value } = event.currentTarget;
            guide.setWhere({
              ...where,
              screen: value ? { value, media: screen?.media ?? 'projection_screen' } : null,
            });
          }}
        >
          <option value="">{words.button.pick}</option>
          {choices.screens.map((x) => (
            <option key={x.value} value={x.value}>
              {[x.name, x.room].filter(Boolean).join(' · ')}
            </option>
          ))}
        </SelectField>
        {screen ? (
          <SelectField
            label={w.where.kind}
            value={screen.media}
            onChange={(event) =>
              guide.setWhere({
                ...where,
                screen: { ...screen, media: event.currentTarget.value as typeof screen.media },
              })
            }
          >
            {(['projection_screen', 'tv', 'projector'] as const).map((m) => (
              <option key={m} value={m}>
                {w.where.kinds[m]}
              </option>
            ))}
          </SelectField>
        ) : null}
        <div className={s.actions}>
          <button type="submit" className={cx(s.button, s.primary)} disabled={busy || !screen}>
            {w.where.look}
          </button>
        </div>
      </form>
    );
  }
  return (
    <AddressField
      key={where.address}
      initial={where.address}
      disabled={busy}
      onAddress={(address) => {
        const now = guide.state().where;
        guide.setWhere({ ...now, address });
        void guide.begin();
      }}
    >
      {connectionHasPort(family) ? (
        <>
          <Tick
            label={w.where.tls}
            hint={where.tls ? null : w.where.tlsOff}
            checked={where.tls}
            onChange={(tls) => guide.setWhere(connectionWithTls(family, where, tls))}
            data="tls"
          />
          <TextField
            label={w.where.port}
            error={wrong === 'badPort' ? w.where.badPort : null}
            inputMode="numeric"
            value={where.port}
            onChange={(event) => guide.setWhere({ ...where, port: event.currentTarget.value })}
          />
        </>
      ) : null}
    </AddressField>
  );
}

function Identity({ start, place, g, w, o, busy }: ConnectionStep) {
  const { draft, saved } = g;
  if (!draft) return null;
  const { identity } = draft;
  const before = draft.identityChanged ? saved?.identity : null;
  const sides = [
    ...(before ? [{ key: 'old', label: w.identity.old, identity: before }] : []),
    { key: 'new', label: before ? w.identity.new : null, identity },
  ];
  return (
    <>
      {draft.identityChanged ? <p>{w.identity.changed}</p> : null}
      {identity.kind === 'certificate' && !draft.identityChanged ? (
        <p>{fillWords(w.identity.certificate, { address: draft.address ?? '' })}</p>
      ) : null}
      <Identities sides={sides} w={w} o={o} />
      <div className={s.actions}>
        <Button primary disabled={busy} onClick={() => void g.guide.accept()}>
          {w.identity.yes}
        </Button>
        {/* A new one gets another address. A saved one stays as it is, on its own page. */}
        <Button disabled={busy} onClick={() => (start.kind === 'add' ? g.guide.reject() : place.up())}>
          {w.identity.no}
        </Button>
      </div>
    </>
  );
}

function SignIn(props: ConnectionStep) {
  const { family, g, w, busy } = props;
  const story = useConnectFrame()?.story;
  if (CONNECTION_LOGINS[family].kind === 'none')
    return (
      <div className={s.actions}>
        <Button primary disabled={busy} onClick={() => void g.guide.signIn({ kind: 'none' })}>
          {w.access.retry}
        </Button>
        <Button disabled={busy} onClick={g.guide.startAgain}>
          {w.back}
        </Button>
      </div>
    );
  const steps = story?.login?.steps;
  if (!steps?.some((x) => x.field)) return <Login {...props} says={connectionLoginHint(family, w)} />;
  return (
    <ol className={s.how} data-connect-login="">
      {steps.map((x, i) => (
        <li key={x.text}>
          <span className={s.number} aria-hidden="true">
            {i + 1}
          </span>
          <div>
            {x.field ? (
              <Login {...props} heading={x.text} says={x.hint} />
            ) : (
              <HowStep step={x} address={g.draft?.address ?? null} />
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** One thing to do at the maker's own page: open it, or copy what goes there. */
export function HowStep({ step, address }: { step: StoryLoginStep; address: string | null }) {
  const href = storyLink(step.link, address);
  return (
    <>
      <h3 className={s.h3}>{step.text}</h3>
      {href && step.link ? (
        <a
          className={s.button}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          data-connect-key-page=""
        >
          {step.link.label}
          <Icon icon={ExternalLink} size={16} />
        </a>
      ) : null}
      {step.copy ? <Copyable text={step.copy} /> : null}
      {step.hint ? <p className={cx(s.small, s.mut)}>{step.hint}</p> : null}
    </>
  );
}

function Login({
  family,
  g,
  w,
  busy,
  back,
  heading,
  says,
}: ConnectionStep & { heading?: string; says: string | null }) {
  const login = useLoginFields();
  const words = useConnectWords();
  const [wrong, setWrong] = useState<ConnectionLoginProblem | null>(null);
  useHidden(login.hide);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const made = connectionLoginOf(family, login);
    if ('problem' in made) return setWrong(made.problem);
    setWrong(null);
    login.take();
    void g.guide.signIn(made.login);
  };
  const { optional } = CONNECTION_LOGINS[family];
  const named = connectionAsksName(family);
  const secret = connectionSecretLabel(family, w);
  return (
    // No action and no field names: a browser has nothing to send, keep or offer to remember.
    <form className={cx(s.part, s.wide)} onSubmit={submit} autoComplete="off">
      {heading && named ? <h3 className={s.h3}>{heading}</h3> : null}
      {(says && !heading) || optional ? (
        <p className={cx(s.small, s.mut)}>
          {[heading ? null : says, optional ? w.login.optional : null].filter(Boolean).join(' ')}
        </p>
      ) : null}
      {g.draft?.identity.kind === 'plain' && (family === 'mqtt' || family === 'onvif') ? (
        <p className={s.warn}>{w.login.plain}</p>
      ) : null}
      {login.cleared ? (
        <p role="status" className={s.warn}>
          {w.login.cleared}
        </p>
      ) : null}
      {named ? (
        <TextField
          label={w.login.username}
          autoCapitalize="none"
          maxLength={64}
          value={login.username}
          onChange={(event) => login.setUsername(event.currentTarget.value)}
        />
      ) : null}
      <SecretField
        // One field alone is named by its step. A screen reader still hears what it is.
        label={heading && !named ? heading : secret}
        hint={(heading && says) || w.login.kept}
        error={wrong ? w.login[wrong] : null}
        login={login}
        w={w}
      />
      <div className={s.actions}>
        <button type="submit" className={cx(s.button, s.primary)} disabled={busy}>
          {heading ? words.found.go : w.login.send}
        </button>
        <Button disabled={busy} onClick={back}>
          {w.back}
        </Button>
      </div>
    </form>
  );
}

function Check({ family, start, g, w, o, busy, back }: ConnectionStep) {
  const { change, draft, saved } = g;
  const adding = start.kind === 'add';
  const names = adding ? (g.settings?.items ?? []).map((i) => i.name) : [];
  const protection = draft?.protection ?? saved?.protection ?? null;
  const asks = !!draft && connectionNeedsUnderstood(protection);
  const view = change.preview ? connectionPreviewView(change.preview, w) : null;
  const problem = change.problem ? connectionChangeProblemText(change.problem, w) : null;
  return (
    <>
      {connectionRiskLines(family, protection, w).map((line) => (
        <p key={line} className={asks ? s.warn : s.soft}>
          {line}
        </p>
      ))}
      {asks ? (
        <Tick
          label={<b>{w.check.understood}</b>}
          checked={g.understood}
          disabled={!!change.busy}
          onChange={g.guide.understand}
          data="understood"
        />
      ) : null}
      {change.busy === 'preview' ? <Busy>{w.check.busy}</Busy> : null}
      {names.length ? (
        <ul className={s.names}>
          {names.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      ) : null}
      {view ? <PreviewLines view={names.length ? { ...view, items: null } : view} w={w} /> : null}
      <ChangeOutcome change={{ ...change, ...g.guide }} problem={problem} saved="" o={o} />
      <div className={s.actions}>
        {change.problem && change.problem.is !== 'lost' ? (
          <Button primary disabled={busy} onClick={g.guide.check}>
            {w.check.review}
          </Button>
        ) : change.problem ? null : (
          <Button primary disabled={busy || !change.preview} onClick={() => void g.guide.confirm()}>
            {w.save}
          </Button>
        )}
        <Button disabled={busy} onClick={back}>
          {w.back}
        </Button>
      </div>
    </>
  );
}

/** What the change does, as the box said it: the address it opens or closes, and what stops working. */
export function PreviewLines({
  view,
  w,
}: {
  view: ReturnType<typeof connectionPreviewView>;
  w: ConnectionsWords;
}) {
  return (
    <>
      {view.network ? <p>{view.network}</p> : null}
      {view.items ? <p className={s.mut}>{view.items}</p> : null}
      {view.uses.length ? (
        <div className={c.body} data-home-connection-uses="">
          <h3>{w.check.uses}</h3>
          <ul className={c.uses}>
            {view.uses.map((u) => (
              <li key={u.key}>
                <b>{u.name}</b> <span className={s.mut}>· {u.what}</span>
              </li>
            ))}
            {view.more ? <li className={s.mut}>{view.more}</li> : null}
          </ul>
        </div>
      ) : null}
    </>
  );
}

function Done({ here, family, start, g, w, o, close }: ConnectionStep) {
  const { change } = g;
  const words = useConnectWords();
  const cameras = isCameraFamily(family);
  const saved = change.saved?.connection ?? null;
  const { cameras: list } = useConnectionCameras(
    here,
    cameras && !change.undone ? (saved?.connection ?? null) : null,
  );
  const name = saved?.name ?? w.family[family];
  const problem = change.problem ? connectionChangeProblemText(change.problem, w) : null;
  const added = start.kind === 'add' && !change.undone;
  const names = (g.settings?.items ?? []).map((i) => i.name);
  let came: ReactNode = null;
  if (added && names.length) {
    const said = new Intl.ListFormat(o.locale ?? 'en', { type: 'conjunction' }).format(names);
    came = fillWords(cameras ? words.done.cameras : words.done.players, { names: said });
  }
  return (
    <ConnectedCard
      name={name}
      title={
        change.undone
          ? w.undone
          : !added
            ? fillWords(w.saved, { name })
            : cameras && names.length
              ? words.done.camerasTitle(names.length)
              : undefined
      }
      after={added}
      camera={list[0]?.key ?? null}
      close={close}
      data={{ 'data-home-connection-guide': family, 'data-step': 'done' }}
    >
      {came ? <p className={s.mut}>{came}</p> : null}
      {cameras && added ? <p className={s.mut}>{w.choose.nobody}</p> : null}
      <ChangeOutcome change={{ ...change, ...g.guide }} problem={problem} saved={w.changed} o={o} />
    </ConnectedCard>
  );
}
