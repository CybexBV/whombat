/**
 * A Whombat assistant on the Home machine itself, on the home's assistant page on the web (Home API 2.47,
 * `assistant.host`): how it stands, why the machine can't run it, and the owner's approval of one step (set it up,
 * start, stop, keep it off, or clear a first setup that didn't finish), answered with a short code they type at the
 * machine's console. Clearing says what it erases, what it never touches and that it can't be undone before the code. Once it runs, the page
 * walks through an ordinary Whombat's setup on the account site; once it is installed, how to move it to a Whombat of
 * its own later with Whombat's own whole backup and Bring back.
 *
 * Only the owner sees it, from 2.47, and approves only on the home network. Nothing is read again by itself: the status
 * is read when the page opens and when the owner presses Check again. The code shows only in the approval's sheet, big
 * for the eye and digit by digit for a screen reader; it is never put in a link, an attribute, storage or a log, and it
 * goes when it runs out, when the sheet closes and when the session changes. The links name pages only.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type AssistantHostPurpose,
  fillWords as fill,
  type HomeAssistantHostLinks,
  type HomeAssistantHostView,
  type HomeAssistantHostWords,
  type HomeConnection,
  homeAssistantHostApproval,
  homeAssistantHostConsoleSteps,
  homeAssistantHostGroups,
  homeAssistantHostLeft,
  homeAssistantHostLinks,
  homeAssistantHostMayMoveOff,
  homeAssistantHostMove,
  homeAssistantHostSaidText,
  homeAssistantHostSetup,
  homeAssistantHostSpelled,
  homeAssistantHostView,
  homeAssistantHostWords,
} from '@whombat/client/home-box-app';
import { type HomeAssistantHostFlow, useHomeAssistantHost } from '@whombat/client/home-box-app/react';
import {
  CircleAlert,
  CircleCheck,
  ExternalLink,
  Hourglass,
  House,
  KeyRound,
  ShieldCheck,
  TriangleAlert,
  Usb,
  WifiOff,
} from 'lucide-react';
import { type ReactNode, useEffect, useId, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import hs from '../homeBox/Household.module.css';
import {
  Announcer,
  Button,
  Card,
  MoreButton,
  Notice,
  Sheet,
  useAnnouncer,
  useHouseholdOptions,
} from '../homeBox/householdParts';
import x from './HomeAssistantHost.module.css';

/** The step whose sheet is open, and the revision of the words it shows. */
interface Approving {
  purpose: AssistantHostPurpose;
  seen: string | null;
  changed: boolean;
}

/** The links on this website: its own pages, opened in a new tab so this page and its sheet stay as they are. */
function webLinks(): HomeAssistantHostLinks {
  return homeAssistantHostLinks(typeof window === 'undefined' ? null : window.location.origin);
}

function OutLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      className={cx(hs.button, x.out)}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      referrerPolicy="no-referrer"
    >
      {children}
      <Icon icon={ExternalLink} size={16} />
    </a>
  );
}

/** The status's dot and its words: the dot is decoration, the words say it. */
function StatePill({ view }: { view: HomeAssistantHostView }) {
  return (
    <span className={x.pill} data-assistant-host-badge={view.state}>
      <span className={x.dot} data-tone={view.tone} aria-hidden="true" />
      {view.badge}
    </span>
  );
}

/** What the last approval came to, said once; a problem as an alert. */
function Said({ flow, o }: { flow: HomeAssistantHostFlow; o: HomeViewOptions }) {
  if (flow.step.step !== 'idle' || !flow.step.said) return null;
  const shown = homeAssistantHostSaidText(flow.step.said, o);
  return (
    <Notice
      icon={shown.alert ? CircleAlert : CircleCheck}
      role={shown.alert ? 'alert' : 'status'}
      tone={shown.alert ? 'warn' : undefined}
      data={`assistant-host-${flow.step.said.kind}`}
    >
      {shown.text}
    </Notice>
  );
}

