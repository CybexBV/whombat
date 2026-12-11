/**
 * Set up Compare on the phone (docs/decisions/home.md, Home API 1.1), owners only: which Home Assistant entity Compare
 * checks each value against. How many values there are and how many have none, filters (all, without an entity, by
 * maker), each value with where it comes from and its entity in a field, the Home box's suggestion with Use it, Use N
 * suggestions, Show more page by page, and Save N changes (sent at most 200 at a time). Changes typed under one filter
 * stay when another is chosen. Home Assistant is only read. The rules are the shared `@whombat/client/home-box`'s.
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  formatHomeMaker,
  type HomeMappingDraft,
  type HomeMappingRowView,
  homeBoxErrorText,
  homeBoxWords,
  homeEntityInput,
  homeMappingBatches,
  homeMappingChanges,
  homeMappingCounts,
  homeMappingRowView,
  homeMappingSuggestions,
  homeMappingUseAll,
  homeSetupWords,
  MAKERS,
  type Maker,
  type MappingRow,
} from '@whombat/client/home-box';
import { useHomeCompareMap, useHomeMapping } from '@whombat/client/home-box/react';
import { memo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, ScrollView, View } from 'react-native';
import { toasts } from '../../data/toast';
import { useI18n } from '../../i18n';
import { ErrorLine } from '../../managed/ui';
import { useHomeHere, useHomeMaySetUp } from '../../managed/useHomeBox';
import type { RootStackParamList } from '../../navigation/routes';
import { Text } from '../../theme/Text';
import { TextInput } from '../../theme/TextInput';
import { useTheme } from '../../theme/theme';
import { textMetrics } from '../../theme/type';
import { BackBar, Screen } from '../../ui/headers';
import { Eye } from '../../ui/icons';
import { PlacesButton } from '../../ui/places';
import { Button, Chip } from '../../ui/primitives';
import { useBottomRoom } from '../../ui/screenBottom';
import {
  HOME_SIDE,
  HomeNotPaired,
  HomeQuietLine,
  HomeReading,
  HomeSmallButton,
  HomeTitle,
  useHomeOptions,
} from './parts';

type Props = NativeStackScreenProps<RootStackParamList, 'HomeMapping'>;

type Filter = { kind: 'all' } | { kind: 'unmapped' } | { kind: 'maker'; maker: Maker };

export function HomeMappingScreen({ navigation, route }: Props) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  const o = useHomeOptions();
  const owner = useHomeMaySetUp();
  const here = useHomeHere();
  const box = here.box;
  const w = homeSetupWords(rawLocale).mapping;
  // A plural, not a hook: named so the linter doesn't take it for one.
  const suggestionsLabel = w.useAll;
  const [filter, setFilter] = useState<Filter>({ kind: 'all' });
  const mapping = useHomeMapping(
    here.api,
    filter.kind === 'maker' ? { maker: filter.maker } : filter.kind === 'unmapped' ? { unmapped: true } : {},
    box !== null && owner,
  );
  const map = useHomeCompareMap(here.api);
  const [draft, setDraft] = useState<HomeMappingDraft>({});
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Every row read so far, under any filter, so a change typed under one filter is still saved under another.
  const seen = useRef(new Map<string, MappingRow>());
  const pages = mapping.data?.pages ?? [];
  const rows: MappingRow[] = [];
  for (const page of pages)
    for (const row of page.rows) {
      seen.current.set(row.value, row);
      rows.push(row);
    }
  const first = pages[0];
  const changes = homeMappingChanges([...seen.current.values()], draft);
  const suggestions = homeMappingSuggestions(rows, draft);
  const goBack = () =>
    navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Home', { tab: 'compare' });

  const type = (value: string, entity: string) => setDraft((d) => ({ ...d, [value]: entity }));
  const save = async () => {
    if (saving || changes.map.length === 0) return;
    setSaving(true);
    setProblem(null);
    try {
      let last: { mapped: number; unmapped: number } | null = null;
      for (const batch of homeMappingBatches(changes.map)) {
        last = await map.mutateAsync(batch);
        // Saved: the rows read so far take the new entities, so a value no longer listed under this filter isn't a
        // change still to save, and the form lets go of them.
        for (const m of batch) {
          const row = seen.current.get(m.value);
          if (row) seen.current.set(m.value, { ...row, entity: m.entity });
        }
        setDraft((d) => {
          const next = { ...d };
          for (const m of batch) delete next[m.value];
          return next;
        });
      }
      if (last)
        toasts.show(
          w.saved.replace('{mapped}', String(last.mapped)).replace('{unmapped}', String(last.unmapped)),
        );
    } catch (error) {
      setProblem(homeBoxErrorText(error, { locale: rawLocale }));
    } finally {
      setSaving(false);
    }
  };

  const chips: { key: string; label: string; filter: Filter }[] = [
    { key: 'all', label: w.all, filter: { kind: 'all' } },
    { key: 'unmapped', label: w.unmapped, filter: { kind: 'unmapped' } },
    ...MAKERS.map((maker) => ({
      key: maker,
      label: formatHomeMaker(maker, rawLocale),
      filter: { kind: 'maker' as const, maker },
    })),
  ];
  const chosen = (f: Filter) =>
    f.kind === filter.kind && (f.kind !== 'maker' || (filter.kind === 'maker' && f.maker === filter.maker));

  const header = (
    <View style={{ gap: 12, paddingBottom: 12 }}>
      <View style={{ gap: 6 }}>
        <HomeTitle title={w.title} small />
        <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
          {w.lead}
        </Text>
        {first ? (
          <Text size={13.5} mono color={theme.colors.mut} accessibilityLiveRegion="polite">
            {homeMappingCounts(first, o)}
          </Text>
        ) : null}
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        accessibilityRole="tablist"
        accessibilityLabel={w.filters}
        style={{ marginHorizontal: -HOME_SIDE }}
        contentContainerStyle={{ paddingHorizontal: HOME_SIDE, gap: 8, paddingVertical: 7 }}
      >
        {chips.map((chip) => (
          <Chip
            key={chip.key}
            label={chip.label}
            active={chosen(chip.filter)}
            onPress={() => setFilter(chip.filter)}
          />
        ))}
      </ScrollView>
      {suggestions > 0 ? (
        <View style={{ alignSelf: 'flex-start' }}>
          <HomeSmallButton
            label={suggestionsLabel(suggestions)}
            onPress={() => setDraft((d) => homeMappingUseAll(rows, d))}
          />
        </View>
      ) : null}
    </View>
  );

  const footer = (
    <View style={{ gap: 12, paddingTop: 12 }}>
      {mapping.hasNextPage ? (
        <HomeSmallButton
          label={w.more}
          disabled={mapping.isFetchingNextPage}
          onPress={() => void mapping.fetchNextPage()}
        />
      ) : null}
      {mapping.isFetching && !mapping.isFetchingNextPage ? (
        <ActivityIndicator color={theme.colors.mut} />
      ) : null}
      {mapping.isSuccess && rows.length === 0 ? (
        <Text size={14.5} color={theme.colors.mut}>
          {w.empty}
        </Text>
      ) : null}
      <HomeQuietLine icon={Eye} text={homeBoxWords(rawLocale).section.compareNote} />
    </View>
  );

  const pending = changes.map.length;
  return (
    <Screen>
      <BackBar
        label={route.params?.back ?? w.back}
        onPress={goBack}
        right={<PlacesButton current="home" here={w.title} />}
      />
      {!box ? (
        <View style={{ paddingHorizontal: HOME_SIDE }}>
          {here.status.isLoading || here.status.isError ? (
            <HomeReading failed={here.status.isError} onRetry={() => void here.status.refetch()} />
          ) : (
            <HomeNotPaired />
          )}
        </View>
      ) : !owner ? (
        <View style={{ paddingHorizontal: HOME_SIDE, gap: 8 }}>
          <HomeTitle title={w.title} small />
          <Text size={14.5} lh={1.5} color={theme.colors.mut}>
            {homeBoxWords(rawLocale).page.ownersOnly}
          </Text>
        </View>
      ) : !mapping.data ? (
        <View style={{ paddingHorizontal: HOME_SIDE }}>
          <HomeReading failed={mapping.isError} onRetry={() => void mapping.refetch()} />
        </View>
      ) : (
        <>
          <FlatList
            style={{ flex: 1 }}
            data={rows}
            keyExtractor={(row) => row.value}
            keyboardShouldPersistTaps="handled"
            ListHeaderComponent={header}
            ListFooterComponent={footer}
            contentContainerStyle={{
              paddingHorizontal: HOME_SIDE,
              paddingTop: 6,
              paddingBottom: 28 + (pending > 0 || changes.invalid > 0 ? 0 : bottomRoom),
            }}
            renderItem={({ item, index }) => (
              <MappingRowItem
                view={homeMappingRowView(item, draft, o)}
                first={index === 0}
                last={index === rows.length - 1}
                onType={type}
              />
            )}
          />
          {pending > 0 || changes.invalid > 0 || problem ? (
            <View
              style={{
                paddingHorizontal: HOME_SIDE,
                paddingTop: 10,
                paddingBottom: 10 + bottomRoom,
                gap: 6,
                borderTopWidth: 1,
                borderTopColor: theme.colors.line,
                backgroundColor: theme.colors.bg,
              }}
            >
              <ErrorLine text={problem} />
              <Button
                label={saving ? w.saving : w.save(pending)}
                size="lg"
                busy={saving}
                disabled={pending === 0}
                onPress={() => void save()}
              />
              <Button label={w.undo} variant="quiet" onPress={() => setDraft({})} />
            </View>
          ) : null}
        </>
      )}
    </Screen>
  );
}

/**
 * A value: its name, where it comes from (the value's id in mono, its maker, From Bring in), the entity in a mono field
 * with what is wrong with it, and the Home box's suggestion with Use it.
 */
