/**
 * An incident alert opened from its notification on the web (Home API 2.30, `/homebox/<key>/alerts/<ref>`): what the
 * Home box said to this person, whether it is urgent, the answers it offers and until when, and what became of an
 * answer. Only the person's own session on this Home box opens it; a linked Whombat's pages never do.
 *
 * The answers go away at their close by this browser's clock as well as the Home box's, and while the Home box can't be
 * reached nothing can be sent. An answer that got no reply waits for Send again, which sends the same answer for the
 * same alert; the Home box takes it once. What became of an answer names it as it showed, in the page's language, even
 * after the answered alert offers no answers any more, and once taken it is the one line about the answer: “You
 * answered: …”, not also “Someone has answered this”. When an answer comes back the focus goes to that line (the
 * pressed button is gone or was disabled), where it is heard; when the person moved the focus elsewhere meanwhile it
 * stays there and the line is said instead. The page belongs to one Home box and one alert: another box's page starts
 * afresh and never answers this one.
 */
import { Link, useParams } from '@tanstack/react-router';
import {
  fillWords,
  type HomeAlertAnswer,
  type HomeAlertReplyState,
  type HomeAlertView,
  type HomeOpenedAlert,
  homeAlertAnswerLabel,
  homeAlertOutcome,
  homeAlertPlace,
  homeAlertReplyLine,
  homeAlertsWords,
  homeAlertView,
  homeBoxName,
  homeBoxPath,
  homeIncidentAlertsSpoken,
  type OpenedAlert,
} from '@whombat/client/home-box-app';
import { useHomeAlert, useHomeAlertReply } from '@whombat/client/home-box-app/react';
import { BellRing, CircleAlert, CircleCheck, Clock, Info, Siren, WifiOff } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import { Announcer, Button, Card, Notice, Row, Tag, useAnnouncer } from '../homeBox/householdParts';
import type { HomeBoxHere } from './context';
import { useHomeBoxHere } from './context';
import a from './HomeAlert.module.css';
import s from './HomePeoplePage.module.css';

export function HomeAlertPage() {
  const here = useHomeBoxHere();
  const { ref } = useParams({ strict: false }) as { ref?: string };
  if (!here || !ref) return null;
  // A page of its own for each Home box and alert: nothing of one is ever sent for the other.
  return <HomeAlertScreen key={`${here.box}:${ref}`} here={here} alertRef={ref} />;
}

/** Moves the page on when the answers close, so they go away on time. */
function useClosingClock(closesInMs: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (closesInMs === null) return;
    const id = setTimeout(() => setNow(Date.now()), closesInMs + 50);
    return () => clearTimeout(id);
  }, [closesInMs]);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/** Where the focus goes once something on the page went: what became of an answer, or the alert's title. */
type FocusTo = 'outcome' | 'title';