/** The sheet for one step: what it does (an install's disclosure), then the code to type at the machine. */
function ApprovalSheet({
  flow,
  purpose,
  seen,
  changed,
  w,
  o,
  onClose,
}: {
  flow: HomeAssistantHostFlow;
  purpose: AssistantHostPurpose;
  seen: string | null;
  /** What the machine says changed since the sheet opened: the owner reads it again before approving. */
  changed: boolean;
  w: HomeAssistantHostWords;
  o: HomeViewOptions;
  onClose: () => void;
}) {
  const status = flow.status;
  const step = flow.step;
  const code = step.step === 'code' && step.code.purpose === purpose ? step.code : null;
  const asking = step.step === 'asking';
  const approval = status ? homeAssistantHostApproval(status, purpose, o) : null;
  const keys = homeAssistantHostConsoleSteps(o, purpose);
  // Closing while a code shows puts it away; an approval on its way finishes first.
  const close = () => {
    if (asking) return;
    if (code) flow.hide();
    onClose();
  };
  return (
    <Sheet
      open
      onClose={close}
      title={approval?.title ?? w.title}
      step={code ? 'code' : 'approve'}
      pinActions
      data="assistant-host"
      actions={
        code ? (
          <Button primary onClick={close}>
            {w.act.done}
          </Button>
        ) : (
          <>
            <Button onClick={close} disabled={asking}>
              {w.act.cancel}
            </Button>
            <Button
              primary
              icon={KeyRound}
              onClick={() => void flow.authorize(purpose, seen)}
              disabled={asking || !flow.mayApprove(purpose)}
            >
              {asking ? w.act.asking : w.act.code}
            </Button>
          </>
        )
      }
    >
      {code ? (
        <div className={x.flow} data-assistant-host-code="">
          <ol className={x.steps}>
            <li className={x.step}>
              <span className={x.stepTitle}>{keys.console}</span>
              <span className={x.hint}>{keys.keys}</span>
            </li>
            <li className={x.step}>
              <span className={x.stepTitle}>{keys.type}</span>
              {/* Big and grouped for the eye; a screen reader hears it digit by digit. */}
              <span className={x.code} aria-hidden="true">
                {homeAssistantHostGroups(code.code)}
              </span>
              <span className={hs.sr}>{homeAssistantHostSpelled(code.code, o)}</span>
              <span className={x.hint} data-assistant-host-ends="">
                {fill(w.code.ends, { left: homeAssistantHostLeft(code.expires, flow.now) })} ·{' '}
                {fill(w.code.tries, { attempts: String(code.attempts) })}
              </span>
            </li>
            <li className={x.step}>
              <span className={x.stepTitle}>{keys.after}</span>
            </li>
          </ol>
          <Notice icon={ShieldCheck} data="assistant-host-private">
            {w.code.private}
          </Notice>
        </div>
      ) : (
        <div className={x.flow} data-assistant-host-approve={purpose}>
          <p className={x.muted}>{approval?.lead}</p>
          <ul className={x.facts} data-assistant-host-facts="">
            {approval?.facts.map((fact) => (
              <li key={fact}>{fact}</li>
            ))}
          </ul>
          {approval?.final ? (
            <Notice icon={TriangleAlert} tone="bad" data="assistant-host-final">
              {approval.final}
            </Notice>
          ) : null}
          {approval?.usb ? (
            <div className={x.usb} data-assistant-host-usb="">
              <Icon icon={Usb} size={20} />
              <div className={x.usbText}>
                <span className={x.stepTitle}>{approval.usb.title}</span>
                <span className={x.hint}>{approval.usb.line}</span>
                <OutLink href={approval.usb.href}>{approval.usb.link}</OutLink>
              </div>
            </div>
          ) : null}
          {asking ? (
            <p className={x.muted} role="status">
              {w.act.asking}
            </p>
          ) : flow.step.step === 'idle' && flow.step.said ? (
            <Said flow={flow} o={o} />
          ) : changed ? (
            <Notice icon={CircleAlert} role="alert" tone="warn" data="assistant-host-changed">
              {w.said.stale}
            </Notice>
          ) : null}
        </div>
      )}
    </Sheet>
  );
}

/** After it first runs: an ordinary Whombat's setup on the account site, then picking it for this home. */
function SetupCard({
  links,
  w,
  o,
  onPickAssistant,
}: {
  links: HomeAssistantHostLinks;
  w: HomeAssistantHostWords;
  o: HomeViewOptions;
  onPickAssistant?: () => void;
}) {
  const setup = homeAssistantHostSetup(links, o);
  return (
    <Card title={setup.title} data="assistant-host-setup">
      <p>{setup.lead}</p>
      <ol className={cx(x.steps, x.cardSteps)}>
        {setup.steps.map((s) => (
          <li key={s.key} className={x.step} data-assistant-host-setup-step={s.key}>
            <span>{s.text}</span>
            {'link' in s ? <OutLink href={s.link.href}>{s.link.label}</OutLink> : null}
            {s.key === 'pick' && onPickAssistant ? (
              <Button onClick={onPickAssistant}>{w.act.pick}</Button>
            ) : null}
          </li>
        ))}
      </ol>
      {onPickAssistant ? null : <p className={x.muted}>{w.pickLater}</p>}
    </Card>
  );
}

