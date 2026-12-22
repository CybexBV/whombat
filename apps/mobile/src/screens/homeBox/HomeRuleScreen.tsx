/**
 * An automation of a Home box on the phone (Home API 2.1; docs/design-handoff/home-automations/ NOTES 8,
 * `automation-app`): its name with its switch (owners and admins) or its On or Off (members), its rooms and who made it
 * when, the Home box's sentence large with Edit (a rule of steps) and Edit with the assistant under it, what it did lately and why (the five
 * newest runs, Show all runs for the 90 days kept), what it takes over from Home Assistant, what it sets (each opening
 * its device), a program's own settings read only, and Delete, which is the one thing here that asks.
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  type HomeRulePageRunView,
  homeRuleBurstAllows,
  homeRuleBurstView,
  homeRuleCheckLine,
  homeRuleEditorWords,
  homeRuleHaLine,
  homeRuleLockView,
  homeRulePageView,
  homeRuleRowView,
  homeRuleSettingsLine,
  homeRulesAssistantAsk,
  homeRulesWords,
} from '@whombat/client/home-box';
import {
  HOME_RULE_REUSE_MINOR,
  type HomeRole,
  homeAppError,
  homeMoveAiSpoken,
} from '@whombat/client/home-box-app';
import {
  homeRuleOwnershipDoubt,
  useHomeMoveAiHolding,
  useHomeRule,
  useHomeRuleDelete,
  useHomeRuleRuns,
  useHomeRules,
} from '@whombat/client/home-box-app/react';
import { type ReactNode, useRef, useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { useI18n } from '../../i18n';
import { useHomeHere, useHomeLive } from '../../managed/useHomeBox';
import type { RootStackParamList } from '../../navigation/routes';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { BackBar, Screen } from '../../ui/headers';
import { ArrowRightLeft, Bell, ChevronRight, Clock, Settings, SlidersVertical } from '../../ui/icons';
import { ThemedRefreshControl } from '../../ui/primitives';
import { useBottomRoom } from '../../ui/screenBottom';
import { Touchable } from '../../ui/Touchable';
import { AccessAllowCards } from './access/AccessStep';
import { HomePauseCard, useHomeControls, WaitMark } from './controls';
import { HomeRuleLighting } from './HomeLightingRepair';
import { HomeRuleMedia } from './HomeMediaGrant';
import { HomeRuleBurstCard } from './HomeRuleBurst';
import { AlarmRuleWaits } from './HomeRuleEditorAlarm';
import { HomeRuleReuse } from './HomeRuleReuse';
import { HomeRuleSkipped, HomeRuleWorkshop, HomeRunDeliveries, homeWorkshopHere } from './HomeWorkshop';
import { HomeRuleOperationsCard, HomeSwitchReviewSheet } from './operationReview';
import { HOME_SIDE, HomeCard, HomeCardHead, HomeDot, HomeReading, useHomeOptions } from './parts';
import { HomeAssistantButton, HomeEditorButton, HomeRuleNote, HomeRuleSwitch, HomeRunLine } from './rules';
import { homeOperationReviewsHere, useHomeRulesHere, useHomeRulesKit } from './rulesHere';
import type { RuleDetail, RuleRow, RuleRun } from './rulesTypes';
import { HomeOwnershipNote, HomeRuleLocked, HomeRuleLockFoot, useHomeCheckNeeded } from './takeOver';

type Props = NativeStackScreenProps<RootStackParamList, 'HomeRule'>;

export function HomeRuleScreen({ navigation, route }: Props) {
  const { rawLocale } = useI18n();
  const w = homeRulesWords(rawLocale);
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  const scroll = useRef<ScrollView>(null);
  const o = useHomeOptions();
  const here = useHomeHere();
  useHomeLive(here);
  const rules = useHomeRulesHere();
  const app = rules?.app ?? null;
  const rule = route.params.rule;
  const detail = useHomeRule(app, rule);
  const [all, setAll] = useState(false);
  const runs = useHomeRuleRuns(app, rule, { all });
  const kit = useHomeRulesKit(rules, o);
  // The rules list is read already: a refused take over asks about the rule's whole group.
  const list = useHomeRules(app, { enabled: rules !== null });
  useHomeCheckNeeded(kit.switching, list.data?.rules ?? (detail.data ? [detail.data] : undefined), rules, o);
  // A Home box without checks says a rule waits only for what holds it: the AI move's suggestion for it.
  const d = detail.data;
  const holding = useHomeMoveAiHolding(
    app,
    !!rules &&
      !!d &&
      rules.may &&
      !d.on &&
      !d.check &&
      d.takesOver.length > 0 &&
      homeMoveAiSpoken({ major: 2, minor: rules.minor }),
  );
  const { card } = useHomeControls(here, o);
  const remove = useHomeRuleDelete(app);
  const [deleteFailed, setDeleteFailed] = useState(false);
  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs'));
  const boxParam = route.params.homeBox ? { homeBox: route.params.homeBox } : {};

  const data = detail.data;
  const title = data?.name ?? w.page.back;
  const workshop = homeWorkshopHere(rules, o, kit.names);
  // The runs whose messages the workshop can say who got.
  const notified = new Set((runs.data?.runs ?? []).filter((r) => r.notified?.length).map((r) => r.run));
  const askDelete = (view: { deleteAsk: string }) =>
    Alert.alert(view.deleteAsk, undefined, [
      { text: w.page.cancel, style: 'cancel' },
      {
        text: w.page.deleteYes,
        style: 'destructive',
        onPress: () => {
          setDeleteFailed(false);
          remove.mutate(rule, { onSuccess: goBack, onError: () => setDeleteFailed(true) });
        },
      },
    ]);

  return (
    <Screen>
      <BackBar label={route.params.back ?? w.page.back} onPress={goBack} />
      <ScrollView
        ref={scroll}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        style={{ flex: 1 }}
        contentContainerStyle={{
          paddingHorizontal: HOME_SIDE,
          paddingTop: 6,
          paddingBottom: 28 + bottomRoom,
          gap: 16,
        }}
        refreshControl={
          rules ? (
            <ThemedRefreshControl
              refreshing={detail.isRefetching}
              onRefresh={() => {
                void detail.refetch();
                void runs.refetch();
              }}
            />
          ) : undefined
        }
      >
        {!rules || !data ? (
          detail.isError ? (
            <View style={{ gap: 10 }}>
              <Text size={14} color={theme.colors.mut}>
                {homeAppError(detail.error)?.code === 'not_found' ? w.page.gone : w.page.loadError}
              </Text>
            </View>
          ) : (
            <HomeReading failed={false} onRetry={() => void detail.refetch()} />
          )
        ) : (
          <RulePage
            detail={data}
            holding={holding}
            title={title}
            kit={kit}
            may={rules.may}
            role={rules.role}
            home={rules.home}
            runs={runs.data?.runs ?? null}
            more={!all && (runs.data?.more ?? false)}
            loadingAll={all && runs.isFetching}
            onShowAll={() => setAll(true)}
            pauseCard={
              <HomePauseCard
                card={card}
                {...(route.params.homeBox
                  ? (() => {
                      const box = route.params.homeBox;
                      return {
                        onSettings: () =>
                          navigation.push('HomeBoxSettings', { section: 'control', box, back: rules.home }),
                      };
                    })()
                  : {})}
              />
            }
            operations={(burstEffect) =>
              rules.may && homeOperationReviewsHere(rules) ? (
                <HomeRuleOperationsCard
                  key={`operations:${rule}`}
                  rules={rules}
                  kit={kit}
                  rule={rule}
                  on={data.on}
                  burstEffect={burstEffect}
                />
              ) : null
            }
            alarm={<AlarmRuleWaits app={app} minor={rules?.minor ?? 0} body={data.body} locale={rawLocale} />}
            lighting={
              <HomeRuleLighting
                key={`lighting:${rules.scope.box}:${rules.scope.state.phase === 'open' ? rules.scope.state.you.person : ''}:${rule}`}
                rules={rules}
                kit={kit}
                rule={rule}
                kind={data.body.kind}
                scroll={scroll}
                onOpenRule={(to) =>
                  navigation.push('HomeRule', { rule: to, back: data.name, homeBox: rules.scope.box })
                }
              />
            }
            media={
              <HomeRuleMedia
                key={`media:${rules.scope.box}:${rules.scope.state.phase === 'open' ? rules.scope.state.you.person : ''}:${rule}`}
                rules={rules}
                kit={kit}
                rule={rule}
                kind={data.body.kind}
                body={data.body}
              />
            }
            reuse={
              rules.may &&
              rules.scope.state.phase === 'open' &&
              rules.scope.state.route !== 'whombat' &&
              rules.minor >= HOME_RULE_REUSE_MINOR &&
              rules.app.reviewSession &&
              data.body.kind === 'steps' ? (
                <HomeRuleReuse
                  key={`${rules.scope.box}:${rules.scope.state.you.person}:${rule}`}
                  app={rules.app}
                  rule={rule}
                  locale={rawLocale}
                  scroll={scroll}
                  onOpen={(created) =>
                    navigation.push('HomeRule', { rule: created, back: data.name, homeBox: rules.scope.box })
                  }
                />
              ) : null
            }
            workshop={
              workshop ? (
                <HomeRuleWorkshop
                  key={`workshop:${workshop.key}:${rule}`}
                  at={workshop}
                  rule={rule}
                  name={data.name}
                  says={data.says}
                  body={data.body}
                />
              ) : null
            }
            skipped={
              workshop ? (
                <HomeRuleSkipped
                  key={`skipped:${workshop.key}:${rule}`}
                  at={workshop}
                  rule={rule}
                  body={data.body}
                />
              ) : null
            }
            runExtra={(run) =>
              workshop && notified.has(run.run) ? (
                <HomeRunDeliveries at={workshop} rule={rule} run={run.run} time={run.time} />
              ) : null
            }
            onEdit={() =>
              void kit.asking.ask(
                homeRulesAssistantAsk({ kind: 'rule', name: data.name }, rules.home, o),
                data.name,
                navigation,
              )
            }
            onChange={() => navigation.push('HomeRuleEdit', { rule, back: data.name, ...boxParam })}
            onMove={() => {
              if (rules) navigation.navigate('HomeBoxMigrate', { box: rules.scope.box, back: data.name });
            }}
            onDevice={(device) => navigation.push('HomeDevice', { device, back: data.name, ...boxParam })}
            onDelete={askDelete}
            deleting={remove.isPending}
            deleteFailed={deleteFailed}
          />
        )}
      </ScrollView>
      <HomeSwitchReviewSheet rules={rules} kit={kit} />
    </Screen>
  );
}

function RulePage({
  detail,
  holding,
  title,
  kit,
  may,
  role,
  home,
  runs,
  more,
  loadingAll,
  onShowAll,
  pauseCard,
  operations,
  alarm,
  lighting,
  media,
  reuse,
  workshop,
  skipped,
  runExtra,
  onEdit,
  onChange,
  onMove,
  onDevice,
  onDelete,
  deleting,
  deleteFailed,
}: {
  detail: RuleDetail;
  /** The automations the AI move holds back, for a rule without a check. */
  holding: ReadonlySet<string> | null;
  title: string;
  kit: ReturnType<typeof useHomeRulesKit>;
  may: boolean;
  role: HomeRole | null;
  home: string;
  runs: readonly RuleRun[] | null;
  more: boolean;
  loadingAll: boolean;
  onShowAll: () => void;
  pauseCard: ReactNode;
  /** What it sends and the approval it holds (Home API 2.28). */
  operations: (burstEffect: string | null) => ReactNode;
  /** That it waits while the alarm it uses only rehearses (Home API 2.59). */
  alarm?: ReactNode;
  /** What Home reads in a lighting routine, and its repair (Home API 2.32). */
  lighting?: ReactNode;
  /** Its player and screen steps as the Home box reviews them, and their grant (Home API 2.35). */
  media?: ReactNode;
  reuse: ReactNode;
  /** Check what it would do and Make a template (Home API 2.21). */
  workshop?: ReactNode;
  /** The runs it skipped and why (Home API 2.21). */
  skipped?: ReactNode;
  /** What shows under a run: who got its messages (Home API 2.21). */
  runExtra?: (run: HomeRulePageRunView) => ReactNode;
  onEdit: () => void;
  /** The app's own editor; a program of the Home box's own has none. */
  onChange: () => void;
  /** The move, which takes the automations over: the check line opens it. */
  onMove: () => void;
  onDevice: (device: string) => void;
  onDelete: (view: { deleteAsk: string }) => void;
  deleting: boolean;
  deleteFailed: boolean;
}) {
  const theme = useTheme();
  const { names, options, assistant, words, switching, asking } = kit;
  const o = options.o;
  const w = homeRulesWords(o.locale);
  const view = homeRulePageView(detail, {
    ...o,
    names,
    agent: assistant?.name ?? null,
    ...(runs ? { runs } : {}),
  });
  // Every run kept, once asked: the page's view tells five at a time.
  const allRuns: HomeRulePageRunView[] = [];
  if (runs && runs.length > 5)
    for (let i = 0; i < runs.length; i += 5)
      allRuns.push(...homeRulePageView(detail, { ...o, names, runs: runs.slice(i, i + 5) }).runs);
  const shownRuns = allRuns.length ? allRuns : view.runs;
  const row = detail as RuleRow;
  const pending = switching.pending.get(detail.rule) ?? null;
  const failed = switching.failed.has(detail.rule);
  const rowView = homeRuleRowView(row, { ...o, names, agent: assistant?.name ?? null, failed });
  // A Take over Home paused (2.46): its own note says why and what next, in place of the problem's or the refusal's.
  const doubt = homeRuleOwnershipDoubt(row, options.minor);
  const waiting = pending ? homeRuleHaLine(row, { ...o, switching: pending }) : null;
  const onWord = detail.on ? w.page.on : w.page.off;
  const program = detail.body.kind === 'program';
  const lock = homeRuleLockView(detail, o);
  const checkLine = homeRuleCheckLine(detail, { ...o, holding });
  // Too many commands at once (2.37): its card comes first, and the switch can't go on meanwhile.
  const burst = homeRuleBurstView(detail, { ...o, may });
  const held = burst && !homeRuleBurstAllows(detail, true) ? burst.blocked : null;

  return (
    <>
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Text
            size={24}
            weight={700}
            lh={1.15}
            tracking={-0.02}
            accessibilityRole="header"
            style={{ flex: 1 }}
          >
            {title}
          </Text>
          {may ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Text size={14} weight={600}>
                {pending ? (pending === 'on' ? w.page.on : w.page.off) : onWord}
              </Text>
              <HomeRuleSwitch
                label={rowView.switchLabel}
                on={detail.on}
                pending={pending}
                held={held}
                onPress={(on) => {
                  if (homeRuleBurstAllows(detail, on)) void switching.set(detail.rule, on);
                }}
              />
            </View>
          ) : (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                height: 24,
                paddingLeft: detail.on ? 8 : 10,
                paddingRight: 10,
                borderRadius: 999,
                backgroundColor: theme.colors.sf2,
              }}
            >
              {detail.on ? <HomeDot tone="ok" /> : null}
              <Text
                size={12.5}
                weight={detail.on ? 600 : 500}
                color={detail.on ? theme.colors.okText : theme.colors.ink2}
              >
                {onWord}
              </Text>
            </View>
          )}
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 4 }}>
          {lock ? <HomeRuleLocked lock={lock} /> : null}
          <Text size={15} color={theme.colors.mut}>
            {view.where}
          </Text>
          <Text size={15} color={theme.colors.mut}>
            {view.made}
          </Text>
        </View>
        {waiting ? (
          <View
            style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}
            accessibilityLiveRegion="polite"
          >
            <WaitMark size={12} />
            <Text size={13} color={theme.colors.mut}>
              {waiting}
            </Text>
          </View>
        ) : null}
        {doubt ? (
          <HomeOwnershipNote
            doubt={doubt}
            role={role}
            may={may}
            o={o}
            onAnyway={() => switching.askOwnership(doubt.rule)}
          />
        ) : rowView.note ? (
          <HomeRuleNote text={rowView.note} />
        ) : null}
      </View>
      {burst ? (
        <HomeRuleBurstCard
          view={burst}
          name={detail.name}
          locale={o.locale}
          onEdit={may && !program && !lock ? onChange : null}
        />
      ) : null}
      {pauseCard}
      <HomeCard>
        <View style={{ paddingTop: 18, paddingHorizontal: 22, paddingBottom: 20 }}>
          <Text size={19} lh={1.5} tracking={-0.005}>
            {detail.says}
          </Text>
          <Text size={13} lh={1.45} color={theme.colors.mut} style={{ marginTop: 8 }}>
            {w.page.sentenceNote}
          </Text>
        </View>
        {lock ? <HomeRuleLockFoot lock={lock} /> : null}
        {may && !program && !lock ? (
          <View
            style={{
              paddingVertical: 10,
              paddingHorizontal: 20,
              borderTopWidth: 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <HomeEditorButton
              primary
              label={homeRuleEditorWords(o.locale).open.edit}
              spoken={`${homeRuleEditorWords(o.locale).open.edit} ${detail.name}`}
              onPress={onChange}
            />
          </View>
        ) : null}
        {may && assistant && words ? (
          <View
            style={{
              paddingVertical: 14,
              paddingHorizontal: 20,
              borderTopWidth: 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <HomeAssistantButton
              label={words.edit}
              look={assistant.look}
              onPress={onEdit}
              wide
              disabled={asking.busy}
            />
          </View>
        ) : null}
      </HomeCard>
      {asking.failed ? <HomeRuleNote text={w.agent.failed} /> : null}
      {alarm}
      {checkLine ? (
        <Touchable
          accessibilityRole="link"
          feedback="fade"
          ringRadius={6}
          onPress={onMove}
          testID="home-rule-check"
          style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10 }}
        >
          <Clock size={16} color={theme.colors.mut} strokeWidth={1.75} />
          <Text size={13.5} lh={1.5} color={theme.colors.mut} style={{ flex: 1 }}>
            {checkLine}
          </Text>
        </Touchable>
      ) : null}

      <AccessAllowCards rule={detail.rule} body={detail.body} />
      {operations(burst?.effect ?? null)}
      {lighting}
      {media}
      {reuse}
      {workshop}
      <HomeCard>
        <HomeCardHead icon={Clock} title={w.page.lately} sub={w.page.latelySub} />
        {shownRuns.length === 0 ? (
          <Text size={14} color={theme.colors.mut} style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
            {w.page.noRuns}
          </Text>
        ) : (
          shownRuns.map((run, i) => (
            <RunRow key={run.run} run={run} first={i === 0} extra={runExtra?.(run)} />
          ))
        )}
        <View
          style={{
            flexDirection: 'row',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            paddingVertical: 8,
            paddingHorizontal: 16,
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
          }}
        >
          {more ? (
            <Touchable
              accessibilityRole="button"
              accessibilityLabel={w.page.showAll}
              feedback="wash"
              ringRadius={10}
              onPress={onShowAll}
              style={{
                minHeight: 44,
                paddingHorizontal: 8,
                marginLeft: -8,
                borderRadius: 10,
                justifyContent: 'center',
              }}
            >
              <Text size={13.5} weight={600} color={theme.colors.brand}>
                {w.page.showAll}
              </Text>
            </Touchable>
          ) : loadingAll ? (
            <WaitMark size={12} />
          ) : (
            <View />
          )}
          <Text size={13} color={theme.colors.mut}>
            {w.page.kept}
          </Text>
        </View>
      </HomeCard>
      {skipped}

      {view.takesOver.length ? (
        <HomeCard>
          <HomeCardHead icon={ArrowRightLeft} title={w.page.takesOver} sub={w.page.takesOverSub} />
          {view.takesOver.map((c, i) => (
            <View
              key={c.entity}
              accessible
              accessibilityLabel={`${c.name}, ${c.entity}, ${c.state}`}
              style={{
                paddingVertical: 10,
                paddingHorizontal: 16,
                borderTopWidth: i === 0 ? 0 : 1,
                borderTopColor: theme.colors.line,
                gap: 1,
              }}
            >
              <Text size={14.5} weight={600}>
                {c.name}
              </Text>
              <Text size={12} mono color={theme.colors.mut}>
                {c.entity}
              </Text>
              <Text size={13.5} lh={1.5} color={theme.colors.ink2} style={{ marginTop: 4 }}>
                {c.state}
              </Text>
            </View>
          ))}
          <Foot text={w.page.takesOverFoot} />
        </HomeCard>
      ) : null}

      {view.alerts.length ? (
        <HomeCard>
          <HomeCardHead icon={Bell} title={w.page.alerts} sub={w.page.alertsSub} />
          {view.alerts.map((a, i) => (
            <View
              key={a.at}
              accessible
              accessibilityLabel={[a.title, a.line, a.detail, a.answers].filter(Boolean).join(', ')}
              style={{
                paddingVertical: 10,
                paddingHorizontal: 16,
                borderTopWidth: i === 0 ? 0 : 1,
                borderTopColor: theme.colors.line,
                gap: 1,
              }}
            >
              <Text size={14.5} weight={600}>
                {a.title}
              </Text>
              <Text size={13} color={theme.colors.mut}>
                {a.line}
              </Text>
              <Text size={13.5} lh={1.5} color={theme.colors.ink2} style={{ marginTop: 4 }}>
                {a.detail}
              </Text>
              {a.answers ? (
                <Text size={13.5} lh={1.5} color={theme.colors.ink2}>
                  {a.answers}
                </Text>
              ) : null}
            </View>
          ))}
        </HomeCard>
      ) : null}

      {view.sets.length ? (
        <HomeCard>
          <HomeCardHead icon={SlidersVertical} title={w.page.sets} sub={w.page.setsSub} />
          {view.sets.map((set, i) => {
            const [device, value] = set.text.split(' · ');
            return (
              <Touchable
                key={set.value}
                accessibilityRole="button"
                accessibilityLabel={set.text}
                feedback="wash"
                onPress={() => onDevice(set.device)}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 12,
                  minHeight: 56,
                  paddingVertical: 10,
                  paddingHorizontal: 16,
                  borderTopWidth: i === 0 ? 0 : 1,
                  borderTopColor: theme.colors.line,
                }}
              >
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text size={14.5} weight={500}>
                    {device}
                  </Text>
                  {value ? (
                    <Text size={13} color={theme.colors.mut} style={{ marginTop: 1 }}>
                      {value}
                    </Text>
                  ) : null}
                </View>
                <ChevronRight size={16} color={theme.colors.ink2} strokeWidth={1.75} />
              </Touchable>
            );
          })}
        </HomeCard>
      ) : null}

      {program && view.settings.length ? (
        <HomeCard>
          <HomeCardHead icon={Settings} title={w.page.settings} sub={view.settingsSub} />
          {view.settings.map((s, i) => (
            <View
              key={s.word}
              accessible
              accessibilityLabel={`${s.name}, ${s.value}, ${s.range}`}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                minHeight: 56,
                paddingVertical: 10,
                paddingHorizontal: 16,
                borderTopWidth: i === 0 ? 0 : 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text size={14.5} weight={500}>
                  {s.name}
                </Text>
                <Text size={13} color={theme.colors.mut} style={{ marginTop: 1 }}>
                  {s.range}
                </Text>
              </View>
              <Text size={14} weight={500} mono>
                {s.value}
              </Text>
            </View>
          ))}
          <Foot text={homeRuleSettingsLine(role, assistant?.name ?? null, home, o)} />
        </HomeCard>
      ) : null}

      {may ? (
        <View style={{ gap: 8, marginTop: 4 }}>
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={w.page.delete}
            accessibilityState={{ disabled: deleting, busy: deleting }}
            disabled={deleting}
            feedback="wash"
            ringRadius={10}
            onPress={() => onDelete(view)}
            style={{
              minHeight: 44,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: theme.colors.line2,
              alignItems: 'center',
              justifyContent: 'center',
              paddingHorizontal: 14,
            }}
          >
            <Text size={14} weight={600} color={theme.colors.bad}>
              {w.page.delete}
            </Text>
          </Touchable>
          <Text size={13} color={theme.colors.mut}>
            {view.deleteNote}
          </Text>
          {deleteFailed ? <HomeRuleNote text={w.note.failed} /> : null}
        </View>
      ) : null}
    </>
  );
}

