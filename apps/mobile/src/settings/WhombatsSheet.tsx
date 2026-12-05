/**
 * Switch Whombat's sheet (whombat-switcher.md AP-3084): the web's burrow-name menu on the phone, opened from the
 * Whombat button in a tab's top row and from Settings. YOUR WHOMBATS, each with its letter mark, the open one first and
 * checked, the others with the list's words or “Set up this device”, edge to edge between hairlines as a sheet's rows
 * are (44dp minimum); then All Whombats (the list) and Claim a Whombat. A Whombat whose notifications wait in the shade
 * says so instead, with their count (`push/elsewhere.ts`). A tap opens one as the list's Open does (AP-64). While the
 * directory loads or can't be read, the rows wait and All Whombats stays.
 */
import { type ManagedWhombats, type SwitcherRow, switcherCopy, switcherRows } from '@whombat/client/managed';
import { unifiedWords } from '@whombat/client/unified';
import { burrowAccentOf } from '@whombat/core';
import { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import type { Waiting } from '../push/elsewhere';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Check, LayoutGrid, Plus } from '../ui/icons';
import { Sheet } from '../ui/sheet';
import { Touchable } from '../ui/Touchable';
import { Mark } from '../ui/whombatButton';

export function WhombatsSheet({
  visible,
  current,
  whombats,
  waiting,
  onAll,
  onUnified,
  onClose,
}: {
  visible: boolean;
  /** The Whombat this phone has open. */
  current: string;
  whombats: ManagedWhombats;
  /** What waits on another Whombat (its notifications in the shade), by device id. */
  waiting?: (device: string) => Waiting | null;
  /** All Whombats: the list. */
  onAll: () => void;
  /** Optional Unified Inbox & Chat view across all Whombats on the phone. */
  onUnified?: () => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const copy = switcherCopy(rawLocale);
  const unifiedCopy = unifiedWords(rawLocale);
  const { t } = useMobileT();
  const [rows, setRows] = useState<SwitcherRow[] | null>(null);
  useEffect(() => {
    if (!visible) return;
    let live = true;
    whombats.list().then(
      (list) =>
        live &&
        setRows(
          switcherRows(list, {
            current,
            known: (d) => whombats.known(d),
            ...(whombats.local && { local: true }),
            locale: rawLocale,
          }),
        ),
      () => live && setRows((r) => r ?? []),
    );
    return () => {
      live = false;
    };
  }, [visible, current, whombats, rawLocale]);

  const go = (then: () => void) => {
    onClose();
    then();
  };
  const row = {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 22,
    borderTopWidth: 1,
    borderTopColor: theme.colors.line,
  } as const;
  return (
    <Sheet visible={visible} onClose={onClose} title={copy.kicker} label={copy.kicker} maxHeight="80%">
      <ScrollView>
        {rows === null ? (
          <View style={{ ...row, justifyContent: 'center' }}>
            <ActivityIndicator color={theme.colors.mut} />
          </View>
        ) : (
          rows.map((r) => {
            const known = whombats.known(r.device);
            const accent = known?.purpose || known?.accent ? burrowAccentOf(known) : null;
            const purposeLabel = known?.purpose ? unifiedCopy.purposes[known.purpose].label : null;
            const waits = r.here ? null : (waiting?.(r.device) ?? null);
            const baseMeta = waits
              ? waits.approval
                ? t('whombats.approval')
                : t('whombats.waiting', { count: waits.count })
              : r.meta;
            const meta = purposeLabel ? `${purposeLabel} · ${baseMeta}` : baseMeta;
            return (
              <Touchable
                key={r.device}
                onPress={() => go(() => !r.here && whombats.open(r.appliance))}
                feedback="wash"
                accessibilityRole="button"
                accessibilityState={{ selected: r.here }}
                accessibilityLabel={
                  waits?.approval
                    ? `${r.name}. ${meta}. ${t('whombats.waiting', { count: waits.count })}`
                    : `${r.name}. ${meta}`
                }
                testID={`whombat-${r.device}`}
                style={row}
              >
                <Mark name={r.name} accent={accent} size={34} />
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text size={15.5} weight={r.here ? 600 : 500} numberOfLines={1}>
                    {r.name}
                  </Text>
                  <Text
                    size={13}
                    lh={1.4}
                    weight={waits ? 600 : 400}
                    color={waits ? theme.colors.bad : theme.colors.mut}
                    numberOfLines={1}
                  >
                    {meta}
                  </Text>
                </View>
                {r.here ? <Check size={20} color={theme.colors.brand} strokeWidth={2.25} /> : null}
                {waits ? <WaitingPill count={waits.count} /> : null}
              </Touchable>
            );
          })
        )}
        {onUnified ? (
          <Touchable onPress={() => go(onUnified)} feedback="wash" accessibilityRole="button" style={row}>
            <LayoutGrid size={18} color={theme.colors.brand} />
            <Text size={15.5} weight={600} color={theme.colors.ink}>
              {unifiedCopy.inbox.title}
            </Text>
          </Touchable>
        ) : null}
        <Touchable onPress={() => go(onAll)} feedback="wash" accessibilityRole="button" style={row}>
          <LayoutGrid size={18} color={theme.colors.mut} />
          <Text size={15.5} color={theme.colors.ink2}>
            {copy.all}
          </Text>
        </Touchable>
        <Touchable onPress={() => go(whombats.claim)} feedback="wash" accessibilityRole="button" style={row}>
          <Plus size={18} color={theme.colors.mut} />
          <Text size={15.5} color={theme.colors.ink2}>
            {copy.claim}
          </Text>
        </Touchable>
        <View style={{ height: 1, backgroundColor: theme.colors.line }} />
      </ScrollView>
    </Sheet>
  );
}

/** How many notifications wait on that Whombat (`bad` with `btnfg`). Decorative: the row's name says it. */
function WaitingPill({ count }: { count: number }) {
  const theme = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        minWidth: 22,
        minHeight: 22,
        paddingHorizontal: 7,
        borderRadius: 999,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: theme.colors.bad,
      }}
    >
      <Text size={12} weight={700} mono color={theme.colors.btnfg} maxFontSizeMultiplier={1.3}>
        {count > 99 ? '99+' : String(count)}
      </Text>
    </View>
  );
}