/**
 * Moving it to a Whombat of its own: a whole backup away from this machine and a way back in, then this one kept off,
 * then Bring back on the new one. Keeping it off is offered only once the owner ticked both.
 */
function MoveCard({
  flow,
  links,
  w,
  o,
  onKeepOff,
  onPickAssistant,
}: {
  flow: HomeAssistantHostFlow;
  links: HomeAssistantHostLinks;
  w: HomeAssistantHostWords;
  o: HomeViewOptions;
  onKeepOff: () => void;
  onPickAssistant?: () => void;
}) {
  const move = homeAssistantHostMove(links, o);
  const [ready, setReady] = useState({ backup: false, key: false });
  const ids = useId();
  const off = flow.status?.state === 'disabled';
  const mayOff = flow.place === 'approve' && homeAssistantHostMayMoveOff(flow.status, ready);
  return (
    <Card title={move.title} data="assistant-host-move">
      <p>{move.lead}</p>
      <details className={cx(hs.details, x.details)}>
        <summary className={hs.summary}>{move.show}</summary>
        <ol className={cx(x.steps, x.cardSteps)}>
          <li className={x.step} data-assistant-host-move-step="backup">
            <span>{move.backup.text}</span>
            <OutLink href={move.backup.link.href}>{move.backup.link.label}</OutLink>
          </li>
          <li className={x.step} data-assistant-host-move-step="check">
            <span>{move.check.text}</span>
            <label className={x.tick} htmlFor={`${ids}-backup`}>
              <input
                id={`${ids}-backup`}
                type="checkbox"
                checked={ready.backup}
                onChange={(e) => setReady((r) => ({ ...r, backup: e.target.checked }))}
              />
              {move.check.haveBackup}
            </label>
            <label className={x.tick} htmlFor={`${ids}-key`}>
              <input
                id={`${ids}-key`}
                type="checkbox"
                checked={ready.key}
                onChange={(e) => setReady((r) => ({ ...r, key: e.target.checked }))}
              />
              {move.check.haveKey}
            </label>
          </li>
          <li className={x.step} data-assistant-host-move-step="off">
            <span>{move.off.text}</span>
            {off ? (
              <span className={x.hint}>{move.off.already}</span>
            ) : flow.place === 'approve' ? (
              <>
                <Button onClick={onKeepOff} disabled={!mayOff || !flow.mayApprove('disable')}>
                  {move.off.act}
                </Button>
                {ready.backup && ready.key ? null : <span className={x.hint}>{move.off.first}</span>}
              </>
            ) : (
              <span className={x.hint}>{w.away}</span>
            )}
          </li>
          <li className={x.step} data-assistant-host-move-step="restore">
            <span>{move.restore.text}</span>
            <OutLink href={move.restore.link.href}>{move.restore.link.label}</OutLink>
          </li>
          <li className={x.step} data-assistant-host-move-step="verify">
            <span>{move.verify}</span>
            {onPickAssistant ? <Button onClick={onPickAssistant}>{w.act.pick}</Button> : null}
          </li>
        </ol>
        <Notice icon={ShieldCheck} data="assistant-host-safe">
          {move.safe}
        </Notice>
      </details>
    </Card>
  );
}

/**
 * The assistant on this Home machine, for the home's assistant page. Shows nothing to anyone but the owner, nor on a
 * Home box older than 2.47. `onPickAssistant` takes the owner to the assistant picker on the same page.
 */
