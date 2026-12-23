/**
 * A home's assistant (`/homebox/<key>/assistant`, docs/decisions/product-apps.md): which of the person's own Whombats
 * answers their questions about this home, and what it may do here. The page finds their Whombats over the sessions
 * the app already holds, the account's list and the signed passkey list, and opens none by itself: Look again asks the
 * app to open its sessions with them, and Connect lets this browser in at the one Whombat the person tapped, with their
 * passkey. Connecting picks nothing: once the page opens again and the Whombat's own session says the person owns it,
 * they pick it with Use, a tap of its own. A choice that stops answering is shown as it is, never swapped for another
 * Whombat. Nothing picked keeps Ask as it always was (pick a Whombat each time); Off hides it.
 *
 * An owner's or admin's choice is kept by the Home box where it can (Home API 2.47), so the phone and their other
 * browsers show it too; until the Home box answers, the page shows it as being checked and changes nothing.
 *
 * Opened with `?setup` right after claiming a home, it is the optional last step: Skip goes to the home and isn't
 * offered again. The owner also sees the assistant the Home box itself can run, for a home with no Whombat.
 *
 * Opened from a Whombat Inbox's Ask, it also says where a question starts: Energy and a device's page, or a routine
 * right here, each through Home's own form.
 *
 * Someone Home doesn't let ask about this home (a member) sees why once their role is known, and the way back to the
 * home: nothing to pick, connect or allow, so none of their Whombats is read and nothing is kept for them here.
 */
import { createLink, useNavigate, useSearch } from '@tanstack/react-router';
import { WhombatLogo } from '@whombat/brand/logo';
import {
  fillWords,
  HOME_AGENT_RIGHTS,
  type HomeAgentAvailability,
  type HomeAgentCandidate,
  type HomeAgentLinkKey,
  type HomeAgentResolved,
  type HomeAgentRights,
  type HomeAskStart,
  homeAgentAllows,
  homeAssistantPageWords,
  homeBoxName,
  homeMayAsk,
  homeQuestionWords,
} from '@whombat/client/home-box-app';
import {
  type HomeAgentLinkView,
  homeAgentLinkWords,
  useBringAlong,
  useHomeAgentLink,
} from '@whombat/client/home-box-app/react';
import { CalendarClock, Lock, type LucideIcon, Plug, Zap } from 'lucide-react';
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button, ButtonLink } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { StatusDot } from '../../components/StatusDot';
import { Toggle } from '../../components/Toggle';
import { useWebI18n } from '../../i18n/provider';
import {
  noteWebHomeAgentReopen,
  takeWebHomeAgentReopen,
  useWebHomeAgentConnect,
  webHomeAgentPasskeyList,
  webHomeAgentReopen,
} from './agentConnect';
import { webHomeAgentLinks } from './agentLinks';
import { BringAssistant, BringChosen } from './connect/BringAssistant';
import { useBringWay, useWebBring } from './connect/bring';
import { type HomeBoxHere, useHomeBoxHere } from './context';
import { useHomeFrameAccount } from './frameAccount';
import { HomeAssistantHost } from './HomeAssistantHost';
import a from './HomeAssistantPage.module.css';
import s from './HomePeoplePage.module.css';
import { HomeAsk } from './HomeQuestion';
import { useHomeAssistantSources } from './useHomeAssistantSources';

const RouterButtonLink = createLink(ButtonLink);

export function HomeAssistantPage() {
  const here = useHomeBoxHere();
  const { tag } = useWebI18n();
  if (!here) return null;
  // The role the session says, or the last one it said while it opens again.
  const role = here.role ?? here.away.role;
  // A saved Home screen can be readable before the session tells us who is here.
  // Leave the connection status to the shell and defer all assistant discovery.
  if (!role)
    return (
      <div className={s.page} aria-busy="true">
        <h1 className={s.title}>{homeAgentLinkWords(tag).title}</h1>
      </div>
    );
  return (
    <div className={s.scroll}>
      {!homeMayAsk(role) ? (
        <NotAllowed key={here.box} here={here} />
      ) : (
        <Assistant key={here.box} here={here} />
      )}
    </div>
  );
}