export function HomeAlertScreen({ here, alertRef }: { here: HomeBoxHere; alertRef: string }) {
  const { tag } = useWebI18n();
  const w = useMemo(() => homeAlertsWords(tag).alert, [tag]);
  const home = homeBoxName(here.entry);
  const fill = (text: string) => fillWords(text, { home });
  const connected = here.state.phase === 'open';
  const older = here.version !== null && !homeIncidentAlertsSpoken(here.version);
  const read = useHomeAlert(here.app, alertRef, connected && !older);
  const reply = useHomeAlertReply(here.app, here.box, alertRef);
  const { said, say } = useAnnouncer();
  const [closesInMs, setClosesInMs] = useState<number | null>(null);
  // The answers this alert offered when one was given here. Once answered the Home box offers none, yet what became of
  // the answer still names it. Only that reply reads them: a reply in another session starts idle and is given afresh.
  const [offered, setOffered] = useState<OpenedAlert['actions']>([]);
  const [focusTo, setFocusTo] = useState<{ to: FocusTo; n: number } | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const outcomeRef = useRef<HTMLDivElement>(null);
  const now = useClosingClock(closesInMs);
  const opened: HomeOpenedAlert | null =
    read.data?.status === 'alert' ? { box: here.box, ref: alertRef, alert: read.data.alert } : null;
  const view: HomeAlertView | null = opened
    ? homeAlertView(opened.alert, { locale: tag, now: new Date(now) })
    : null;
  useEffect(() => setClosesInMs(view?.closesInMs ?? null), [view?.closesInMs]);
  // After the page drew what happened: the line about the answer, else (an answer that can no longer be given) the
  // title, from which the alert reads in order.
  useEffect(() => {
    if (!focusTo) return;
    (focusTo.to === 'outcome' ? (outcomeRef.current ?? titleRef.current) : titleRef.current)?.focus();
  }, [focusTo]);
  const focusSoon = (to: FocusTo) => setFocusTo((was) => ({ to, n: (was?.n ?? 0) + 1 }));
  /** Whether the focus is still on this alert, or went nowhere because the pressed button went or was disabled. */
  const focusHere = () => {
    const at = document.activeElement;
    return !at || at === document.body || !!pageRef.current?.contains(at);
  };

  // The alarm's and the detectors' alerts live on their own cards; this page is only where a lost answer ends up.
  const place = opened ? homeAlertPlace(opened.alert) : null;
  const st = reply.state;
  const outcome = homeAlertOutcome(view, st, offered, { locale: tag });
  /** What came back for an answer is heard where the focus lands, or said when the person is elsewhere. */
  const settled = (done: HomeAlertReplyState, actions: OpenedAlert['actions']) => {
    if (done.status === 'idle' || done.status === 'sending') return;
    if (focusHere()) return focusSoon('outcome');
    const given = actions.find((x) => x.id === done.action);
    const line = given
      ? homeAlertReplyLine(done, homeAlertAnswerLabel(given, { locale: tag }), { locale: tag })
      : null;
    if (line) say(line);
  };
  const answer = async (x: HomeAlertAnswer) => {
    if (!opened) return;
    const actions = opened.alert.actions;
    setOffered(actions);
    settled(await reply.send(opened, x.id), actions);
  };
  const sendAgain = async () => settled(await reply.retry(opened), offered);
  const tryAgain = async () => {
    const out = await read.refetch();
    // The notice with Try again goes once the alert reads: the focus starts again at its title.
    if (out.isSuccess && focusHere()) focusSoon('title');
  };
  const canAnswer = connected && !reply.sending;

  return (
    <div className={s.scroll}>
      <div
        ref={pageRef}
        className={a.page}
        data-home-alert=""
        data-home-alert-status={view?.status ?? 'none'}
      >
        <header>
          <p className={a.from}>{home}</p>
          <h1 ref={titleRef} tabIndex={-1} className={cx(a.title, a.target)}>
            {view?.title ?? w.title}
          </h1>
        </header>
        {older ? (
          <Notice icon={Info} data="alert-older" role="status">
            {fill(w.older)}
          </Notice>
        ) : !connected ? (
          <Notice icon={WifiOff} data="alert-offline" role="status">
            {fill(view ? w.offlineAnswer : w.offline)}
          </Notice>
        ) : null}
        {older ? null : !read.wellFormed || read.data?.status === 'unknown' ? (
          <Card title={w.unknownTitle} data="alert-unknown">
            <Row icon={Info} title={w.unknownLine} />
          </Card>
        ) : view ? (
          <Card
            title={w.title}
            data="alert"
            extra={view.urgent ? <Tag tone="amber">{w.urgent}</Tag> : undefined}
          >
            <p className={a.says} data-home-alert-says="">
              {view.says}
            </p>
            {outcome.statusShown ? (
              <Row
                icon={view.status === 'open' ? BellRing : view.status === 'resolved' ? CircleCheck : Clock}
                title={view.statusLine}
                detail={view.closes ?? undefined}
                data="alert-status"
              />
            ) : null}
            {place ? (
              <Link className={a.open} to={homeBoxPath(here.box) as never} hash={`home-${place.to}`}>
                {w.open[place.to]}
              </Link>
            ) : null}
            {view.answers.length > 0 ? (
              <fieldset className={a.answers} data-home-alert-answers="">
                <legend className={a.legend}>{w.answers}</legend>
                {view.answers.map((x, i) => (
                  <Button
                    key={x.id}
                    primary={i > 0 || view.answers.length === 1}
                    onClick={() => void answer(x)}
                    disabled={!canAnswer}
                  >
                    {st.status === 'sending' && st.action === x.id ? w.sending : x.label}
                  </Button>
                ))}
              </fieldset>
            ) : null}
            {outcome.line ? (
              <div
                ref={outcomeRef}
                tabIndex={-1}
                className={cx(a.outcome, a.target)}
                data-home-alert-outcome=""
              >
                <Notice
                  icon={st.status === 'answered' ? CircleCheck : st.status === 'lost' ? Siren : CircleAlert}
                  data={`alert-reply-${st.status}`}
                  tone={st.status === 'answered' ? 'plain' : 'bad'}
                  action={
                    outcome.sendAgain ? (
                      <Button onClick={() => void sendAgain()} disabled={!canAnswer}>
                        {w.sendAgain}
                      </Button>
                    ) : undefined
                  }
                >
                  {outcome.line}
                </Notice>
              </div>
            ) : null}
          </Card>
        ) : read.isError ? (
          <Notice
            icon={CircleAlert}
            data="alert-failed"
            tone="bad"
            role="alert"
            action={
              <Button onClick={() => void tryAgain()} disabled={!connected}>
                {w.tryAgain}
              </Button>
            }
          >
            {w.failed}
          </Notice>
        ) : connected ? (
          <Card title={w.title} data="alert-loading">
            <Row icon={BellRing} title={w.loading} />
          </Card>
        ) : null}
        <Announcer said={said} />
      </div>
    </div>
  );
}
