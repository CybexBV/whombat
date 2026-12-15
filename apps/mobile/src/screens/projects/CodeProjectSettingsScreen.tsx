/**
 * A project's settings on the phone, read-only (docs/decisions/projects.md): what is its own and that the web changes
 * them, whether the assistant looks after the person's own threads, the models for each kind of work (Own or
 * Settings), the council and the usual finish line. Changing them is on the web, as Settings → Software development.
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
import { PAGE_SIDE, SectionHead } from './parts';

type Props = NativeStackScreenProps<RootStackParamList, 'CodeProjectSettings'>;

export function CodeProjectSettingsScreen({ navigation, route }: Props) {
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const theme = useTheme();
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
          size={28}
          weight={700}
          tracking={-0.02}
          accessibilityRole="header"
          style={{ paddingBottom: 10 }}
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
            <View
              style={{
                padding: 14,
                borderRadius: 16,
                backgroundColor: theme.colors.sf2,
              }}
            >
              <Text size={14.5} lh={1.45} color={theme.colors.ink2}>
                {view.head}
              </Text>
            </View>
            <SectionHead title={t('codeProjects.settings.ownThreads')} />
            <Text size={15} lh={1.45}>
              {view.ownThreads}
            </Text>
            <SectionHead title={t('codeProjects.settings.kinds')} />
            {view.kinds.map((row, i) => (
              <SettingRow key={row.key} row={row} first={i === 0} />
            ))}
            <SectionHead title={t('codeProjects.settings.council')} />
            <SettingRow row={view.council} first />
            <SectionHead title={t('codeProjects.settings.finish')} />
            <SettingRow row={view.finish} first />
          </>
        )}
      </ScrollView>
    </Screen>
  );
}

/** One setting: its name, what is in force, and where that comes from (Own or Settings). */
function SettingRow({ row, first }: { row: CodeSettingRow; first: boolean }) {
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
        paddingVertical: 10,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Text size={15} weight={500}>
          {row.label}
        </Text>
        <Text size={13} lh={1.4} color={theme.colors.mut}>
          {row.summary}
        </Text>
      </View>
      <View
        style={{
          paddingVertical: 2,
          paddingHorizontal: 8,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: row.own ? theme.colors.brand : theme.colors.line2,
        }}
      >
        <Text size={11.5} weight={500} color={row.own ? theme.colors.brand : theme.colors.mut}>
          {source}
        </Text>
      </View>
    </View>
  );
}
