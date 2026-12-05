/**
 * House settings → Energy meters on the phone: lets the owner pick which kWh meters count for grid in/out, solar,
 * battery charged/used, and individual devices, or reset back to suggestions. Uses `@whombat/tokens` via `useTheme`
 * and 44 px touch targets.
 */
import { formatHouseError, houseRefusal } from '@whombat/client/house';
import {
  energyRolePickCount,
  formatEnergyCandidateSubtitle,
  formatEnergyCandidateTitle,
  formatEnergyPicksRow,
  HOUSE_ENERGY_CANDIDATE_FILTERS,
  HOUSE_ENERGY_ROLES,
  houseEnergyPicksWords,
  sameHouseEnergyPicks,
  toggleEnergyPickInRole,
} from '@whombat/client/house-history';
import {
  useHouseEnergyCandidates,
  useHouseEnergyPicks,
  useHouseEnergyPicksSet,
} from '@whombat/client/house-history/react';
import {
  energyPickRoleOf,
  type HouseEnergyCandidatesFilter,
  type HouseEnergyPicks,
  type HouseEnergyRole,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { useState } from 'react';
import { Platform, Switch, TextInput, View } from 'react-native';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';
import { switchColors } from '../../ui/switchColors';
import { HouseSectionLabel } from './HouseIcons';
import { HouseRow } from './HouseMembersScreens';
import { useHeaderSave, useUnsavedChanges } from './settingsGuard';

function useLocale() {
  const { rawLocale } = useI18n();
  return rawLocale ?? 'en';
}

function refusalWords(err: unknown, locale: string): string {
  const code = houseRefusal(err)?.code;
  if (code === 'invalid_target') return houseEnergyPicksWords(locale).invalidTarget;
  return formatHouseError(code, locale);
}

/** The Energy meters section of House settings on the phone. */
export function EnergyPicksSettingsRow({ burrow, onOpen }: { burrow: string; onOpen: () => void }) {
  const locale = useLocale();
  const w = houseEnergyPicksWords(locale);
  const page = useHouseEnergyPicks(burrow).data;
  return (
    <View style={{ gap: 6 }}>
      <HouseSectionLabel>{w.section}</HouseSectionLabel>
      <HouseRow
        title={w.title}
        sub={page ? formatEnergyPicksRow(page.picks, page.source, locale) : w.row.none}
        first
      >
        <Button
          label={w.row.change}
          accessibilityLabel={`${w.row.change}: ${w.title}`}
          variant="secondary"
          onPress={onOpen}
        />
      </HouseRow>
    </View>
  );
}

export function HouseEnergyPicksPage({
  burrow,
  onToast,
}: {
  burrow: string;
  onToast: (message: string) => void;
}) {
  const locale = useLocale();
  const { t } = useMobileT();
  const theme = useTheme();
  const w = houseEnergyPicksWords(locale);
  const pageQuery = useHouseEnergyPicks(burrow);
  const page = pageQuery.data;
  const set = useHouseEnergyPicksSet(burrow);

  const [draft, setDraft] = useState<HouseEnergyPicks | null>(null);
  const [role, setRole] = useState<HouseEnergyRole>('grid_in');
  const [filter, setFilter] = useState<HouseEnergyCandidatesFilter>('all');
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);

  const picks = draft ?? page?.picks ?? null;
  const changed = Boolean(page && draft !== null && !sameHouseEnergyPicks(draft, page.picks));

  const save = async () => {
    if (!page || !picks) return;
    setError(null);
    try {
      await set.mutateAsync({ picks });
      setDraft(null);
      onToast(w.saved);
    } catch (err) {
      setError(refusalWords(err, locale));
    }
  };

  useUnsavedChanges(changed);
  useHeaderSave(
    page
      ? {
          label: w.save,
          busy: set.isPending,
          disabled: !changed || set.isPending,
          onPress: () => void save(),
        }
      : null,
  );

  const candidates = useHouseEnergyCandidates(
    burrow,
    filter === 'picked' && !changed ? 'picked' : 'all',
    query,
    { enabled: Boolean(page) },
  );

  if (pageQuery.isLoading) {
    return (
      <Text size={13} color={theme.colors.mut}>
        {t('house.loading')}
      </Text>
    );
  }
  if (!page || !picks) {
    return (
      <Text size={14} color={theme.colors.bad} accessibilityLiveRegion="polite">
        {pageQuery.error ? refusalWords(pageQuery.error, locale) : formatHouseError(null, locale)}
      </Text>
    );
  }

  const canReset = changed || page.source === 'owner' || !sameHouseEnergyPicks(picks, page.suggested);

  const visibleCandidates =
    filter === 'picked'
      ? candidates.candidates.filter((c) => energyPickRoleOf(picks, c.capabilityId) === role)
      : candidates.candidates;

  const reset = async () => {
    setError(null);
    if (page.source !== 'owner' && sameHouseEnergyPicks(page.picks, page.suggested)) {
      setDraft(null);
      onToast(page.hasHaSuggestions ? w.resetDoneHa : w.resetDone);
      return;
    }
    try {
      const next = await set.mutateAsync({ reset: true });
      setDraft(null);
      onToast(next.hasHaSuggestions ? w.resetDoneHa : w.resetDone);
    } catch (err) {
      setError(refusalWords(err, locale));
    }
  };

  return (
    <View style={{ gap: 16 }}>
      {error ? (
        <Text size={14} color={theme.colors.bad} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}

      <View>
        <HouseRow title={w.source[page.source].title} sub={w.source[page.source].hint} first />
      </View>

      <View style={{ gap: 8 }}>
        <HouseSectionLabel>{w.rolesLabel}</HouseSectionLabel>
        <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {HOUSE_ENERGY_ROLES.map((r) => {
            const count = energyRolePickCount(picks, r);
            const label = count > 0 ? `${w.roles[r].label} (${count})` : w.roles[r].label;
            return (
              <Button
                key={r}
                label={label}
                variant={role === r ? 'primary' : 'secondary'}
                accessibilityState={{ selected: role === r }}
                onPress={() => setRole(r)}
              />
            );
          })}
        </View>
        <Text size={13} color={theme.colors.mut}>
          {w.roles[role].hint}
        </Text>
      </View>

      <View style={{ gap: 8 }}>
        <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {HOUSE_ENERGY_CANDIDATE_FILTERS.map((f) => (
            <Button
              key={f}
              label={w.filter[f]}
              variant={filter === f ? 'primary' : 'secondary'}
              accessibilityState={{ selected: filter === f }}
              onPress={() => setFilter(f)}
            />
          ))}
        </View>

        <TextInput
          style={{
            minHeight: 44,
            paddingHorizontal: 12,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.line2,
            backgroundColor: theme.colors.sf,
            color: theme.colors.ink,
            fontSize: 15,
          }}
          value={query}
          onChangeText={setQuery}
          placeholder={w.search}
          placeholderTextColor={theme.colors.mut}
          accessibilityLabel={w.search}
          autoCapitalize="none"
        />

        {visibleCandidates.length === 0 && !candidates.isFetching ? (
          <Text size={13} color={theme.colors.mut}>
            {query.trim()
              ? interpolate(w.noMatch, { query: query.trim() })
              : filter === 'picked'
                ? w.nonePicked
                : w.empty}
          </Text>
        ) : null}

        <View>
          {visibleCandidates.map((c, idx) => {
            const currentRole = energyPickRoleOf(picks, c.capabilityId);
            const on = currentRole === role;
            const title = formatEnergyCandidateTitle(c);
            const subtitle = formatEnergyCandidateSubtitle(c, currentRole, role, locale);
            return (
              <HouseRow key={c.capabilityId} title={title} sub={subtitle || null} first={idx === 0}>
                <View style={{ minHeight: 44, justifyContent: 'center' }}>
                  <Switch
                    value={on}
                    disabled={set.isPending}
                    accessibilityLabel={interpolate(w.toggleLabel, {
                      name: title,
                      role: w.roles[role].label,
                    })}
                    accessibilityRole="switch"
                    onValueChange={() => setDraft(toggleEnergyPickInRole(picks, c.capabilityId, role))}
                    {...switchColors(theme, on)}
                    style={Platform.OS === 'android' ? { minHeight: 44 } : undefined}
                  />
                </View>
              </HouseRow>
            );
          })}
        </View>

        {candidates.hasMore ? (
          <Button
            label={w.more}
            variant="secondary"
            disabled={candidates.isFetching}
            onPress={candidates.more}
          />
        ) : null}
      </View>

      <Button
        label={w.reset}
        variant="secondary"
        disabled={!canReset || set.isPending}
        onPress={() => void reset()}
      />
    </View>
  );
}
