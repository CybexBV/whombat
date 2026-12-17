/**
 * The switch-over from Home Assistant on the phone (Home API 2.1; docs/design-handoff/home-automations/ NOTES 9,
 * `switchover-app`): from the automations list alone, how many of the automations Home brought in it runs now, a bar
 * and its key, then Needs a look, Home Assistant still runs these (Take over), Home runs these (Hand back) and Off in
 * both (Switch on), one row per Home Assistant automation with Home's version by name and its sentence. A button
 * switches the whole automation, at once. Owners and admins see whether Home Assistant answers; members read it
 * without buttons.
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQuery } from '@tanstack/react-query';
import {
  type HomeSwitchOverSection,
  homeRuleChecksSpoken,
  homeRuleProblemNote,
  homeRulesWords,
  homeSince,
  homeSwitchOverView,
  homeTakeOverView,
} from '@whombat/client/home-box';
import { homeAppQueryKey, useHomeRules } from '@whombat/client/home-box-app/react';
import { ScrollView, View } from 'react-native';
import { homeFill } from '../../data/homeSection';
import { HaMark } from '../../homeBoxApp/migrateParts';
import { useI18n } from '../../i18n';
import { useHomeHere, useHomeLive } from '../../managed/useHomeBox';
import type { RootStackParamList } from '../../navigation/routes';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { BackBar, Screen } from '../../ui/headers';
import {
  ArrowLeftRight,
  Check,
  CircleMinus,
  Cloud,
  Info,
  type LucideIcon,
  TriangleAlert,
} from '../../ui/icons';
import { ThemedRefreshControl } from '../../ui/primitives';
import { useBottomRoom } from '../../ui/screenBottom';
import { Touchable } from '../../ui/Touchable';
import { HomePauseCard, useHomeControls, WaitMark } from './controls';
import { HomeLightingImportsCard } from './HomeLightingRepair';
import { HomeImportGapsCard, HomeSwitchReviewSheet } from './operationReview';
import {
  HOME_SIDE,
  HomeCard,
  HomeCardHead,
  HomeDot,
  HomeQuietLine,
  HomeReading,
  useHomeOptions,
} from './parts';
import { HomeRuleNote, HomeSwitchOverBar, HomeSwitchOverKey } from './rules';
import { useHomeRulesHere, useHomeRulesKit } from './rulesHere';
import { HomeTakeOverChecks, useHomeCheckNeeded } from './takeOver';

type Props = NativeStackScreenProps<RootStackParamList, 'HomeSwitchOver'>;

const SECTION_ICONS: Record<HomeSwitchOverSection, LucideIcon> = {
  look: TriangleAlert,
  still: Cloud,
  taken: Check,
  both: CircleMinus,
};

export function HomeSwitchOverScreen({ navigation, route }: Props) {
  const { rawLocale } = useI18n();
  const w = homeRulesWords(rawLocale);
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  const o = useHomeOptions();
  const here = useHomeHere();
  useHomeLive(here);
  const rules = useHomeRulesHere();
  const all = useHomeRules(rules?.app ?? null, { enabled: rules !== null });
  const kit = useHomeRulesKit(rules, o);
  const { card } = useHomeControls(here, o);
  // Whether Home Assistant answers is an admin's read: only owners and admins see it.
  const ha = useQuery({
    queryKey: homeAppQueryKey('homeAssistant', {}),
    queryFn: () => (rules as NonNullable<typeof rules>).app.call('homeAssistant', {}),
    enabled: rules?.may === true,
    retry: false,
    staleTime: 30_000,
  });
  const homeBox = route.params?.homeBox;
  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs'));
  useHomeCheckNeeded(kit.switching, all.data?.rules, rules, o);
  // From 2.14 a rule takes over only once its check matched: those still checked come first, with their checks.
  const take =
    all.data && rules && homeRuleChecksSpoken({ major: 2, minor: rules.minor })
      ? homeTakeOverView(all.data.rules, { ...o, role: rules.role })
      : null;
  const checking = take && take.rules.size > 0 ? take : null;
  const rest = all.data
    ? checking
      ? all.data.rules.filter((row) => !checking.rules.has(row.rule))
      : all.data.rules
    : null;
  const view = rest ? homeSwitchOverView(rest, { ...o, role: rules?.role ?? null }) : null;
  const openRule = (rule: string) =>
    navigation.push('HomeRule', {
      rule,
      back: checking ? checking.title : w.switchOver.title,
      ...(homeBox ? { homeBox } : {}),
    });
  const connection = ha.data?.connection ?? null;
  const pending = kit.switching.pending;

  return (
    <Screen>
      <BackBar label={route.params?.back ?? w.page.back} onPress={goBack} />
      <ScrollView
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
              refreshing={all.isRefetching}
              onRefresh={() => {
                void all.refetch();
                if (rules.may) void ha.refetch();
              }}
            />
          ) : undefined
        }
      >
        <View style={{ gap: 6 }}>
          {checking ? (
            // With checks this is one of the move's pages: the move's kicker over a move's title.
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, marginBottom: 2 }}>
              <HaMark size={14} />
              <Text size={11.5} weight={500} mono uppercase tracking={0.08} color={theme.colors.mut}>
                {checking.kick}
              </Text>
            </View>
          ) : null}
          <Text
            size={checking ? 25 : 24}
            weight={700}
            lh={checking ? 1.2 : 1.15}
            tracking={-0.02}
            accessibilityRole="header"
          >
            {checking ? checking.title : w.switchOver.title}
          </Text>
          <Text size={15} lh={1.5} color={checking ? theme.colors.ink2 : theme.colors.mut}>
            {checking ? checking.lead : w.switchOver.sub}
          </Text>
          {rules?.may && connection ? (
            <View
              style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}
              accessible
              accessibilityLiveRegion="polite"
            >
              <HomeDot tone={connection.state === 'ok' ? 'ok' : 'warn'} />
              <Text size={15} color={theme.colors.mut}>
                {connection.state === 'ok'
                  ? w.switchOver.answers
                  : homeFill(w.switchOver.unreachable, { time: homeSince(connection.checked, o) })}
              </Text>
            </View>
          ) : null}
        </View>
        <HomePauseCard
          card={card}
          {...(homeBox && {
            onSettings: () => navigation.push('HomeBoxSettings', { box: homeBox, back: rules?.home ?? '' }),
          })}
        />
        {!rules || !view ? (
          <HomeReading failed={all.isError} onRetry={() => void all.refetch()} />
        ) : view.total === 0 && !checking ? (
          <HomeQuietLine icon={Info} text={w.switchOver.none} />
        ) : (
          <>
            {checking ? (
              <HomeTakeOverChecks
                view={checking}
                switching={kit.switching}
                o={o}
                app={rules.app}
                onOpen={(rule) => openRule(rule.rule)}
              />
            ) : null}
            {checking ? null : (
              <HomeCard>
                <View style={{ paddingVertical: 18, paddingHorizontal: 20, gap: 14 }}>
                  <View>
                    <Text size={34} weight={500} mono tracking={-0.02} lh={1}>
                      {String(view.counts.taken)}
                      <Text size={16} mono color={theme.colors.mut}>
                        {` ${homeFill(w.switchOver.of, { count: view.total })}`}
                      </Text>
                    </Text>
                    <Text size={14} color={theme.colors.ink2} style={{ marginTop: 6 }}>
                      {w.switchOver.runBy}
                    </Text>
                  </View>
                  <View style={{ gap: 10 }}>
                    <HomeSwitchOverBar counts={view.counts} label={view.barLabel} height={10} />
                    <HomeSwitchOverKey
                      items={[
                        { key: 'taken', text: homeFill(w.switchOver.keyTaken, { count: view.counts.taken }) },
                        { key: 'look', text: homeFill(w.switchOver.keyLook, { count: view.counts.look }) },
                        { key: 'still', text: homeFill(w.switchOver.keyStill, { count: view.counts.still }) },
                        { key: 'both', text: homeFill(w.switchOver.keyBoth, { count: view.counts.both }) },
                      ]}
                    />
                  </View>
                </View>
              </HomeCard>
            )}
            {checking ? null : <HomeQuietLine icon={Info} text={w.switchOver.explain} />}
            {kit.switching.error ? <HomeRuleNote text={w.note.failed} /> : null}
            {view.sections.map((section) => {
              const Icon = SECTION_ICONS[section.section];
              return (
                <HomeCard key={section.section}>
                  <HomeCardHead
                    icon={Icon}
                    title={`${section.title} · ${section.rows.length}`}
                    sub={section.sub}
                    {...(section.section === 'look' && { warn: true })}
                  />
                  {section.rows.map((row, i) => {
                    const waiting = pending.get(row.rule.rule) ?? null;
                    const note =
                      section.section === 'look'
                        ? homeRuleProblemNote(row.rule, { ...o, names: kit.names })
                        : kit.switching.failed.has(row.rule.rule)
                          ? w.note.notTaken
                          : null;
                    return (
                      <View
                        key={row.entity}
                        style={{
                          paddingVertical: 13,
                          paddingHorizontal: 16,
                          borderTopWidth: i === 0 ? 0 : 1,
                          borderTopColor: theme.colors.line,
                          gap: 10,
                        }}
                      >
                        <View style={{ gap: 1 }}>
                          <Text size={14.5} weight={600}>
                            {row.name}
                          </Text>
                          <Text size={13} lh={1.45} color={theme.colors.mut}>
                            <Text size={12} mono color={theme.colors.mut}>
                              {row.entity}
                            </Text>
                            {` · ${row.state}`}
                          </Text>
                          <Text size={13.5} lh={1.5} color={theme.colors.ink2} style={{ marginTop: 4 }}>
                            {`${w.switchOver.homesVersion} `}
                            <Text
                              size={13.5}
                              lh={1.5}
                              weight={600}
                              accessibilityRole="link"
                              onPress={() => openRule(row.rule.rule)}
                            >
                              {row.rule.name}
                            </Text>
                            {`. ${row.rule.says}`}
                          </Text>
                        </View>
                        {row.action ? (
                          <Touchable
                            accessibilityRole="button"
                            accessibilityLabel={`${row.action.label}: ${row.name}`}
                            accessibilityState={{ busy: waiting !== null, disabled: waiting !== null }}
                            disabled={waiting !== null}
                            feedback="wash"
                            ringRadius={10}
                            onPress={() => void kit.switching.set(row.rule.rule, row.action?.on ?? true)}
                            style={{
                              minHeight: 44,
                              borderRadius: 10,
                              borderWidth: 1,
                              borderColor: row.action.on ? theme.colors.line2 : 'transparent',
                              flexDirection: 'row',
                              gap: 8,
                              alignItems: 'center',
                              justifyContent: 'center',
                              paddingHorizontal: 14,
                            }}
                          >
                            {waiting ? <WaitMark size={12} /> : null}
                            <Text
                              size={13.5}
                              weight={600}
                              color={row.action.on ? theme.colors.ink : theme.colors.brand}
                            >
                              {row.action.label}
                            </Text>
                          </Touchable>
                        ) : null}
                        {note ? <HomeRuleNote text={note} /> : null}
                      </View>
                    );
                  })}
                </HomeCard>
              );
            })}
            {checking ? <HomeQuietLine icon={ArrowLeftRight} text={checking.foot} /> : null}
            <HomeQuietLine icon={Info} text={w.switchOver.notBrought} />
            {rules?.may ? <HomeImportGapsCard rules={rules} locale={o.locale ?? null} /> : null}
            {rules?.may ? (
              <HomeLightingImportsCard
                key={`lighting:${rules.scope.box}:${rules.scope.state.phase === 'open' ? rules.scope.state.you.person : ''}`}
                rules={rules}
                o={o}
                onOpenRule={openRule}
              />
            ) : null}
          </>
        )}
      </ScrollView>
      <HomeSwitchReviewSheet rules={rules} kit={kit} />
    </Screen>
  );
}
