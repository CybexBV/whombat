/**
 * An automation's player and screen steps on its page on the phone (Home API 2.35, `docs/contracts/home-media.md`):
 * each step as the Home box reviews it now, in the automation's own order, the players it reaches, what blocks it, and
 * the grant an owner or admin gives it. A grant names the review the person read: when the steps changed since, Home
 * refuses it and the review is read again, never granted in its place. How long it lasts is the person's own choice;
 * nothing is chosen for them. Granting works on the home network or the box's own Link; revoking works from anywhere.
 * Each press is sent once; an answer that never came is said as unknown and the review is read again. From 2.40 a
 * scene's player steps are reviewed and granted the same way (`{ scene }`), from the scene's editor.
 */
import { type HomeViewOptions, homeMediaNames, homeMediaWords } from '@whombat/client/home-box';
import {
  fillWords,
  HOME_MEDIA_GRANT_DAYS,
  type HomeAppApi,
  type HomeMediaAccess,
  type HomeMediaGrantDays,
  homeAppErrorText,
  homeMediaAccess,
  homeMediaDaysText,
  homeMediaGrantChangeText,
  homeMediaReviewSubjectWords,
  homeMediaReviewView,
  type MediaSubject,
} from '@whombat/client/home-box-app';
import { useHomeMedia, useHomeMediaGrant, useHomeMediaReview } from '@whombat/client/home-box-app/react';
import { useEffect, useMemo, useState } from 'react';
import { Platform, View } from 'react-native';
import { useHomeCamerasPlace } from '../../homeBoxApp/camerasHere';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Info, type LucideIcon, Speaker, TriangleAlert } from '../../ui/icons';
import { RadioCards } from '../../ui/radioCards';
import { HouseholdButton } from './householdParts';
import { HomeCard, HomeCardHead, HomeSmallButton } from './parts';
import { announce } from './roomPilotParts';
import type { HomeRulesHere, useHomeRulesKit } from './rulesHere';

type RuleBody = NonNullable<Parameters<typeof homeMediaReviewView>[1]['body']>;
type Kit = ReturnType<typeof useHomeRulesKit>;

/** Whether a rule's own steps, or its until's, use a player or screen. */
function usesMedia(body: RuleBody | null | undefined): boolean {
  if (body?.kind !== 'steps') return false;
  return body.do.some((d) => d.do === 'media') || (body.until?.do.some((d) => d.do === 'media') ?? false);
}

/**
 * The automation page's player and screen review, for owners and admins on a Home box from 2.35. Mount it keyed by
 * the Home box, the person and the automation, so another home or session never shows what this one read.
 */
export function HomeRuleMedia({
  rules,
  kit,
  rule,
  kind,
  body,
}: {
  rules: HomeRulesHere;
  kit: Kit;
  rule: string;
  kind: 'steps' | 'program';
  body: RuleBody | null | undefined;
}) {
  const place = useHomeCamerasPlace(rules.scope);
  const version = { major: 2, minor: rules.minor };
  const asker = { role: rules.role, route: place?.route ?? null, connected: place?.connected ?? false };
  const access = homeMediaAccess(version, asker);
  const shown = place !== null && access.view === 'shown' && access.review && kind === 'steps';
  const media = useHomeMedia(rules.app, { version, ...asker, enabled: shown });
  const names = useMemo(
    () => homeMediaNames(media.rows ?? [], media.groups, (id) => kit.names.room(id)),
    [media.rows, media.groups, kit.names],
  );
  const subject = useMemo((): MediaSubject => ({ rule }), [rule]);
  if (!shown || !place) return null;
  return (
    <HomeMediaReviewCard
      app={rules.app}
      box={place.box}
      session={place.session}
      subject={subject}
      access={access}
      body={body ?? null}
      names={names}
      o={kit.options.o}
    />
  );
}

/**
 * A scene's player and screen steps as the Home box reviews them now, with the grant an owner or admin gives them
 * (2.40), under the scene's editor once it is saved. Mount it keyed by the Home box, the person and the scene.
 */
export function HomeSceneMediaReview({
  rules,
  scene,
  names,
  o,
}: {
  rules: HomeRulesHere;
  scene: string;
  names: ReturnType<typeof homeMediaNames>;
  o: HomeViewOptions;
}) {
  const place = useHomeCamerasPlace(rules.scope);
  const version = { major: 2, minor: rules.minor };
  const access = homeMediaAccess(version, {
    role: rules.role,
    route: place?.route ?? null,
    connected: place?.connected ?? false,
  });
  const subject = useMemo((): MediaSubject => ({ scene }), [scene]);
  if (!place || access.view !== 'shown' || !access.review) return null;
  return (
    <HomeMediaReviewCard
      app={rules.app}
      box={place.box}
      session={place.session}
      subject={subject}
      access={access}
      body={null}
      names={names}
      o={o}
    />
  );
}

