/**
 * House settings → the Home Assistant source on the phone: what still needs Home Assistant (counted per reading and
 * control, with what to do about each), pausing it, and removing it once nothing needs it, asked in place first; and
 * the row of devices kept from a Home Assistant that was removed.
 */
import { formatHouseError, formatHouseTime, houseRefusal } from '@whombat/client/house';
import { useDecideHouseInventory, useRefreshHouseInventory } from '@whombat/client/house-inventory/react';
import {
  formatHaBlockers,
  formatHaNeedLine,
  formatHaSwitchOffError,
  groupHaNeeds,
  haNeedsTotalsRows,
  haRemovalRefusal,
  houseSwitchOffWords,
} from '@whombat/client/house-switch-off';
import { useHouseHaNeeds, usePauseHouseHa, useRemoveHouseHa } from '@whombat/client/house-switch-off/react';
import type { HouseHaNeedItem, HouseSourceSummary } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { useState } from 'react';
import { Platform, Switch, View } from 'react-native';
import { useI18n } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';
import { switchColors } from '../../ui/switchColors';
import { HouseSectionLabel } from './HouseIcons';
import { HouseRow } from './HouseMembersScreens';

/** What can be left behind from the list itself (the rest is changed where it lives). */
const LEAVABLE = new Set(['drop', 'decide', 'move']);

function useLocale() {
  const { rawLocale } = useI18n();
  return rawLocale ?? 'en';
}

/** A refusal in words: the names a refused removal gives, the switch-off's own words, else House's. */
function refusalWords(err: unknown, locale: string): string {
  const named = haRemovalRefusal(err);
  if (named) return formatHaBlockers(named.blockers, named.count, locale);
  const code = houseRefusal(err)?.code;
  return formatHaSwitchOffError(code, locale) ?? formatHouseError(code, locale);
}

/** The Home Assistant source's row: how much still needs it, and the way in. */
export function HaNeedsSourceRow({
  burrow,
  sourceId,
  onOpen,
}: {
  burrow: string;
  sourceId: string;
  onOpen: () => void;
}) {
  const locale = useLocale();
  const w = houseSwitchOffWords(locale);
  const needs = useHouseHaNeeds(burrow, { sourceId });
  const first = needs.data?.pages[0];
  const line = !first
    ? null
    : first.ready
      ? w.ready
      : !first.readAt
        ? w.neverRead
        : w.still(first.totals.needed);
  return (
    <HouseRow title={w.title} sub={line}>
      <Button
        label={w.open}
        accessibilityLabel={`${w.open}: ${w.title}`}
        variant="secondary"
        onPress={onOpen}
      />
    </HouseRow>
  );
}

/** The question before removing, asked in place; nothing is sent until the owner says so. */
function ConfirmBox({
  title,
  body,
  busy,
  confirm,
  cancel,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: string;
  busy: boolean;
  confirm: string;
  cancel: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const theme = useTheme();
  return (
    <View
      accessibilityRole="alert"
      style={{
        padding: 14,
        gap: 10,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
      }}
    >
      <Text size={16} weight={700}>
        {title}
      </Text>
      <Text size={14} color={theme.colors.mut}>
        {body}
      </Text>
      <Button label={confirm} variant="danger" busy={busy} onPress={onConfirm} />
      <Button label={cancel} variant="secondary" disabled={busy} onPress={onCancel} />
    </View>
  );
}

/** The source keeping the devices of a removed Home Assistant: how many, and removing them on the owner's word. */
export function KeptHaSourceRow({
  burrow,
  source,
  onToast,
  onError,
}: {
  burrow: string;
  source: HouseSourceSummary;
  onToast: (message: string) => void;
  onError: (message: string) => void;
}) {
  const locale = useLocale();
  const w = houseSwitchOffWords(locale);
  const remove = useRemoveHouseHa(burrow);
  const [asking, setAsking] = useState(false);
  return (
    <View style={{ gap: 10 }}>
      <HouseRow title={w.kept} sub={w.keptSource.line(source.deviceCount)}>
        <Button
          label={w.keptSource.remove}
          accessibilityLabel={`${w.keptSource.remove}: ${w.kept}`}
          variant="danger"
          onPress={() => setAsking(true)}
        />
      </HouseRow>
      {asking ? (
        <ConfirmBox
          title={w.keptSource.confirmTitle}
          body={w.keptSource.confirmBody}
          busy={remove.isPending}
          confirm={w.remove.confirm}
          cancel={w.remove.cancel}
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            void remove.mutateAsync({ sourceId: source.id }).then(
              () => {
                setAsking(false);
                onToast(w.remove.done);
              },
              (err: unknown) => {
                setAsking(false);
                onError(refusalWords(err, locale));
              },
            );
          }}
        />
      ) : null}
    </View>
  );
}