const MappingRowItem = memo(function MappingRowItem({
  view,
  first,
  last,
  onType,
}: {
  view: HomeMappingRowView;
  first: boolean;
  last: boolean;
  onType: (value: string, entity: string) => void;
}) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const w = homeSetupWords(rawLocale).mapping;
  const metrics = textMetrics({ size: 14, family: 'mono' });
  return (
    <View
      style={{
        paddingHorizontal: 14,
        paddingVertical: 12,
        gap: 8,
        backgroundColor: theme.colors.sf,
        borderColor: theme.colors.line,
        borderLeftWidth: 1,
        borderRightWidth: 1,
        borderTopWidth: 1,
        borderBottomWidth: last ? 1 : 0,
        borderTopLeftRadius: first ? 16 : 0,
        borderTopRightRadius: first ? 16 : 0,
        borderBottomLeftRadius: last ? 16 : 0,
        borderBottomRightRadius: last ? 16 : 0,
      }}
    >
      <View
        accessible
        accessibilityLabel={[view.name, view.value, view.maker, view.fromBringIn].filter(Boolean).join(', ')}
        style={{ gap: 1 }}
      >
        <Text size={14.5} weight={600} lh={1.35}>
          {view.name}
        </Text>
        <Text size={12.5} color={theme.colors.mut}>
          <Text size={12} mono color={theme.colors.mut}>
            {view.value}
          </Text>
          {[view.maker, view.fromBringIn].filter(Boolean).map((x) => ` · ${x}`)}
        </Text>
      </View>
      <TextInput
        value={view.entity}
        onChangeText={(typed) => onType(view.value, typed)}
        onEndEditing={(e) => onType(view.value, homeEntityInput(e.nativeEvent.text))}
        accessibilityLabel={w.entityLabel.replace('{name}', view.name)}
        accessibilityHint={view.problem ?? undefined}
        placeholder={w.entityPlaceholder}
        placeholderTextColor={theme.colors.placeholder}
        selectionColor={theme.colors.brand}
        cursorColor={theme.colors.ink}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        style={{
          minHeight: 44,
          paddingVertical: 8,
          paddingHorizontal: 12,
          borderRadius: 12,
          borderWidth: view.changed ? 1.5 : 1,
          borderColor: view.problem ? theme.colors.bad : view.changed ? theme.colors.ink : theme.colors.line2,
          backgroundColor: theme.colors.bg,
          color: theme.colors.ink,
          fontFamily: metrics.fontFamily,
          fontSize: metrics.fontSize,
          includeFontPadding: false,
        }}
      />
      {view.problem ? (
        <Text size={12.5} lh={1.4} color={theme.colors.bad} accessibilityLiveRegion="polite">
          {view.problem}
        </Text>
      ) : null}
      {view.suggested && view.suggestedText ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Text size={12.5} mono color={theme.colors.mut} style={{ flex: 1 }}>
            {view.suggestedText}
          </Text>
          <HomeSmallButton
            ghost
            label={w.useIt}
            accessibilityLabel={w.useItLabel.replace('{entity}', view.suggested).replace('{name}', view.name)}
            onPress={() => onType(view.value, view.suggested ?? '')}
          />
        </View>
      ) : null}
    </View>
  );
});