export function HomeMediaReviewCard({
  app,
  box,
  session = null,
  subject,
  access,
  body,
  names,
  o,
}: {
  app: HomeAppApi;
  box: string;
  /** Who is in which session (person, role, route): another forgets what a grant or revoke said. */
  session?: string | null;
  subject: MediaSubject;
  access: HomeMediaAccess;
  body: RuleBody | null;
  names: ReturnType<typeof homeMediaNames>;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const w = useMemo(() => homeMediaWords(o.locale), [o.locale]);
  const read = useHomeMediaReview(app, subject, true);
  const change = useHomeMediaGrant(app, { box, subject, session });
  // An automation's review, or from 2.40 a scene's, whose player steps follow its values.
  const about = homeMediaReviewSubjectWords(subject, o);
  const [days, setDays] = useState<HomeMediaGrantDays | undefined>(undefined);
  const [revoking, setRevoking] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (read.dataUpdatedAt > 0) setNow(Date.now());
  }, [read.dataUpdatedAt]);
  const data = read.data;
  const view = useMemo(
    () => (data?.status === 'review' ? homeMediaReviewView(data, { access, names, now, body }, o) : null),
    [data, access, names, now, body, o],
  );
  const digest = view?.review ?? null;
  // Steps that changed are checked again: the length chosen for the earlier ones isn't carried over.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the review read matters here
  useEffect(() => setDays(undefined), [digest]);
  const said = homeMediaGrantChangeText(change.state, o, subject);
  const sayText = said?.text ?? null;
  // Live regions reach TalkBack; VoiceOver hears the outcome once.
  useEffect(() => {
    if (sayText && Platform.OS === 'ios') announce(sayText);
  }, [sayText]);
  if (view && !view.steps.length && view.grant.state === 'none') return null;
  if (!view && !usesMedia(body) && !read.error && data?.status !== 'refused') return null;
  const busy = read.isFetching || change.sending;
  const granted = view !== null && view.grant.state !== 'none';
  const dayId = (d: HomeMediaGrantDays) => (d === null ? 'forever' : String(d));
  return (
    <View testID={`home-media-review-${view ? (view.blocks ? 'blocked' : view.grant.state) : 'reading'}`}>
      <HomeCard>
        <HomeCardHead
          icon={Speaker}
          warn={!!view && (view.blocks || view.grant.tone !== 'ok')}
          title={w.review.title}
          sub={about.sub}
          right={
            <HomeSmallButton ghost label={w.readAgain} disabled={busy} onPress={() => void read.refetch()} />
          }
        />
        <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 14 }}>
          {read.isPending && read.fetchStatus !== 'idle' ? (
            <Text size={13.5} color={theme.colors.mut} accessibilityLiveRegion="polite">
              {w.review.loading}
            </Text>
          ) : null}
          {read.error && !data ? (
            <Line icon={TriangleAlert} tone="bad" text={homeAppErrorText(read.error, o)} live />
          ) : null}
          {data?.status === 'refused' ? <Line icon={Info} tone="plain" text={about.gone} /> : null}
          {said ? (
            <Line
              icon={said.tone === 'ok' ? Info : TriangleAlert}
              tone={said.tone}
              text={said.text}
              live
              testID={`home-media-change-${change.state.status}`}
            />
          ) : null}
          {view ? (
            <>
              {view.steps.length ? (
                <View testID="home-media-steps">
                  {view.steps.map((s, i) => (
                    <View
                      key={s.key}
                      accessible
                      testID={`home-media-step-${s.step.path}`}
                      style={{
                        gap: 2,
                        paddingVertical: 10,
                        borderTopWidth: i === 0 ? 0 : 1,
                        borderTopColor: theme.colors.line,
                      }}
                    >
                      <Text size={12.5} color={theme.colors.mut}>
                        {s.place}
                      </Text>
                      <Text size={14.5} lh={1.4}>
                        {s.text}
                      </Text>
                      {[
                        s.roomName ? fillWords(w.editor.expects, { room: s.roomName }) : null,
                        s.crossRoom ? w.review.otherRooms : null,
                        s.reaches || null,
                      ]
                        .filter(Boolean)
                        .map((line) => (
                          <Text key={line} size={13} color={theme.colors.mut}>
                            {line}
                          </Text>
                        ))}
                      {s.problem ? (
                        <Text size={13} color={theme.colors.warnText}>
                          {s.problem}
                        </Text>
                      ) : null}
                    </View>
                  ))}
                </View>
              ) : (
                <Line icon={Info} tone="plain" text={about.none} />
              )}
              {view.fanOut ? (
                <Line icon={Info} tone={view.blocks ? 'warn' : 'plain'} text={view.fanOut} />
              ) : null}
              {view.blocks ? (
                <Line icon={TriangleAlert} tone="warn" text={w.review.blocks} testID="home-media-blocks" />
              ) : null}
              <Line
                icon={view.grant.tone === 'ok' ? Info : TriangleAlert}
                tone={view.grant.tone}
                text={view.grant.text}
                testID={`home-media-grant-${view.grant.state}`}
              />
              {view.grant.pinned.length ? (
                <View style={{ gap: 2 }} accessible>
                  <Text size={12.5} color={theme.colors.mut}>
                    {w.review.pinnedTitle}
                  </Text>
                  {view.grant.pinned.map((p) => (
                    <Text key={p} size={13.5} color={theme.colors.ink2}>
                      {`· ${p}`}
                    </Text>
                  ))}
                </View>
              ) : null}
              {view.canGrant ? (
                <View style={{ gap: 8 }} testID="home-media-days">
                  <Text size={13} weight={600} color={theme.colors.ink2} accessibilityRole="header">
                    {w.review.days}
                  </Text>
                  <RadioCards
                    label={w.review.days}
                    disabled={change.sending}
                    value={days === undefined ? '' : dayId(days)}
                    options={HOME_MEDIA_GRANT_DAYS.map((d) => ({
                      value: dayId(d),
                      title: homeMediaDaysText(d, o),
                    }))}
                    onChange={(id) => setDays(HOME_MEDIA_GRANT_DAYS.find((d) => dayId(d) === id))}
                  />
                  {days === undefined ? (
                    <Text size={13} color={theme.colors.mut}>
                      {w.review.chooseDays}
                    </Text>
                  ) : null}
                  <Text size={13} lh={1.45} color={theme.colors.mut}>
                    {w.review.grantNote}
                  </Text>
                  <HouseholdButton
                    label={
                      change.state.status === 'sending' && change.state.kind === 'grant'
                        ? w.review.granting
                        : granted
                          ? w.review.grantAgain
                          : w.review.grant
                    }
                    kind="primary"
                    disabled={days === undefined || change.sending || read.isFetching}
                    onPress={() => days !== undefined && void change.grant(view.review, days)}
                  />
                </View>
              ) : null}
              {view.routeNote ? (
                <Line icon={Info} tone="plain" text={w.review.route} testID="home-media-route" />
              ) : null}
              {view.grant.revocable ? (
                revoking ? (
                  <View style={{ gap: 8 }} testID="home-media-revoke-ask">
                    <Line icon={TriangleAlert} tone="warn" text={w.review.revokeAsk} live />
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                      <HouseholdButton
                        label={w.review.revokeYes}
                        kind="primary"
                        grow
                        disabled={change.sending}
                        onPress={() => {
                          setRevoking(false);
                          void change.revoke();
                        }}
                      />
                      <HouseholdButton label={w.review.cancel} grow onPress={() => setRevoking(false)} />
                    </View>
                  </View>
                ) : (
                  <HouseholdButton
                    label={
                      change.state.status === 'sending' && change.state.kind === 'revoke'
                        ? w.review.revoking
                        : w.review.revoke
                    }
                    disabled={change.sending}
                    onPress={() => setRevoking(true)}
                  />
                )
              ) : null}
            </>
          ) : null}
        </View>
      </HomeCard>
    </View>
  );
}

/** One line with its icon, in the tone of what it says. */
function Line({
  icon: Icon,
  text,
  tone,
  live = false,
  testID,
}: {
  icon: LucideIcon;
  text: string;
  tone: 'ok' | 'warn' | 'bad' | 'plain';
  live?: boolean;
  testID?: string;
}) {
  const theme = useTheme();
  const color =
    tone === 'ok'
      ? theme.colors.okText
      : tone === 'warn'
        ? theme.colors.warnText
        : tone === 'bad'
          ? theme.colors.bad
          : theme.colors.mut;
  return (
    <View
      accessible
      accessibilityLabel={text}
      {...(live && { accessibilityLiveRegion: 'polite' as const })}
      {...(testID && { testID })}
      style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}
    >
      <View style={{ marginTop: 2 }}>
        <Icon size={15} color={color} strokeWidth={1.9} />
      </View>
      <Text
        size={13.5}
        lh={1.45}
        color={tone === 'plain' ? theme.colors.mut : theme.colors.ink2}
        style={{ flex: 1 }}
      >
        {text}
      </Text>
    </View>
  );
}
