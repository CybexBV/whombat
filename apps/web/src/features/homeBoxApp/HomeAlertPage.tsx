/**
 * An incident alert opened from its notification on the web (Home API 2.30, `/homebox/<key>/alerts/<ref>`): what the
 * Home box said to this person, whether it is urgent, the answers it offers and until when, and what became of an
 * answer. Only the person's own session on this Home box opens it; a linked Whombat's pages never do.
 *
 * The answers go away at their close by this browser's clock as well as the Home box's, and while the Home box can't be
 * reached nothing can be sent. An answer that got no reply waits for Send again, which sends the same answer for the
 * same alert; the Home box takes it once. What became of an answer names it as it showed, in the page's language, even
 * after the answered alert offers no answers any more. The page belongs to one Home box and one alert: another box's
 * page starts afresh and never answers this one.
 */
import { useParams } from '@tanstack/react-router';
import {
  fillWords,
  type HomeAlertAnswer,
  type HomeAlertView,
  type HomeOpenedAlert,
  homeAlertAnswerLabel,
  homeAlertReplyLine,
  homeAlertsWords,
  homeAlertView,
  homeBoxName,
  homeIncidentAlertsSpoken,
  type OpenedAlert,
} from '@whombat/client/home-box-app';
import { useHomeAlert, useHomeAlertReply } from '@whombat/client/home-box-app/react';
import { BellRing, CircleAlert, CircleCheck, Clock, Info, Siren, WifiOff } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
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
  const now = useClosingClock(closesInMs);
  const opened: HomeOpenedAlert | null =
    read.data?.status === 'alert' ? { box: here.box, ref: alertRef, alert: read.data.alert } : null;
  const view: HomeAlertView | null = opened
    ? homeAlertView(opened.alert, { locale: tag, now: new Date(now) })
    : null;
  useEffect(() => setClosesInMs(view?.closesInMs ?? null), [view?.closesInMs]);

  const st = reply.state;
  const given = st.status === 'idle' ? undefined : offered.find((x) => x.id === st.action);
  // A lost answer that can no longer be given (answered elsewhere, closed) says only where the alert stands.
  const lostShown = st.status === 'lost' && (view?.answers.length ?? 0) > 0;
  const replyLine =
    !given || st.status === 'sending' || (st.status === 'lost' && !lostShown)
      ? null
      : homeAlertReplyLine(st, homeAlertAnswerLabel(given, { locale: tag }), { locale: tag });
  const answer = async (x: HomeAlertAnswer) => {
    if (!opened) return;
    setOffered(opened.alert.actions);
    const done = await reply.send(opened, x.id);
    const line = homeAlertReplyLine(done, x.label, { locale: tag });
    if (line && done.status !== 'idle') say(line);
  };
  const canAnswer = connected && !reply.sending;

  return (
    <div className={s.scroll}>
      <div className={s.page} data-home-alert="" data-home-alert-status={view?.status ?? 'none'}>
        <header>
          <p className={a.from}>{home}</p>
          <h1 className={s.title}>{view?.title ?? w.title}</h1>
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
            <Row
              icon={view.status === 'open' ? BellRing : view.status === 'resolved' ? CircleCheck : Clock}
              title={view.statusLine}
              detail={view.closes ?? undefined}
              data="alert-status"
            />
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
            {replyLine ? (
              <Notice
                icon={st.status === 'answered' ? CircleCheck : st.status === 'lost' ? Siren : CircleAlert}
                data={`alert-reply-${st.status}`}
                action={
                  lostShown ? (
                    <Button onClick={() => void reply.retry(opened)} disabled={!canAnswer}>
                      {w.sendAgain}
                    </Button>
                  ) : undefined
                }
              >
                {replyLine}
              </Notice>
            ) : null}
          </Card>
        ) : read.isError ? (
          <Notice
            icon={CircleAlert}
            data="alert-failed"
            role="alert"
            action={
              <Button onClick={() => void read.refetch()} disabled={!connected}>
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