/** The quiet line at a card's foot. */
/**
 * One run on the automation's page: its time in mono, what it did and why, and each value it sent with that value in
 * mono and whether the device confirmed it.
 */
function RunRow({ run, first, extra }: { run: HomeRulePageRunView; first: boolean; extra?: ReactNode }) {
  const theme = useTheme();
  return (
    <View
      style={{
        paddingVertical: 12,
        paddingHorizontal: 16,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
        gap: 2,
      }}
    >
      <Text size={12.5} mono color={theme.colors.mut} style={{ paddingTop: 2 }}>
        {run.time}
      </Text>
      <HomeRunLine run={{ mark: run.mark, text: run.said, warn: run.warn }} big />
      {run.sent.map((sent) => {
        const [before = '', after = ''] = sent.lead.split('{wanted}');
        return (
          <Text
            key={sent.text}
            size={13}
            lh={1.45}
            color={sent.warn ? theme.colors.warnText : theme.colors.mut}
            style={{ paddingLeft: 23, marginTop: 1 }}
          >
            {before}
            <Text size={12} mono color={sent.warn ? theme.colors.warnText : theme.colors.mut}>
              {sent.wanted}
            </Text>
            {`${after} · ${sent.state}`}
          </Text>
        );
      })}
      {extra}
    </View>
  );
}

function Foot({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <View
      style={{
        paddingTop: 12,
        paddingBottom: 14,
        paddingHorizontal: 20,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <Text size={13} lh={1.45} color={theme.colors.mut}>
        {text}
      </Text>
    </View>
  );
}
