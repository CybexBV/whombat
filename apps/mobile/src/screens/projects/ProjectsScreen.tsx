/**
 * All projects, the Projects tab (docs/decisions/projects.md): Places at the left and Search at the right of its top row
 * as on the other tabs, the assistant's line, what changed since the last visit and where to start (from a Whombat
 * that keeps track of visits; opening the tab is the visit), the decisions waiting across projects (`overview.tsx`),
 * then one card per T3 Code project worked on lately — how it is going and why, its goal, the first few pieces of work
 * and how many are at work or need the person — each with its star, which keeps it out of the fold, and the quiet ones
 * folded under them. Below the list, today's numbers for all projects together (each opens its list), the morning
 * briefing's setting (from a Whombat that sends one) and the settle line. Read again every 20 seconds while it shows.
 */
import { codeProjectsSplit } from '@whombat/client';
import { useCodeProjects, useProjectBriefing } from '@whombat/client/react';
import { useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useBurrowBase, useNowLabel } from '../../data/BurrowProvider';
import { type CodeProjectCardView, codeTiles, projectCardView } from '../../data/codeProjects';
import {
  type GoalLineView,
  goalLine,
  type HealthView,
  healthView,
  todayIn,
} from '../../data/projectManagement';
import { useAgentWords } from '../../data/useAgent';
import { useI18n, useMobileT } from '../../i18n';
import { useAppNavigation } from '../../navigation/hooks';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Screen } from '../../ui/headers';
import { CircleCheck } from '../../ui/icons';
import { ErrorState, QuietText, SkeletonRows, ThemedRefreshControl } from '../../ui/primitives';
import { useBottomRoom } from '../../ui/screenBottom';
import { Touchable } from '../../ui/Touchable';
import { TabTop } from '../../ui/topRow';
import { MorningBriefing } from './morning';
import { Briefing, Decisions } from './overview';
import {
  AssistantLine,
  HealthLine,
  LineButton,
  PAGE_SIDE,
  ProjectMark,
  SectionHead,
  SettleLine,
  StarButton,
  T3Notice,
  TodayTiles,
  WorkMark,
} from './parts';

export function ProjectsScreen() {
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { slug } = useBurrowBase();
  const words = useAgentWords();
  const navigation = useAppNavigation();
  const bottomRoom = useBottomRoom();
  const list = useCodeProjects(slug, { live: true });
  const data = list.data;
  const title = t('codeProjects.title');
  const theme = useTheme();
  const [quietOpen, setQuietOpen] = useState(false);
  const timeZone = data?.today.timeZone ?? 'UTC';
  // The box's calendar day for the goals' dates: the list redraws when it turns, not with every tick of the clock.
  const today = useNowLabel((now) => todayIn(now, timeZone));
  const { cards, quiet } = useMemo(() => {
    const split = codeProjectsSplit(data?.projects ?? []);
    const view = (list: typeof split.shown): ProjectCardFull[] =>
      list.map((p) => ({
        ...projectCardView(p, words.Name, rawLocale),
        health: p.health ? healthView(p.health, words.Name, rawLocale) : null,
        goal: p.goal ? goalLine(p.goal, today, rawLocale) : null,
      }));
    return { cards: view(split.shown), quiet: view(split.quiet) };
  }, [data?.projects, words.Name, rawLocale, today]);
  const briefing = useProjectBriefing(slug, data?.briefingAvailable === true);
  const openProjectById = (codeProjectId: string, name: string) =>
    navigation.navigate('CodeProject', { codeProjectId, title: name, back: title });
  const openProject = (card: CodeProjectCardView) => openProjectById(card.id, card.name);
  const tiles = useMemo(() => (data ? codeTiles(data.today, rawLocale) : []), [data, rawLocale]);
  return (
    <Screen>
      <TabTop title={title} />
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          paddingHorizontal: PAGE_SIDE,
          paddingTop: 12,
          paddingBottom: 24 + bottomRoom,
        }}
        refreshControl={
          <ThemedRefreshControl refreshing={list.isRefetching} onRefresh={() => void list.refetch()} />
        }
      >
        {!data ? (
          list.isPending ? (
            <SkeletonRows count={4} lines={2} label={t('codeProjects.loading')} />
          ) : (
            <ErrorState text={t('codeProjects.failed')} onRetry={() => void list.refetch()} />
          )
        ) : (
          <>
            {data.line ? <AssistantLine text={data.line} /> : null}
            <T3Notice t3={data.t3} />
            {briefing ? (
              <Briefing
                briefing={briefing}
                projects={data.projects}
                timeZone={data.today.timeZone}
                onOpen={openProjectById}
              />
            ) : null}
            <Decisions
              projects={data.projects}
              assistant={words.Name}
              back={title}
              onOpen={openProjectById}
            />
            <SectionHead title={t('codeProjects.yourProjects')} />
            {cards.length === 0 ? (
              <QuietText>{t(quiet.length ? 'codeProjects.noneRecent' : 'codeProjects.empty')}</QuietText>
            ) : null}
            {cards.map((card) => (
              <ProjectCard key={card.id} card={card} onPress={() => openProject(card)} />
            ))}
            {quiet.length ? (
              <View style={{ marginTop: 6, marginBottom: 12, gap: 4 }}>
                <Text size={13.5} lh={1.45} color={theme.colors.mut}>
                  {t('codeProjects.quiet', { count: quiet.length })}
                </Text>
                <LineButton
                  label={quietOpen ? t('codeProjects.quietHide') : t('codeProjects.quietShow')}
                  expanded={quietOpen}
                  onPress={() => setQuietOpen((o) => !o)}
                />
              </View>
            ) : null}
            {quietOpen
              ? quiet.map((card) => (
                  <ProjectCard key={card.id} card={card} onPress={() => openProject(card)} />
                ))
              : null}
            <SectionHead title={t('codeProjects.todayAll')} />
            <TodayTiles
              tiles={tiles}
              onOpen={(tile) =>
                navigation.navigate('CodeProjectTile', { tile: tile.tile, title: tile.label, back: title })
              }
            />
            {data.morning ? <MorningBriefing morning={data.morning} timeZone={timeZone} /> : null}
            <SettleLine settle={data.settle} assistant={words.Name} />
          </>
        )}
      </ScrollView>
    </Screen>
  );
}

