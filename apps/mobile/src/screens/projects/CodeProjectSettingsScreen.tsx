/**
 * A project's settings on the phone, read-only (docs/decisions/projects.md): what is its own and that the web changes
 * them, whether the assistant looks after the person's own threads, the models for each kind of work, the council and
 * (with a repository) the usual finish line, each marked Own or Settings. Changing them is on the web, as Settings → Software development.
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useCodeProjectSettings } from '@whombat/client/react';
import { useMemo } from 'react';
import { ScrollView, View } from 'react-native';
import { useBurrowBase } from '../../data/BurrowProvider';
import { type CodeSettingRow, settingsView } from '../../data/codeProjects';
import { useAgentWords } from '../../data/useAgent';
import { useI18n, useMobileT } from '../../i18n';
import { backWordUnder } from '../../navigation/backWord';
import type { RootStackParamList } from '../../navigation/routes';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { BackBar, Screen } from '../../ui/headers';
import { PlacesButton } from '../../ui/places';
import { ErrorState, SkeletonRows, ThemedRefreshControl } from '../../ui/primitives';
import { useBottomRoom } from '../../ui/screenBottom';
import { Badge, PAGE_SIDE, SectionHead } from './parts';

type Props = NativeStackScreenProps<RootStackParamList, 'CodeProjectSettings'>;

export function CodeProjectSettingsScreen({ navigation, route }: Props) {
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { slug } = useBurrowBase();
  const words = useAgentWords();
  const bottomRoom = useBottomRoom();
  const { codeProjectId, title: titleParam, back } = route.params;
  const query = useCodeProjectSettings(slug, codeProjectId);
  const view = useMemo(
    () => (query.data ? settingsView(query.data, words.Name, rawLocale) : null),
    [query.data, words.Name, rawLocale],
  );
  const name = query.data?.project.name ?? titleParam ?? '';
  const goBack = () =>
    navigation.canGoBack()
      ? navigation.goBack()
      : navigation.navigate('CodeProject', { codeProjectId, title: name });
  return (
    <Screen>
      <BackBar
        label={back ?? (name || backWordUnder(navigation.getState(), route.key, rawLocale))}
        onPress={goBack}
        right={<PlacesButton current="projects" here={t('codeProjects.settings.title')} />}
      />
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: PAGE_SIDE, paddingBottom: 28 + bottomRoom }}
        refreshControl={
          <ThemedRefreshControl refreshing={query.isRefetching} onRefresh={() => void query.refetch()} />
        }
      >
        <Text
          size={30}
          weight={700}
          tracking={-0.02}
          accessibilityRole="header"
          style={{ paddingTop: 2, paddingBottom: 8 }}
        >
          {t('codeProjects.settings.title')}
        </Text>
        {!view ? (
          query.isPending ? (
            <SkeletonRows count={6} lines={2} label={t('codeProjects.settings.loading')} />
          ) : (
            <ErrorState text={t('codeProjects.settings.failed')} onRetry={() => void query.refetch()} />
          )
        ) : (
          <>
            <HeadNote head={view.head} bold={view.headBold} />
            <SectionHead title={t('codeProjects.settings.ownThreads')} />
            <InForce text={view.ownThreads} />
            <SectionHead title={t('codeProjects.settings.kinds')} />
            {view.kinds.map((row) => (
              <SettingRow key={row.key} row={row} />
            ))}
            <SectionHead title={t('codeProjects.settings.council')} end={<Source own={view.council.own} />} />
            <InForce text={view.council.summary} own={view.council.own} />
            {view.finish ? (
              <>
                <SectionHead
                  title={t('codeProjects.settings.finish')}
                  end={<Source own={view.finish.own} />}
                />
                <InForce text={view.finish.summary} own={view.finish.own} />
              </>
            ) : null}
          </>
        )}
      </ScrollView>
    </Screen>
  );
}

/** What is the project's own, its names in bold, and that the web changes them. */
function HeadNote({ head, bold }: { head: string; bold: string | null }) {
  const theme = useTheme();
  const at = bold ? head.indexOf(bold) : -1;
  if (!bold || at < 0)
    return (
      <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
        {head}
      </Text>
    );
  return (
    <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
      {head.slice(0, at)}
      <Text size={13.5} lh={1.45} weight={600}>
        {bold}
      </Text>
      {head.slice(at + bold.length)}
    </Text>
  );
}

/** Where a section's setting comes from, after its rule; the box under it says so to a screen reader. */
function Source({ own }: { own: boolean }) {
  const { t } = useMobileT();
  return (
    <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <Badge
        text={own ? t('codeProjects.settings.fromOwn') : t('codeProjects.settings.fromSettings')}
        filled={own}
      />
    </View>
  );
}

/** One setting in force, in a quiet box; `own` says, to a screen reader, that it is the project's own. */
function InForce({ text, own }: { text: string; own?: boolean }) {
  const theme = useTheme();
  const { t } = useMobileT();
  const spoken =
    own === undefined
      ? text
      : `${text}. ${own ? t('codeProjects.settings.ownSpoken') : t('codeProjects.settings.settingsSpoken')}`;
  return (
    <View
      accessible
      accessibilityLabel={spoken}
      style={{
        paddingVertical: 9,
        paddingHorizontal: 12,
        borderRadius: 10,
        backgroundColor: theme.colors.sf2,
      }}
    >
      <Text size={13.5} lh={1.4} color={theme.colors.ink2}>
        {text}
      </Text>
    </View>
  );
}

/** One kind of work: its name, what is in force, and where that comes from (Own or Settings). */
function SettingRow({ row }: { row: CodeSettingRow }) {
  const theme = useTheme();
  const { t } = useMobileT();
  const source = row.own ? t('codeProjects.settings.fromOwn') : t('codeProjects.settings.fromSettings');
  const sourceSpoken = row.own
    ? t('codeProjects.settings.ownSpoken')
    : t('codeProjects.settings.settingsSpoken');
  return (
    <View
      accessible
      accessibilityLabel={`${row.label}: ${row.summary}. ${sourceSpoken}`}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        minHeight: 44,
        paddingVertical: 11,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flex: 1, gap: 1 }}>
        <Text size={14.5} weight={600}>
          {row.label}
        </Text>
        <Text size={12.5} lh={1.4} color={theme.colors.mut}>
          {row.summary}
        </Text>
      </View>
      <Badge text={source} filled={row.own} />
    </View>
  );
}
