/**
 * The list behind one of today's numbers (docs/decisions/projects.md), for one project or all of them, today or this
 * week: each change with its kind (Fix, New, Other, or still being read) and where that came from, each issue solved,
 * what reached Beta and each thread settled. A row opens where it lives (GitHub).
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useCodeTile } from '@whombat/client/react';
import { CODE_TILES, type CodeTile } from '@whombat/core';
import { useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useBurrowBase } from '../../data/BurrowProvider';
import { tileRows } from '../../data/codeProjects';
import { useAgentWords } from '../../data/useAgent';
import { useI18n, useMobileT } from '../../i18n';
import { backWordUnder } from '../../navigation/backWord';
import { useOpenUrl } from '../../navigation/hooks';
import type { RootStackParamList } from '../../navigation/routes';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { BackBar, Screen } from '../../ui/headers';
import { Chip, ErrorState, QuietText, SkeletonRows, ThemedRefreshControl } from '../../ui/primitives';
import { useBottomRoom } from '../../ui/screenBottom';
import { Touchable } from '../../ui/Touchable';
import { PAGE_SIDE } from './parts';

type Props = NativeStackScreenProps<RootStackParamList, 'CodeProjectTile'>;

const RANGES = ['today', 'week'] as const;

export function CodeProjectTileScreen({ navigation, route }: Props) {
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const theme = useTheme();
  const { slug, timeZone } = useBurrowBase();
  const words = useAgentWords();
  const openUrl = useOpenUrl();
  const bottomRoom = useBottomRoom();
  const { codeProjectId, title, back } = route.params;
  // A link names any word; only the place's own tiles are asked for.
  const tile: CodeTile = (CODE_TILES as readonly string[]).includes(route.params.tile)
    ? (route.params.tile as CodeTile)
    : 'landed';
  const [range, setRange] = useState<(typeof RANGES)[number]>(
    route.params.range === 'week' ? 'week' : 'today',
  );
  const list = useCodeTile(slug, tile, { codeProjectId: codeProjectId ?? null, range });
  const rows = useMemo(
    () => (list.data ? tileRows(list.data, words.Name, timeZone, rawLocale) : []),
    [list.data, words.Name, timeZone, rawLocale],
  );
  const goBack = () =>
    navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs', { screen: 'Projects' });
  return (
    <Screen>
      <BackBar label={back ?? backWordUnder(navigation.getState(), route.key, rawLocale)} onPress={goBack} />
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: PAGE_SIDE, paddingBottom: 28 + bottomRoom }}
        refreshControl={
          <ThemedRefreshControl refreshing={list.isRefetching} onRefresh={() => void list.refetch()} />
        }
      >
        <Text
          size={25}
          weight={700}
          tracking={-0.02}
          accessibilityRole="header"
          style={{ paddingBottom: 12 }}
        >
          {title ?? t(`codeProjects.tile.${tile}`)}
        </Text>
        <View
          accessibilityRole="tablist"
          accessibilityLabel={t('codeProjects.list.range')}
          style={{ flexDirection: 'row', gap: 8, paddingBottom: 12 }}
        >
          {RANGES.map((r) => (
            <Chip
              key={r}
              label={t(`codeProjects.list.${r}`)}
              active={range === r}
              onPress={() => setRange(r)}
            />
          ))}
        </View>
        {!list.data ? (
          list.isPending ? (
            <SkeletonRows count={6} lines={2} label={t('codeProjects.loading')} />
          ) : (
            <ErrorState text={t('codeProjects.list.failed')} onRetry={() => void list.refetch()} />
          )
        ) : rows.length === 0 ? (
          <QuietText>
            {t(range === 'today' ? 'codeProjects.list.emptyToday' : 'codeProjects.list.emptyWeek')}
          </QuietText>
        ) : (
          rows.map((row, i) => (
            <Touchable
              key={row.key}
              onPress={() => row.url && openUrl(row.url)}
              disabled={!row.url}
              feedback="wash"
              ringRadius={12}
              accessibilityRole={row.url ? 'link' : undefined}
              accessibilityLabel={[row.title, row.kind?.word, row.line, row.kind?.from]
                .filter(Boolean)
                .join('. ')}
              style={{
                flexDirection: 'row',
                alignItems: 'flex-start',
                gap: 10,
                minHeight: 44,
                paddingVertical: 11,
                borderTopWidth: i === 0 ? 0 : 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <View style={{ flex: 1, gap: 3 }}>
                <Text size={15} lh={1.4}>
                  {row.title}
                </Text>
                <Text size={12.5} mono color={theme.colors.mut}>
                  {row.line}
                </Text>
                {row.kind?.from ? (
                  <Text size={12.5} color={theme.colors.mut}>
                    {row.kind.from}
                  </Text>
                ) : null}
              </View>
              {row.kind ? (
                <View
                  style={{
                    paddingVertical: 2,
                    paddingHorizontal: 8,
                    borderRadius: 999,
                    borderWidth: 1,
                    borderColor: theme.colors.line2,
                  }}
                >
                  <Text size={11.5} weight={500} color={theme.colors.ink2}>
                    {row.kind.word}
                  </Text>
                </View>
              ) : null}
            </Touchable>
          ))
        )}
      </ScrollView>
    </Screen>
  );
}
