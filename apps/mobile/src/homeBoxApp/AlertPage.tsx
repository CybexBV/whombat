/**
 * An incident alert opened from its notification on the phone (Home API 2.30): what the Home box said to this person,
 * whether it is urgent, the answers it offers and until when, and what became of an answer. Only the person's own
 * session on this Home box opens it; a linked Whombat's pages never do.
 *
 * The answers go away at their close by this phone's clock as well as the Home box's, and while the Home box can't be
 * reached nothing can be sent. An answer that got no reply waits for Send again, which sends the same answer for the
 * same alert; the Home box takes it once. What became of an answer names it as it showed, in the page's language, even
 * after the answered alert offers no answers any more, and once taken it is the one line about the answer: “You
 * answered: …”, not also “Someone has answered this”. With a screen reader on, its focus goes to that line when the
 * answer comes back (the pressed button goes or was disabled), and the line is heard there. The page belongs to one
 * Home box and one alert (`HomeAlertScreen` keys it): another box's page starts afresh and never answers this one.
 */
import { StackActions } from '@react-navigation/native';
import {
  fillWords,
  type HomeAlertView,
  type HomeOpenedAlert,
  homeAlertOutcome,
  homeAlertPlace,
  homeAlertsWords,
  homeAlertView,
  homeIncidentAlertsSpoken,
  type OpenedAlert,
} from '@whombat/client/home-box-app';
import { useHomeAlert, useHomeAlertReply } from '@whombat/client/home-box-app/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, findNodeHandle, View } from 'react-native';
import { useI18n } from '../i18n';
import { Card, ErrorLine } from '../managed/ui';
import { useAppNavigation } from '../navigation/appNavigation';
import { SettingsPage } from '../settings/SettingsPageFrame';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button } from '../ui/primitives';
import { useHomeBoxScope } from './here';
import { MoveChip } from './moveParts';

/** How long the page takes to draw what came back before a screen reader's focus can land on it. */
const FOCUS_AFTER_MS = 300;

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

