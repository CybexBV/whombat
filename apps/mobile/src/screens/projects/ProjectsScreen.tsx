/**
 * All projects, the Projects tab (docs/decisions/projects.md): Places at the left and Search at the right of its top row
 * as on the other tabs, the assistant's line, what changed since the last visit and where to start (from a Whombat
 * that keeps track of visits; opening the tab is the visit), the decisions waiting across projects (`overview.tsx`),
 * today's numbers for all projects together (each opens its list), one card
 * per T3 Code project worked on lately with what is at work and what needs the person (each with its star, which keeps
 * it out of the fold), the quiet ones folded under them, and the settle line. Read again every 20 seconds
 * while it shows.
 */
import { codeProjectsSplit } from '@whombat/client';
import { useCodeProjects, useProjectBriefing } from '@whombat/client/react';
import { useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useBurrowBase } from '../../data/BurrowProvider';
import { type CodeProjectCardView, codeTiles, projectCardView } from '../../data/codeProjects';
import { useAgentWords } from '../../data/useAgent';
import { useI18n, useMobileT } from '../../i18n';
import { useAppNavigation } from '../../navigation/hooks';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Screen } from '../../ui/headers';
import { ErrorState, QuietText, SkeletonRows, ThemedRefreshControl } from '../../ui/primitives';
import { useBottomRoom } from '../../ui/screenBottom';
import { Touchable } from '../../ui/Touchable';
import { TabTop } from '../../ui/topRow';
import { Briefing, Decisions } from './overview';
import {
  AssistantLine,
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
  const { cards, quiet } = useMemo(() => {
    const split = codeProjectsSplit(data?.projects ?? []);
    const view = (list: typeof split.shown) => list.map((p) => projectCardView(p, words.Name, rawLocale));
    return { cards: view(split.shown), quiet: view(split.quiet) };
  }, [data?.projects, words.Name, rawLocale]);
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
            <SectionHead title={t('codeProjects.todayAll')} />
            <TodayTiles
              tiles={tiles}
              onOpen={(tile) =>
                navigation.navigate('CodeProjectTile', { tile: tile.tile, title: tile.label, back: title })
              }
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
            <SettleLine settle={data.settle} assistant={words.Name} />
          </>
        )}
      </ScrollView>
    </Screen>
  );
}

/**
 * A project's card: its tile, name and repository, how busy it is, and the first few pieces of work. Its star sits over
 * the card's top-right corner rather than inside it, so pressing it doesn't open the project and a screen reader reaches
 * it on its own.
 */
function ProjectCard({ card, onPress }: { card: CodeProjectCardView; onPress: () => void }) {
  const theme = useTheme();
  const hasStar = card.favorite !== undefined;
  return (
    <View style={{ marginBottom: 10 }}>
      <Touchable
        testID={`code-project-${card.id}`}
        onPress={onPress}
        feedback="wash"
        ringRadius={18}
        accessibilityRole="button"
        accessibilityLabel={card.spoken}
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
        {card.more ? (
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