/** The page: totals, every item with what to do, Pause, and Remove. */
export function HouseHaNeedsPage({
  burrow,
  sourceId,
  onToast,
  onRemoved,
}: {
  burrow: string;
  sourceId: string;
  onToast: (message: string) => void;
  onRemoved: () => void;
}) {
  const locale = useLocale();
  const theme = useTheme();
  const w = houseSwitchOffWords(locale);
  const needs = useHouseHaNeeds(burrow, { sourceId });
  const pause = usePauseHouseHa(burrow);
  const remove = useRemoveHouseHa(burrow);
  const decide = useDecideHouseInventory(burrow);
  const refresh = useRefreshHouseInventory(burrow);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  const pages = needs.data?.pages ?? [];
  const head = pages[0];
  const items = pages.flatMap((p) => p.items);

  if (needs.isLoading) return null;
  if (!head) {
    return (
      <View style={{ gap: 12 }}>
        <Text size={14} color={theme.colors.mut}>
          {w.failed}
        </Text>
        <Button label={w.tryAgain} variant="secondary" onPress={() => void needs.refetch()} />
      </View>
    );
  }

  const leaveBehind = async (item: HouseHaNeedItem) => {
    if (!item.decide) return;
    setError(null);
    try {
      await decide.mutateAsync({ sourceId, ...item.decide, decision: 'drop' });
      await needs.refetch();
    } catch (err) {
      setError(refusalWords(err, locale));
    }
  };

  const setPaused = async (paused: boolean) => {
    setError(null);
    try {
      await pause.mutateAsync({ sourceId, paused });
    } catch (err) {
      setError(refusalWords(err, locale));
    }
  };

  // Reads Home Assistant again first (a paused one isn't asked), then counts from that read.
  const checkAgain = async () => {
    setError(null);
    try {
      if (!head.paused) await refresh.mutateAsync({ sourceId });
    } catch (err) {
      setError(refusalWords(err, locale));
    }
    await needs.refetch();
  };
  const checking = refresh.isPending || needs.isFetching;

  const removeNow = async () => {
    setError(null);
    try {
      await remove.mutateAsync({ sourceId });
      setAsking(false);
      onToast(w.remove.done);
      onRemoved();
    } catch (err) {
      setAsking(false);
      setError(refusalWords(err, locale));
      void needs.refetch();
    }
  };

  return (
    <View style={{ gap: 16 }}>
      {error ? (
        <Text size={14} color={theme.colors.bad} accessibilityLiveRegion="polite">
          {error}
        </Text>
      ) : null}
      <Text size={14} color={theme.colors.mut}>
        {head.ready ? w.ready : w.intro}
      </Text>

      <View>
        <HouseRow
          title={head.name}
          sub={
            head.readAt
              ? interpolate(w.lastRead, { when: formatHouseTime(head.readAt, { locale }) })
              : w.neverRead
          }
          first
        >
          <Button
            label={checking ? w.checking : w.check}
            variant="secondary"
            disabled={checking}
            onPress={() => void checkAgain()}
          />
        </HouseRow>
        {haNeedsTotalsRows(head.totals, locale).map((row) => (
          <HouseRow key={row.key} title={row.label} sub={row.value} />
        ))}
      </View>

      {groupHaNeeds(items).map((group) => (
        <View key={group.kind} style={{ gap: 4 }}>
          <HouseSectionLabel>{w.kinds[group.kind]}</HouseSectionLabel>
          <View>
            {group.items.map((item, idx) => {
              const line = formatHaNeedLine(item, locale);
              return (
                <HouseRow
                  key={`${item.kind}:${item.key}`}
                  title={item.name}
                  sub={`${line.why} · ${line.todo}`}
                  first={idx === 0}
                >
                  {item.decide && LEAVABLE.has(item.todo) ? (
                    <Button
                      label={w.leaveBehind}
                      accessibilityLabel={`${w.leaveBehind}: ${item.name}`}
                      variant="secondary"
                      disabled={decide.isPending}
                      onPress={() => void leaveBehind(item)}
                    />
                  ) : null}
                </HouseRow>
              );
            })}
          </View>
        </View>
      ))}
      {needs.hasNextPage ? (
        <Button
          label={w.showMore}
          variant="secondary"
          busy={needs.isFetchingNextPage}
          onPress={() => void needs.fetchNextPage()}
        />
      ) : null}

      <View style={{ gap: 4 }}>
        <HouseSectionLabel>{w.pause.title}</HouseSectionLabel>
        <HouseRow
          title={head.paused ? w.paused : w.pause.title}
          sub={
            head.paused && head.pausedAt
              ? interpolate(w.pause.since, { when: formatHouseTime(head.pausedAt, { locale }) })
              : w.pause.hint
          }
          first
        >
          <View style={{ minHeight: 44, justifyContent: 'center' }}>
            <Switch
              value={head.paused}
              disabled={pause.isPending}
              accessibilityLabel={w.pause.title}
              accessibilityRole="switch"
              onValueChange={(on) => void setPaused(on)}
              {...switchColors(theme, head.paused)}
              // iOS draws its switch at the top of a taller frame: the 44dp box around it centres it there.
              style={Platform.OS === 'android' ? { minHeight: 44 } : undefined}
            />
          </View>
        </HouseRow>
      </View>

      <View style={{ gap: 4 }}>
        <HouseSectionLabel>{w.remove.title}</HouseSectionLabel>
        <HouseRow
          title={w.remove.title}
          sub={
            head.ready
              ? w.remove.hint
              : head.readAt
                ? `${w.still(head.totals.needed)}. ${w.remove.blocked}`
                : w.neverRead
          }
          first
        >
          <Button
            label={w.remove.confirm}
            accessibilityLabel={w.remove.button}
            variant="danger"
            disabled={!head.ready || remove.isPending}
            onPress={() => setAsking(true)}
          />
        </HouseRow>
        {asking ? (
          <ConfirmBox
            title={w.remove.confirmTitle}
            body={w.remove.confirmBody}
            busy={remove.isPending}
            confirm={w.remove.confirm}
            cancel={w.remove.cancel}
            onCancel={() => setAsking(false)}
            onConfirm={() => void removeNow()}
          />
        ) : null}
      </View>
    </View>
  );
}