/** A project's card as the list draws it: the card's words, and how it is going and its goal where the box says. */
interface ProjectCardFull extends CodeProjectCardView {
  health: HealthView | null;
  goal: GoalLineView | null;
}

/**
 * A project's card: its tile, name and repository; how it is going and why (else how busy it is, from a Whombat that
 * doesn't judge); its goal in a line; the first few pieces of work; and how many are at work and need the person. Its
 * star sits over the card's top-right corner rather than inside it, so pressing it doesn't open the project and a screen
 * reader reaches it on its own.
 */
function ProjectCard({ card, onPress }: { card: ProjectCardFull; onPress: () => void }) {
  const theme = useTheme();
  const hasStar = card.favorite !== undefined;
  const health = card.health;
  // With its health shown on top, the counts close the card; without, they lead it, as before.
  const counts = health && (card.working || card.needs);
  const spoken = health
    ? [
        card.name,
        health.spoken,
        card.goal?.text,
        ...card.rows.map((r) => `${r.title}, ${r.where}`),
        card.working,
        card.needs,
      ]
        .filter(Boolean)
        .join('. ')
    : [card.spoken, card.goal?.text].filter(Boolean).join('. ');
  return (
    <View style={{ marginBottom: 10 }}>
      <Touchable
        testID={`code-project-${card.id}`}
        onPress={onPress}
        feedback="wash"
        ringRadius={18}
        accessibilityRole="button"
        accessibilityLabel={spoken}
        style={{
          paddingVertical: 14,
          paddingHorizontal: 16,
          borderRadius: 18,
          borderWidth: 1,
          borderColor: theme.colors.line,
          backgroundColor: theme.colors.sf,
          gap: 9,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingRight: hasStar ? 30 : 0 }}>
          <ProjectMark seed={card.name} letter={card.letter} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text size={17} weight={700} tracking={-0.01} numberOfLines={1}>
              {card.name}
            </Text>
            {card.repo ? (
              <Text size={12} mono color={theme.colors.mut} numberOfLines={1}>
                {card.repo}
              </Text>
            ) : null}
          </View>
        </View>
        {health ? (
          <HealthLine view={health} size={13.5} />
        ) : (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <WorkMark tone={card.tone} />
            <Text size={14} color={theme.colors.ink2} style={{ flex: 1 }}>
              {card.lead}
              {card.lead && card.needs ? ' · ' : ''}
              {card.needs ? (
                <Text size={14} weight={600} color={theme.colors.warnText}>
                  {card.needs}
                </Text>
              ) : null}
            </Text>
          </View>
        )}
        {card.goal ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {card.goal.achieved ? (
              <CircleCheck size={13} color={theme.colors.okText} strokeWidth={2.2} />
            ) : null}
            <Text
              size={13}
              numberOfLines={1}
              color={
                card.goal.late
                  ? theme.colors.bad
                  : card.goal.achieved
                    ? theme.colors.okText
                    : theme.colors.mut
              }
              style={{ flex: 1 }}
            >
              {card.goal.text}
            </Text>
          </View>
        ) : null}
        {card.rows.length ? (
          <View style={{ gap: 5 }}>
            {card.rows.map((row) => (
              <View key={row.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <WorkMark tone={row.tone} />
                <Text size={13.5} color={theme.colors.ink2} numberOfLines={1} style={{ flex: 1 }}>
                  {row.title}
                </Text>
                <Text size={12.5} color={theme.colors.mut} numberOfLines={1} style={{ maxWidth: '40%' }}>
                  {row.where}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
        {counts ? (
          <Text size={12.5} color={theme.colors.mut} style={{ paddingLeft: card.rows.length ? 22 : 0 }}>
            {card.working ?? ''}
            {card.working && card.needs ? ' · ' : ''}
            {card.needs ? (
              <Text size={12.5} weight={600} color={theme.colors.warnText}>
                {card.needs}
              </Text>
            ) : null}
          </Text>
        ) : !health && card.more ? (
          <Text size={12.5} color={theme.colors.mut} style={{ paddingLeft: 24 }}>
            {card.more}
          </Text>
        ) : null}
      </Touchable>
      {card.favorite !== undefined ? (
        <View style={{ position: 'absolute', top: 8, right: 6 }}>
          <StarButton codeProjectId={card.id} name={card.name} favorite={card.favorite} />
        </View>
      ) : null}
    </View>
  );
}