export function HomeAssistantHost({
  connection,
  onPickAssistant,
}: {
  connection: HomeConnection;
  onPickAssistant?: () => void;
}) {
  const o = useHouseholdOptions();
  const w = useMemo(() => homeAssistantHostWords(o.locale), [o.locale]);
  const flow = useHomeAssistantHost(connection);
  const links = useMemo(webLinks, []);
  const [sheet, setSheet] = useState<Approving | null>(null);
  const { said, say } = useAnnouncer();
  const status = flow.status;
  const view = useMemo(
    () => (status ? homeAssistantHostView(status, { ...o, now: new Date(flow.now) }) : null),
    [status, o, flow.now],
  );
  // The state, said once to a screen reader whenever it changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: said once per state
  useEffect(() => {
    if (view) say(`${view.badge}. ${view.title}`);
  }, [view?.state]);
  // A step the machine no longer offers closes its sheet, unless its code still shows.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the offers and the place matter
  useEffect(() => {
    if (!sheet || flow.step.step === 'code' || flow.step.step === 'asking') return;
    if (flow.place !== 'approve' || !status?.offers.includes(sheet.purpose)) setSheet(null);
  }, [status?.offers.join(','), flow.place]);

  // What the machine says changed while the sheet is open: the sheet shows the new words and says so, and an approval
  // names the revision of the words now shown.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the revision matters
  useEffect(() => {
    const revision = status?.revision ?? null;
    if (!sheet || flow.step.step !== 'idle' || revision === sheet.seen) return;
    setSheet({ ...sheet, seen: revision, changed: true });
  }, [status?.revision, flow.step.step]);

  if (flow.place === 'older' || flow.place === 'unavailable') return null;
  const ask = (purpose: AssistantHostPurpose) => {
    flow.dismiss();
    setSheet({ purpose, seen: status?.revision ?? null, changed: false });
  };
  const approving = flow.place === 'approve' && flow.open;
  return (
    <div className={hs.root} data-home-assistant-host="">
      <Card title={w.title} data="assistant-host" extra={view ? <StatePill view={view} /> : undefined}>
        <p>{w.lead}</p>
        {view ? (
          <div className={x.state} data-assistant-host-state={view.state}>
            <h3 className={x.stateTitle}>{view.title}</h3>
            <p>{view.line}</p>
            {view.reasons.length > 0 ? (
              <ul className={x.facts} data-assistant-host-reasons="">
                {view.reasons.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            ) : null}
            {view.failure ? (
              <Notice icon={CircleAlert} tone="bad" data="assistant-host-failure">
                {view.failure}
              </Notice>
            ) : null}
            {view.internet || view.downloadsLine ? (
              <ul className={x.facts} data-assistant-host-uses="">
                {view.internet ? <li>{view.internet}</li> : null}
                {view.downloadsLine ? <li>{view.downloadsLine}</li> : null}
              </ul>
            ) : null}
            {view.pending ? (
              <Notice icon={Hourglass} data="assistant-host-pending">
                {view.pending.text} {w.pendingReplaced}
              </Notice>
            ) : null}
            {flow.place === 'status' && flow.open && view.actions.length > 0 ? (
              <Notice icon={House} data="assistant-host-away">
                {w.away}
              </Notice>
            ) : null}
          </div>
        ) : flow.readFailed ? (
          <Notice icon={CircleAlert} role="alert" tone="warn" data="assistant-host-read-failed">
            {w.said.readFailed}
          </Notice>
        ) : flow.reading ? (
          <p className={x.muted} role="status">
            {w.act.checking}
          </p>
        ) : null}
        {flow.open ? null : (
          <Notice icon={WifiOff} data="assistant-host-not-open">
            {w.notOpen}
          </Notice>
        )}
        {sheet ? null : <Said flow={flow} o={o} />}
        <div className={cx(hs.actions, x.actions)}>
          {approving && view
            ? view.actions.map((a) => (
                <Button
                  key={a.purpose}
                  primary={a.primary}
                  onClick={() => ask(a.purpose)}
                  disabled={!flow.mayApprove(a.purpose)}
                >
                  {a.label}
                </Button>
              ))
            : null}
          {view?.state === 'unsupported' && onPickAssistant ? (
            <Button onClick={onPickAssistant}>{w.act.pick}</Button>
          ) : null}
          <MoreButton onClick={flow.check} disabled={!flow.open || flow.reading}>
            {flow.reading ? w.act.checking : w.act.check}
          </MoreButton>
        </div>
        {view?.reported ? <p className={x.meta}>{view.reported}</p> : null}
      </Card>
      {view?.state === 'running' ? (
        <SetupCard links={links} w={w} o={o} {...(onPickAssistant ? { onPickAssistant } : {})} />
      ) : null}
      {view?.installed ? (
        <MoveCard
          flow={flow}
          links={links}
          w={w}
          o={o}
          onKeepOff={() => ask('disable')}
          {...(onPickAssistant ? { onPickAssistant } : {})}
        />
      ) : null}
      {sheet ? (
        <ApprovalSheet
          flow={flow}
          purpose={sheet.purpose}
          seen={sheet.seen}
          changed={sheet.changed}
          w={w}
          o={o}
          onClose={() => setSheet(null)}
        />
      ) : null}
      <Announcer said={said} />
    </div>
  );
}