export function HomeAlertPage({ alertRef }: { alertRef: string }) {
  const here = useHomeBoxScope();
  const theme = useTheme();
  const navigation = useAppNavigation();
  const { rawLocale } = useI18n();
  const w = useMemo(() => homeAlertsWords(rawLocale).alert, [rawLocale]);
  const version = here ? (here.state.phase === 'open' ? here.state.api : (here.version ?? null)) : null;
  const connected = here?.state.phase === 'open';
  const older = version !== null && !homeIncidentAlertsSpoken(version);
  const read = useHomeAlert(here?.app ?? null, alertRef, !!here && connected && !older);
  const reply = useHomeAlertReply(here?.app ?? null, here?.box ?? '', alertRef);
  const [closesInMs, setClosesInMs] = useState<number | null>(null);
  // The answers this alert offered when one was given here. Once answered the Home box offers none, yet what became of
  // the answer still names it. Only that reply reads them: a reply in another session starts idle and is given afresh.
  const [offered, setOffered] = useState<OpenedAlert['actions']>([]);
  // Each answer that came back asks once for the screen reader's focus on what became of it.
  const [settledAt, setSettledAt] = useState(0);
  const outcomeRef = useRef<View>(null);
  const now = useClosingClock(closesInMs);
  const opened: HomeOpenedAlert | null =
    here && read.data?.status === 'alert' ? { box: here.box, ref: alertRef, alert: read.data.alert } : null;
  const view: HomeAlertView | null = opened
    ? homeAlertView(opened.alert, { locale: rawLocale, now: new Date(now) })
    : null;
  useEffect(() => setClosesInMs(view?.closesInMs ?? null), [view?.closesInMs]);
  useEffect(() => {
    if (!settledAt) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void AccessibilityInfo.isScreenReaderEnabled().then((on) => {
      if (!on || !alive) return;
      timer = setTimeout(() => {
        const node = findNodeHandle(outcomeRef.current);
        if (node) AccessibilityInfo.setAccessibilityFocus(node);
      }, FOCUS_AFTER_MS);
    });
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [settledAt]);
  if (!here) return null;

  const home = here.name;
  const st = reply.state;
  const outcome = homeAlertOutcome(view, st, offered, { locale: rawLocale });
  // The alarm's and the detectors' alerts live on their own cards; this page is only where a lost answer ends up.
  const place = opened ? homeAlertPlace(opened.alert) : null;
  const settled = (done: { status: string }) => {
    if (done.status !== 'idle') setSettledAt((n) => n + 1);
  };
  const answer = async (id: string) => {
    if (!opened) return;
    setOffered(opened.alert.actions);
    settled(await reply.send(opened, id));
  };
  const sendAgain = async () => settled(await reply.retry(opened));
  const canAnswer = connected && !reply.sending;

  return (
    <SettingsPage title={view?.title ?? w.title} back={home}>
      {older ? (
        <Text size={14} lh={1.45} color={theme.colors.ink2} testID="home-alert-older">
          {fillWords(w.older, { home })}
        </Text>
      ) : !connected && here?.state.phase !== 'connecting' ? (
        <Text size={14} lh={1.45} color={theme.colors.ink2} testID="home-alert-offline">
          {fillWords(view ? w.offlineAnswer : w.offline, { home })}
        </Text>
      ) : null}
      {older ? null : !read.wellFormed || read.data?.status === 'unknown' ? (
        <Card label={w.unknownTitle}>
          <View style={{ padding: 16 }} testID="home-alert-unknown">
            <Text size={15} lh={1.45}>
              {w.unknownLine}
            </Text>
          </View>
        </Card>
      ) : view ? (
        <Card label={w.title}>
          <View style={{ padding: 16, gap: 10 }} testID={`home-alert-${view.status}`}>
            {view.urgent ? (
              <View style={{ flexDirection: 'row' }}>
                <MoveChip tone="warn" text={w.urgent} />
              </View>
            ) : null}
            <Text size={17} lh={1.5} testID="home-alert-says">
              {view.says}
            </Text>
            {outcome.statusShown ? (
              <View style={{ gap: 3 }} accessibilityLiveRegion="polite" testID="home-alert-status">
                <Text size={15} weight={600} lh={1.4}>
                  {view.statusLine}
                </Text>
                {view.closes ? (
                  <Text size={13} lh={1.4} color={theme.colors.mut}>
                    {view.closes}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>
          {place ? (
            <View style={{ paddingHorizontal: 16, paddingBottom: 16, flexDirection: 'row' }}>
              <Button
                label={w.open[place.to]}
                variant="secondary"
                onPress={() =>
                  navigation.dispatch(
                    StackActions.replace('HomeBox', { box: here.box, tab: 'home', show: place.to }),
                  )
                }
              />
            </View>
          ) : null}
          {view.answers.length > 0 ? (
            <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, padding: 16, gap: 10 }}>
              <Text size={13} weight={600} color={theme.colors.mut} accessibilityRole="header">
                {w.answers}
              </Text>
              {view.answers.map((x, i) => (
                <Button
                  key={x.id}
                  label={st.status === 'sending' && st.action === x.id ? w.sending : x.label}
                  accessibilityLabel={x.label}
                  variant={i > 0 || view.answers.length === 1 ? 'primary' : 'secondary'}
                  disabled={!canAnswer}
                  busy={st.status === 'sending' && st.action === x.id}
                  wrap
                  onPress={() => void answer(x.id)}
                />
              ))}
            </View>
          ) : null}
          {outcome.line ? (
            <View
              style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 10 }}
              testID={`home-alert-reply-${st.status}`}
            >
              {/* The screen reader's focus lands here when an answer comes back and it is heard there, so it is no
               live region as well: TalkBack would say it twice. */}
              <View ref={outcomeRef} accessible testID="home-alert-outcome">
                <Text
                  size={14}
                  lh={1.45}
                  color={st.status === 'answered' ? theme.colors.ink2 : theme.colors.bad}
                >
                  {outcome.line}
                </Text>
              </View>
              {outcome.sendAgain ? (
                <Button
                  label={w.sendAgain}
                  variant="secondary"
                  disabled={!canAnswer}
                  onPress={() => void sendAgain()}
                />
              ) : null}
            </View>
          ) : null}
        </Card>
      ) : read.isError ? (
        <View style={{ gap: 10 }} testID="home-alert-failed">
          <ErrorLine text={w.failed} />
          <Button
            label={w.tryAgain}
            variant="secondary"
            disabled={!connected}
            onPress={() => void read.refetch()}
          />
        </View>
      ) : connected ? (
        <Text size={14} color={theme.colors.mut} testID="home-alert-loading">
          {w.loading}
        </Text>
      ) : null}
    </SettingsPage>
  );
}