/**
 * The page for someone Home doesn't let ask about this home: why, and the way back to the home. No hook here reads
 * their Whombats, the account's list or a passkey list, and nothing writes a choice for them.
 */
function NotAllowed({ here }: { here: HomeBoxHere }) {
  const { tag } = useWebI18n();
  const p = useMemo(() => homeAssistantPageWords(tag), [tag]);
  const w = useMemo(() => homeAgentLinkWords(tag), [tag]);
  const titleId = useId();
  const home = homeBoxName(here.entry);
  return (
    <div className={s.page} data-home-assistant-page="" data-home-assistant-role="">
      <header>
        <h1 id={titleId} className={s.title}>
          {w.title}
        </h1>
        <p className={s.lead}>{fillWords(p.member.lead, { home })}</p>
      </header>
      <section className={s.section} aria-labelledby={`${titleId}-ask`} data-home-assistant-ask="role">
        <h2 id={`${titleId}-ask`} className={s.label}>
          {p.ask.title}
        </h2>
        <div className={s.card}>
          <div className={s.row}>
            <span className={s.tile} aria-hidden="true">
              <Icon icon={Lock} size={16} />
            </span>
            <div className={s.rowMain}>
              <span className={s.rowTitle}>{p.ask.role}</span>
              <span className={s.rowMeta}>{p.member.help}</span>
            </div>
            <div className={s.rowButtons}>
              <RouterButtonLink
                size="sm"
                variant="secondary"
                to={here.base as never}
                data-home-assistant-leave=""
              >
                {fillWords(p.setup.next, { home })}
              </RouterButtonLink>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

const TONE: Record<HomeAgentAvailability, 'ok' | 'warn' | 'mut'> = {
  ready: 'ok',
  checking: 'mut',
  connecting: 'mut',
  closed: 'mut',
  unreachable: 'warn',
  not_owner: 'mut',
  unsupported: 'warn',
};

/**
 * Whose choice this is: the home and the person the Home box's session names. It stays while the session drops for a
 * moment, so the page doesn't flicker back to nothing; another person in this browser is another choice.
 */
function useWho(here: HomeBoxHere): HomeAgentLinkKey | null {
  const last = useRef<HomeAgentLinkKey | null>(null);
  if (here.state.phase === 'open') {
    const person = here.state.you.person;
    if (last.current?.home !== here.box || last.current.person !== person)
      last.current = { home: here.box, person };
  }
  return last.current?.home === here.box ? last.current : null;
}

function Assistant({ here }: { here: HomeBoxHere }) {
  const { tag } = useWebI18n();
  const p = useMemo(() => homeAssistantPageWords(tag), [tag]);
  const account = useHomeFrameAccount();
  // Signed in to the account or not: a browser with the person's signed passkey list can connect what that list names.
  const frame = account?.whombats ?? null;
  const search = useSearch({ strict: false }) as { setup?: unknown; use?: string };
  const setup = Boolean(search.setup);
  const home = homeBoxName(here.entry);
  const who = useWho(here);
  const { sources, subscribe, known, hold } = useHomeAssistantSources(here.hub);
  const [canPrepare, setCanPrepare] = useState(false);
  const connect = useWebHomeAgentConnect(frame, canPrepare);
  // Spread, so the page reads the same with a client that doesn't take the Home box's connection yet.
  const kept = { connection: here.connection };
  const view = useHomeAgentLink({
    ...kept,
    who,
    store: webHomeAgentLinks(),
    sources,
    subscribe,
    known,
    passkey: webHomeAgentPasskeyList,
    homes: () => here.hub.entries().map((e) => e.box),
    hold,
    ...(frame?.directory && { directory: frame.directory }),
    ...(connect && { connect }),
    // Connect only lets this browser in: the person picks the Whombat with a tap of its own, over the choice as it is then.
    pickAfterConnect: false,
    onConnected: () => {
      // The page opens again so the app holding the person's Whombats opens the new one; it explains how to pick there.
      if (who) noteWebHomeAgentReopen(who);
      webHomeAgentReopen();
    },
    locale: tag,
  });
  const { w, discovery, resolved, link } = view;
  const closedHere = discovery.candidates.some((c) => c.availability === 'closed');
  useEffect(() => setCanPrepare(closedHere), [closedHere]);

  // What the person just did, said once for screen readers and under the page's title.
  const [told, setTold] = useState<string | null>(null);

  // The account site reopens its enrolled session after Connect. A follower tab may need Look again.
  // Only that explicit tap may ask the pool to open sessions with all the person's other Whombats.
  const resumed = useRef(false);
  useEffect(() => {
    if (!who || resumed.current) return;
    resumed.current = true;
    if (!takeWebHomeAgentReopen(who)) return;
    setTold(fillWords(p.told.connected, { ready: w.availability.ready, look: w.look }));
  }, [who, p, w]);

  const chosenDevice = link?.kind === 'chosen' ? link.pin.device : null;
  // The one the person is about to choose, with what comes along from it, is an entry of its own in the browser's history.
  const using = search.use ? (discovery.candidates.find((c) => c.device === search.use) ?? null) : null;
  const { props: sides } = useWebBring(here);
  const bring = useBringAlong({ ...sides, device: search.use ?? chosenDevice });
  const openWay = useBringWay(here);
  const navigate = useNavigate();
  const choose = async (c: HomeAgentCandidate) => {
    const did = await view.choose(c.id);
    if (did) setTold(fillWords(p.told.chosen, { assistant: c.assistantName ?? c.name, name: c.name }));
    return did;
  };
  const pick = async (c: HomeAgentCandidate) => {
    setTold(null);
    // What it is connected to can come along, so that is said before the yes.
    if (c.device && (bring.access === 'ready' || bring.access === 'checking'))
      return void navigate({
        to: '.',
        search: { ...(setup && { setup: true }), use: c.device },
      } as never);
    await choose(c);
  };
  const goHome = () => void navigate({ to: here.base as never });
  const titleId = useId();
  const owner = here.role === 'owner';
  // The owner's way from the Home box's own assistant to picking one of their Whombats: that section, in view.
  const whombatsRef = useRef<HTMLElement>(null);
  const toWhombats = () => {
    whombatsRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    whombatsRef.current?.focus({ preventScroll: true });
  };
  // Nothing changes while the Home box keeps the choice and hasn't said what it is.
  const waiting = view.sync === 'waiting';
  const blocked = view.busy || waiting || !who;
  // The account's list that couldn't be read says so, with the way to read it again, never an endless Looking.
  const listFailed = discovery.directory === 'failed';
  const failedLine = fillWords(p.directoryFailed, { look: w.look });
  // A Whombat not connected here that this browser can't connect: what would let it (no frame, or no passkeys here).
  const stuck = discovery.candidates.some((c) => c.availability === 'closed' && !view.canConnect(c));
  const stuckWhy = frame && !connect ? 'passkey' : 'signIn';

  if (using)
    return (
      <div className={s.page} data-home-assistant-page="use">
        <BringAssistant
          key={using.id}
          bring={bring}
          home={home}
          whombat={using.name}
          assistant={using.assistantName ?? using.name}
          choose={() => choose(using)}
          openWay={openWay}
          leave={() => {
            bring.close();
            void navigate({ to: '.', search: setup ? { setup: true } : {}, replace: true } as never);
          }}
        />
      </div>
    );

  return (
    <div className={s.page} data-home-assistant-page="" data-setup={setup ? '' : undefined}>
      <header>
        {setup ? <p className={cx(s.label, a.kicker)}>{p.setup.kicker}</p> : null}
        <h1 id={titleId} className={s.title}>
          {setup ? fillWords(p.setup.title, { home }) : w.title}
        </h1>
        <p className={s.lead}>{setup ? p.setup.lead : p.lead}</p>
        <p className={a.told} role="status" aria-live="polite" data-home-assistant-told="">
          {view.problem ? '' : (told ?? '')}
        </p>
      </header>

      {view.problem ? (
        <p className={a.problem} role="alert" data-home-assistant-problem={view.problem}>
          {w.problem[view.problem]}
        </p>
      ) : null}

      <section className={s.section} aria-labelledby={`${titleId}-now`}>
        <h2 id={`${titleId}-now`} className={s.label}>
          {p.section.now}
        </h2>
        <Current view={view} resolved={resolved} p={p} />
      </section>

      {chosenDevice ? <BringChosen bring={bring} openWay={openWay} /> : null}

      {link?.kind === 'chosen' ? (
        <section className={s.section} aria-labelledby={`${titleId}-rights`}>
          <h2 id={`${titleId}-rights`} className={s.label}>
            {fillWords(w.rights.title, { assistant: link.pin.assistantName ?? link.pin.name })}
          </h2>
          <div className={cx(s.card, a.rights)} data-home-assistant-rights="">
            {HOME_AGENT_RIGHTS.map((right) => (
              <RightSwitch
                key={right}
                right={right}
                title={w.rights[right].title}
                detail={w.rights[right].detail}
                checked={link.rights[right]}
                disabled={blocked}
                onChange={(on) => view.setRight(right, on)}
              />
            ))}
          </div>
        </section>
      ) : null}

      {setup ? null : <AskHere here={here} view={view} resolved={resolved} p={p} titleId={titleId} />}

      <section
        ref={whombatsRef}
        tabIndex={-1}
        className={cx(s.section, a.target)}
        aria-labelledby={`${titleId}-whombats`}
        data-home-assistant-section="whombats"
      >
        <div className={s.sectionHead}>
          <h2 id={`${titleId}-whombats`} className={s.label}>
            {p.section.whombats}
          </h2>
          <Button
            size="sm"
            variant="ghost"
            disabled={view.busy}
            onClick={view.look}
            data-home-assistant-look=""
          >
            {w.look}
          </Button>
        </div>
        <p
          className={s.hint}
          aria-live="polite"
          data-home-assistant-state={discovery.state}
          data-home-assistant-directory={listFailed ? 'failed' : undefined}
        >
          {listFailed && discovery.state === 'looking' ? failedLine : w.state[discovery.state]}
        </p>
        {discovery.candidates.length > 0 ? (
          <div className={s.card} data-home-assistant-whombats="">
            {discovery.candidates.map((c) => (
              <Candidate
                key={c.id}
                c={c}
                view={view}
                p={p}
                inUse={c.device !== null && c.device === chosenDevice}
                disabled={blocked}
                onPick={() => void pick(c)}
              />
            ))}
          </div>
        ) : null}
        {listFailed && discovery.state !== 'looking' ? (
          <p className={a.note} data-home-assistant-directory="failed">
            {failedLine}
          </p>
        ) : null}
        {discovery.candidates.some((c) => view.canConnect(c)) ? (
          <p className={a.note} data-home-assistant-connect-note="">
            {fillWords(p.connectNote, { ready: w.availability.ready })}
          </p>
        ) : null}
        {stuck ? (
          <p className={a.note} data-home-assistant-closed-help={stuckWhy}>
            {fillWords(p.closed[stuckWhy], { closed: w.availability.closed, look: w.look })}
          </p>
        ) : null}
        {account && !account.signedIn ? (
          <div className={a.offer} data-home-assistant-sign-in="">
            <span>{p.signIn.line}</span>
            <Button size="sm" variant="secondary" onClick={account.onAccount}>
              {p.signIn.button}
            </Button>
          </div>
        ) : frame?.add && discovery.state === 'none' ? (
          <div className={a.offer} data-home-assistant-get="">
            <span>{p.get.line}</span>
            <Button size="sm" variant="secondary" onClick={frame.add}>
              {p.get.button}
            </Button>
          </div>
        ) : null}
      </section>

      {/* The owner's assistant on the Home box itself (Home API 2.47), for a home with no Whombat of its own. */}
      {owner ? <HomeAssistantHost connection={here.connection} onPickAssistant={toWhombats} /> : null}

      <section className={s.section} aria-labelledby={`${titleId}-ways`}>
        <h2 id={`${titleId}-ways`} className={s.label}>
          {p.section.ways}
        </h2>
        <div className={s.card} data-home-assistant-ways="">
          <Way
            title={w.manual}
            detail={p.ways.manual}
            current={resolved?.kind === 'manual'}
            p={p}
            disabled={blocked}
            onChoose={() => {
              view.manual();
              setTold(p.told.manual);
            }}
            data="manual"
          />
          <Way
            title={p.now.off}
            detail={p.ways.off}
            current={resolved?.kind === 'off'}
            p={p}
            disabled={blocked}
            onChoose={() => {
              view.off();
              setTold(p.told.off);
            }}
            data="off"
          />
        </div>
      </section>

      <p className={a.privacy}>{w.privacy}</p>

      {setup ? (
        <footer className={a.footer} data-home-assistant-setup="">
          {link?.kind === 'unset' || link === null ? (
            <>
              <span className={a.note}>{p.ways.skip}</span>
              <Button
                size="xl"
                variant="secondary"
                disabled={!who}
                onClick={() => {
                  // Not known yet: the home opens and the step simply isn't kept as skipped.
                  if (!waiting) view.skip();
                  goHome();
                }}
                data-home-assistant-skip=""
              >
                {w.skip}
              </Button>
            </>
          ) : (
            <Button size="xl" variant="primary" onClick={goHome} data-home-assistant-next="">
              {fillWords(p.setup.next, { home })}
            </Button>
          )}
        </footer>
      ) : null}
    </div>
  );
}

type PageWords = ReturnType<typeof homeAssistantPageWords>;

/** A routine starts on this page, in Home's own form: the person picks the rooms there and reviews what goes. */
const ROUTINE: HomeAskStart = { kind: 'rule' };

/**
 * Where a question about this home starts, for someone who came here to ask. Energy and a device carry their own Ask,
 * where the person picks the day or the device; a routine starts right here. Each opens Home's own form, which shows
 * exactly what goes before anything does. The rows show only where that form opens: not while Ask is off or the chosen
 * Whombat is away, not past what it may do here, and not for someone Home doesn't let ask. The links name the page and
 * nothing else.
 */
function AskHere({
  here,
  view,
  resolved,
  p,
  titleId,
}: {
  here: HomeBoxHere;
  view: HomeAgentLinkView;
  resolved: HomeAgentResolved | null;
  p: PageWords;
  titleId: string;
}) {
  const { tag } = useWebI18n();
  const q = useMemo(() => homeQuestionWords(tag), [tag]);
  const { w, discovery } = view;
  // Nothing until the session and the choice are known, and nothing where this app has no Ask at all.
  if (here.state.phase !== 'open' || !resolved || resolved.kind === 'waiting' || !here.hub.assistantSources)
    return null;
  let state: 'rows' | 'off' | 'away' | 'none' | 'role';
  let rights: HomeAgentRights | null = null;
  if (!homeMayAsk(here.role)) state = 'role';
  else if (resolved.kind === 'off') state = 'off';
  else if (resolved.kind === 'manual') {
    if (discovery.candidates.some((c) => c.availability === 'ready')) state = 'rows';
    else if (discovery.state === 'looking') return null;
    else state = 'none';
  } else if (resolved.kind === 'ready') {
    state = 'rows';
    rights = resolved.rights;
  } else state = 'away';
  const pin = 'pin' in resolved ? resolved.pin : null;
  const names = { name: pin?.name ?? '', assistant: pin?.assistantName ?? pin?.name ?? '' };
  const heading = (
    <h2 id={`${titleId}-ask`} className={s.label}>
      {p.ask.title}
    </h2>
  );
  if (state !== 'rows') {
    const note =
      state === 'off'
        ? fillWords(p.ask.off, { manual: w.manual })
        : state === 'away'
          ? fillWords(p.ask.away, names)
          : p.ask[state];
    return (
      <section className={s.section} aria-labelledby={`${titleId}-ask`} data-home-assistant-ask={state}>
        {heading}
        <p className={s.hint}>{note}</p>
      </section>
    );
  }
  // What the chosen assistant may help with here; picking a Whombat each time narrows nothing until the form.
  const allows = (...topics: string[]) => !rights || topics.some((t) => homeAgentAllows(rights, t));
  const energy = allows('energy');
  const device = allows('device', 'control');
  const routine = allows('routine', 'rule');
  const missing = !energy || !device ? 'read' : routine ? null : 'suggest';
  const ask = { ask: q.ask };
  const deviceDetail = fillWords(p.ask.device, { ...ask, readings: q.readings });
  return (
    <section className={s.section} aria-labelledby={`${titleId}-ask`} data-home-assistant-ask={state}>
      {heading}
      {energy || device || routine ? (
        <>
          <p className={s.hint}>{p.ask.lead}</p>
          <div className={s.card} data-home-assistant-ask-rows="">
            {energy ? (
              <AskRow icon={Zap} title={q.topics.energy} detail={fillWords(p.ask.energy, ask)} data="energy">
                <RouterButtonLink
                  size="sm"
                  variant="secondary"
                  to={`${here.base}/energy` as never}
                  data-home-assistant-ask-open="energy"
                >
                  {p.ask.openEnergy}
                </RouterButtonLink>
              </AskRow>
            ) : null}
            {device ? (
              <AskRow icon={Plug} title={q.topics.device} detail={deviceDetail} data="device">
                <RouterButtonLink
                  size="sm"
                  variant="secondary"
                  to={`${here.base}/devices` as never}
                  data-home-assistant-ask-open="device"
                >
                  {p.ask.openDevices}
                </RouterButtonLink>
              </AskRow>
            ) : null}
            {routine ? (
              <AskRow
                icon={CalendarClock}
                title={q.topics.routine}
                detail={p.ask.routine}
                also={p.ask.alarm}
                data="routine"
              >
                <HomeAsk start={ROUTINE} />
              </AskRow>
            ) : null}
          </div>
        </>
      ) : null}
      {missing ? (
        <p className={a.note} data-home-assistant-ask-limit={missing}>
          {fillWords(p.ask[missing], { ...names, right: w.rights[missing].title })}
        </p>
      ) : null}
    </section>
  );
}

/** One place a question starts: what it helps with, an example and how, and the way there. */
function AskRow({
  icon,
  title,
  detail,
  also,
  data,
  children,
}: {
  icon: LucideIcon;
  title: string;
  detail: string;
  also?: string;
  data: string;
  children: ReactNode;
}) {
  return (
    <div className={s.row} data-home-assistant-ask-row={data}>
      <span className={s.tile} aria-hidden="true">
        <Icon icon={icon} size={16} />
      </span>
      <div className={s.rowMain}>
        <span className={s.rowTitle}>{title}</span>
        <span className={s.rowMeta}>{detail}</span>
        {also ? <span className={s.rowMeta}>{also}</span> : null}
      </div>
      <div className={s.rowButtons}>{children}</div>
    </div>
  );
}

/** The choice for this home as it stands now: never another Whombat in its place. */
function Current({
  view,
  resolved,
  p,
}: {
  view: HomeAgentLinkView;
  resolved: HomeAgentResolved | null;
  p: PageWords;
}) {
  const { w } = view;
  if (!resolved)
    return (
      <div className={cx(s.card, a.current)} aria-busy="true" data-home-assistant-now="waiting">
        <div className={s.row}>
          <div className={s.rowMain}>
            <span className={s.rowMeta}>{w.availability.checking}</span>
          </div>
        </div>
      </div>
    );
  let title: string;
  let line: string;
  let tone: 'ok' | 'warn' | 'mut' = 'mut';
  let action: { label: string; run: () => void } | null = null;
  switch (resolved.kind) {
    case 'manual':
      title = p.now.manual;
      line = w.resolved.manual;
      break;
    case 'off':
      title = p.now.off;
      line = w.resolved.off;
      break;
    default: {
      const { pin } = resolved;
      title = fillWords(w.chosen, { assistant: pin.assistantName ?? pin.name, name: pin.name });
      const names = { name: pin.name };
      if (resolved.kind === 'ready') {
        line = w.availability.ready;
        tone = 'ok';
      } else {
        line = fillWords(w.resolved[resolved.kind], names);
        tone = resolved.kind === 'waiting' ? 'mut' : 'warn';
        if (resolved.kind === 'closed' && view.canConnect(resolved.candidate)) {
          const id = resolved.candidate.id;
          action = { label: w.connect, run: () => void view.connect(id) };
        } else if (resolved.kind === 'unreachable' || resolved.kind === 'waiting') {
          action = { label: w.look, run: view.look };
        }
      }
    }
  }
  return (
    <div className={cx(s.card, a.current)} data-home-assistant-now={resolved.kind}>
      <div className={s.row}>
        <span className={s.tile} aria-hidden="true">
          <WhombatLogo height={16} />
        </span>
        <div className={s.rowMain}>
          <span className={s.rowTitle}>{title}</span>
          <span className={cx(s.rowMeta, a.meta)}>
            {resolved.kind === 'manual' || resolved.kind === 'off' ? null : (
              <StatusDot tone={tone} label={null} />
            )}
            <span className={tone === 'warn' ? a.warn : undefined}>{line}</span>
          </span>
        </div>
        {action ? (
          <div className={s.rowButtons}>
            <Button size="sm" variant="secondary" disabled={view.busy} onClick={action.run}>
              {action.label}
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** One of the person's Whombats: how it is now, and the one thing the person can do with it here. */
function Candidate({
  c,
  view,
  p,
  inUse,
  disabled,
  onPick,
}: {
  c: HomeAgentCandidate;
  view: HomeAgentLinkView;
  p: PageWords;
  inUse: boolean;
  disabled: boolean;
  onPick: () => void;
}) {
  const { w } = view;
  const tone = TONE[c.availability];
  const state = w.availability[c.availability];
  const canConnect = view.canConnect(c);
  return (
    <div className={s.row} data-home-assistant-whombat={c.id} data-availability={c.availability}>
      <span className={s.tile} aria-hidden="true">
        <WhombatLogo height={16} />
      </span>
      <div className={s.rowMain}>
        <span className={s.rowTitle}>
          {c.name}
          {inUse ? <span className={s.chip}>{p.inUse}</span> : null}
        </span>
        <span className={cx(s.rowMeta, a.meta)}>
          <StatusDot tone={tone} label={null} />
          <span className={tone === 'warn' ? a.warn : undefined}>
            {c.assistantName ? `${c.assistantName} · ${state}` : state}
          </span>
        </span>
      </div>
      <div className={s.rowButtons}>
        {c.availability === 'ready' && !inUse ? (
          <Button
            size="sm"
            variant="primary"
            className={s.filled}
            disabled={disabled}
            onClick={onPick}
            aria-label={`${fillWords(w.use, { assistant: c.assistantName ?? c.name })} · ${c.name}`}
          >
            {fillWords(w.use, { assistant: c.assistantName ?? c.name })}
          </Button>
        ) : c.availability === 'closed' && canConnect ? (
          <Button
            size="sm"
            variant="secondary"
            disabled={disabled}
            onClick={() => void view.connect(c.id)}
            aria-label={`${w.connect} · ${c.name}`}
          >
            {w.connect}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * One of the assistant's rights for this home: its name over what it allows, and its switch. While a change is on its
 * way to the Home box, or the choice isn't known, the switch shows disabled and the row stops looking tappable.
 */
function RightSwitch({
  right,
  title,
  detail,
  checked,
  disabled,
  onChange,
}: {
  right: string;
  title: string;
  detail: string;
  checked: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className={a.right}
      data-home-assistant-right={right}
      data-disabled={disabled ? '' : undefined}
    >
      <span className={a.rightText}>
        <span id={`${id}-title`} className={a.rightTitle}>
          {title}
        </span>
        <span id={`${id}-detail`} className={a.rightDetail}>
          {detail}
        </span>
      </span>
      <Toggle
        id={id}
        size="sm"
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-detail`}
      />
    </label>
  );
}

function Way({
  title,
  detail,
  current,
  p,
  disabled,
  onChoose,
  data,
}: {
  title: string;
  detail: string;
  current: boolean;
  p: PageWords;
  disabled: boolean;
  onChoose: () => void;
  data: string;
}) {
  return (
    <div className={s.row} data-home-assistant-way={data}>
      <div className={s.rowMain}>
        <span className={s.rowTitle}>
          {title}
          {current ? <span className={s.chip}>{p.inUse}</span> : null}
        </span>
        <span className={s.rowMeta}>{detail}</span>
      </div>
      {current ? null : (
        <div className={s.rowButtons}>
          <Button size="sm" variant="secondary" disabled={disabled} onClick={onChoose} aria-label={title}>
            {p.ways.choose}
          </Button>
        </div>
      )}
    </div>
  );
}
