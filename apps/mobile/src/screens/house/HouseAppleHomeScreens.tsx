/**
 * House settings → Apple Home on the phone (docs/decisions/house-homekit-bridge.md): on or off, the bridge's status,
 * the setup code shown only when asked, what Apple Home shows (everyday devices and doors, with a door's own “may also
 * open” and its plain warning), starting from what Home Assistant showed, the 149-device limit, and a reset asked in
 * place before it is sent.
 */
import {
  APPLE_HOME_FILTERS,
  appleHomeDoorAllowed,
  appleHomeDoorCanAct,
  appleHomeFromHaIds,
  appleHomeOverLimit,
  appleHomePickCount,
  appleHomeWithFromHa,
  formatAppleHomeDeviceKind,
  formatAppleHomeError,
  formatAppleHomeRow,
  formatAppleHomeStatus,
  formatHouseError,
  houseAppleHomeWords,
  houseRefusal,
  sameAppleHomePicks,
  setAppleHomeDoor,
  setAppleHomeDoorAllow,
  setAppleHomeDoorDefault,
  setAppleHomeEveryday,
} from '@whombat/client/house';
import {
  useHouseAppleHome,
  useHouseAppleHomeCode,
  useHouseAppleHomeDevices,
  useHouseAppleHomeFromHa,
  useHouseAppleHomeReset,
  useHouseAppleHomeSet,
} from '@whombat/client/house/react';
import type { HouseAppleHomePairing, HouseAppleHomePicks } from '@whombat/core';
import type { HouseAppleHomeDevicesFilter } from '@whombat/core/contracts';
import { interpolate } from '@whombat/core/i18n';
import { type MutableRefObject, useEffect, useState } from 'react';
import { Platform, Switch, TextInput, View } from 'react-native';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';
import { QrCode } from '../../ui/QrCode';
import { switchColors } from '../../ui/switchColors';
import { HouseSectionLabel } from './HouseIcons';
import { HouseRow } from './HouseMembersScreens';
import { useHeaderSave, useUnsavedChanges } from './settingsGuard';

/** What the settings sheet's Back asks Apple Home first: true when it closed its own question. */
export type AppleHomeBack = MutableRefObject<(() => boolean) | null>;

function useLocale() {
  const { rawLocale } = useI18n();
  return rawLocale ?? 'en';
}

function refusalWords(err: unknown, locale: string): string {
  const code = houseRefusal(err)?.code;
  return formatAppleHomeError(code, locale) ?? formatHouseError(code, locale);
}

/** The Apple Home section of House settings. */
export function AppleHomeSettingsRow({ burrow, onOpen }: { burrow: string; onOpen: () => void }) {
  const locale = useLocale();
  const w = houseAppleHomeWords(locale);
  const page = useHouseAppleHome(burrow).data;
  const action = page?.enabled ? w.row.change : w.row.set;
  return (
    <View style={{ gap: 6 }}>
      <HouseSectionLabel>{w.title}</HouseSectionLabel>
      <HouseRow
        title={w.switch.label}
        sub={page ? formatAppleHomeRow(page.enabled, page.picks, locale) : w.row.off}
        first
      >
        <Button
          label={action}
          accessibilityLabel={`${action}: ${w.title}`}
          variant="secondary"
          onPress={onOpen}
        />
      </HouseRow>
    </View>
  );
}

export function HouseAppleHomePage({
  burrow,
  rooms,
  backRef,
  onBackTo,
  onToast,
}: {
  burrow: string;
  rooms: readonly { id: string; name: string }[];
  backRef: AppleHomeBack;
  /** The page Back goes to while it stays here (its question open); null when Back leaves. */
  onBackTo?: (page: string | null) => void;
  onToast: (message: string) => void;
}) {
  const locale = useLocale();
  const { t } = useMobileT();
  const theme = useTheme();
  const w = houseAppleHomeWords(locale);
  const pageQuery = useHouseAppleHome(burrow, { poll: true });
  const page = pageQuery.data;
  const set = useHouseAppleHomeSet(burrow);
  const code = useHouseAppleHomeCode(burrow);
  const fromHa = useHouseAppleHomeFromHa(burrow, { enabled: Boolean(page?.available) }).data;
  const [draft, setDraft] = useState<HouseAppleHomePicks | null>(null);
  const [filter, setFilter] = useState<HouseAppleHomeDevicesFilter>('all');
  const [query, setQuery] = useState('');
  const devices = useHouseAppleHomeDevices(burrow, filter, query, { enabled: Boolean(page?.available) });
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);

  backRef.current = () => {
    if (asking) {
      setAsking(false);
      return true;
    }
    return false;
  };
  useEffect(
    () => () => {
      backRef.current = null;
    },
    [backRef],
  );
  // With the question open, Back closes it and stays on this page.
  const backTo = asking ? w.title : null;
  useEffect(() => onBackTo?.(backTo), [onBackTo, backTo]);
  useEffect(() => () => onBackTo?.(null), [onBackTo]);

  const hint = (text: string) => (
    <Text size={12.5} color={theme.colors.mut}>
      {text}
    </Text>
  );

  const changed = Boolean(page && draft !== null && !sameAppleHomePicks(draft, page.picks));
  const over = page ? appleHomeOverLimit(draft ?? page.picks, page.maxBridged) : 0;
  const save = async () => {
    if (!page) return;
    setError(null);
    try {
      await set.mutateAsync({ picks: draft ?? page.picks });
      setDraft(null);
      onToast(w.picks.saved);
    } catch (err) {
      setError(refusalWords(err, locale));
    }
  };
  useUnsavedChanges(changed);
  // A long page: Save sits in the header, in reach wherever the person is on it.
  useHeaderSave(
    page?.available
      ? {
          label: w.picks.save,
          busy: set.isPending,
          disabled: !changed || over > 0 || set.isPending,
          onPress: () => void save(),
        }
      : null,
  );

  if (pageQuery.isLoading) return hint(t('house.loading'));
  if (!page) {
    return (
      <Text size={14} color={theme.colors.bad} accessibilityLiveRegion="polite">
        {pageQuery.error ? refusalWords(pageQuery.error, locale) : formatHouseError(null, locale)}
      </Text>
    );
  }
  if (!page.available) return hint(w.unavailable);

  const picks = draft ?? page.picks;
  const count = appleHomePickCount(picks);
  const status = formatAppleHomeStatus(page.bridge, locale);
  const roomName = (id: string | null) => rooms.find((r) => r.id === id)?.name ?? null;
  const edit = (next: (p: HouseAppleHomePicks) => HouseAppleHomePicks) => setDraft(next(picks));
  const fromHaIds = fromHa?.available ? appleHomeFromHaIds(fromHa) : [];
  const fromHaNew = fromHaIds.filter(
    (id) => !picks.exposedDeviceIds.includes(id) && !picks.doors.exposedDeviceIds.includes(id),
  ).length;

  const turn = async (enabled: boolean) => {
    setError(null);
    try {
      await set.mutateAsync({ enabled });
      if (!enabled) code.hide();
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
        <HouseRow title={w.switch.label} sub={w.switch.hint} first>
          <View style={{ minHeight: 44, justifyContent: 'center' }}>
            <Switch
              value={page.enabled}
              disabled={set.isPending}
              accessibilityLabel={w.switch.label}
              onValueChange={(on) => void turn(on)}
              accessibilityRole="switch"
              {...switchColors(theme, page.enabled)}
              // iOS draws its switch at the top of a taller frame: the 44dp box around it centres it there.
              style={Platform.OS === 'android' ? { minHeight: 44 } : undefined}
            />
          </View>
        </HouseRow>
        {page.enabled ? (
          <>
            <HouseRow title={status.title} sub={status.line || null} />
            <HouseRow title={w.code.title} sub={page.bridge.state === 'running' ? w.code.hint : w.code.none}>
              {code.pairing ? (
                <Button label={w.code.hide} variant="secondary" onPress={code.hide} />
              ) : (
                <Button
                  label={w.code.show}
                  variant="secondary"
                  busy={code.isPending}
                  disabled={page.bridge.state !== 'running'}
                  onPress={() => void code.show()}
                />
              )}
            </HouseRow>
            {code.pairing ? (
              <View style={{ alignItems: 'center', gap: 10, paddingVertical: 12 }}>
                <QrCode value={code.pairing.setupUri} size={176} label={w.code.qr} />
                <Text size={20} weight={600} mono selectable>
                  {code.pairing.setupCode}
                </Text>
              </View>
            ) : null}
          </>
        ) : null}
      </View>

      <View style={{ gap: 6 }}>
        <HouseSectionLabel>
          {`${w.picks.title} · ${interpolate(w.picks.count, { count, max: page.maxBridged })}`}
        </HouseSectionLabel>
        {over > 0 ? (
          <Text size={14} color={theme.colors.bad} accessibilityLiveRegion="polite">
            {interpolate(w.picks.tooMany, { max: page.maxBridged, count })}
          </Text>
        ) : null}
        {fromHa?.available && fromHaNew > 0 ? (
          <HouseRow
            title={w.fromHa.title}
            sub={`${w.fromHa.line(fromHaIds.length)}${
              fromHa.skippedCount > 0 ? ` ${w.fromHa.skipped(fromHa.skippedCount)}` : ''
            }`}
            first
          >
            <Button
              label={w.fromHa.use}
              variant="secondary"
              onPress={() => {
                edit((p) => appleHomeWithFromHa(p, fromHa));
                onToast(w.fromHa.used);
              }}
            />
          </HouseRow>
        ) : null}
        <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {APPLE_HOME_FILTERS.map((f) => (
            <Button
              key={f}
              label={w.picks.filter[f]}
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
          placeholder={w.picks.search}
          placeholderTextColor={theme.colors.mut}
          accessibilityLabel={w.picks.search}
          autoCapitalize="none"
        />
        {devices.devices.length === 0 && !devices.isFetching
          ? hint(
              query.trim()
                ? interpolate(w.picks.noMatch, { query: query.trim() })
                : filter === 'picked'
                  ? w.picks.none
                  : w.picks.empty,
            )
          : null}
        <View>
          {devices.devices.map((d, idx) => {
            const everyday = picks.exposedDeviceIds.includes(d.id);
            const door = picks.doors.exposedDeviceIds.includes(d.id);
            const allowed = appleHomeDoorAllowed(picks, d.id);
            // A device that is both everyday and a door has two switches, each with its own word beside it.
            const both = d.everyday && d.door !== null;
            const line = [roomName(d.roomId), formatAppleHomeDeviceKind(d, locale)]
              .filter(Boolean)
              .join(' · ');
            const everydaySwitch = d.everyday ? (
              <View style={{ minHeight: 44, justifyContent: 'center' }}>
                <Switch
                  value={everyday}
                  accessibilityLabel={interpolate(w.picks.everydayLabel, { name: d.name })}
                  onValueChange={(on) => edit((p) => setAppleHomeEveryday(p, d.id, on))}
                  accessibilityRole="switch"
                  {...switchColors(theme, everyday)}
                  // iOS draws its switch at the top of a taller frame: the 44dp box around it centres it there.
                  style={Platform.OS === 'android' ? { minHeight: 44 } : undefined}
                />
              </View>
            ) : null;
            const doorSwitch = d.door ? (
              <View style={{ minHeight: 44, justifyContent: 'center' }}>
                <Switch
                  value={door}
                  accessibilityLabel={interpolate(w.picks.doorLabel, { name: d.name })}
                  onValueChange={(on) => edit((p) => setAppleHomeDoor(p, d.id, on))}
                  accessibilityRole="switch"
                  {...switchColors(theme, door)}
                  // iOS draws its switch at the top of a taller frame: the 44dp box around it centres it there.
                  style={Platform.OS === 'android' ? { minHeight: 44 } : undefined}
                />
              </View>
            ) : null;
            return (
              <View key={d.id}>
                <HouseRow
                  title={d.name}
                  sub={door && !appleHomeDoorCanAct(d) ? `${line} · ${w.doors.onlyShown}` : line}
                  first={idx === 0}
                >
                  {both ? null : (everydaySwitch ?? doorSwitch)}
                </HouseRow>
                {both ? (
                  // Two switches with their words take a line of their own under the name, so the name keeps the
                  // row's width at any text size.
                  <View
                    style={{
                      flexDirection: 'row',
                      flexWrap: 'wrap',
                      justifyContent: 'flex-end',
                      alignItems: 'center',
                      columnGap: 18,
                      marginTop: -6,
                      paddingBottom: 4,
                    }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <SwitchWord>{w.picks.everyday}</SwitchWord>
                      {everydaySwitch}
                    </View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <SwitchWord>{w.picks.door}</SwitchWord>
                      {doorSwitch}
                    </View>
                  </View>
                ) : null}
                {door && appleHomeDoorCanAct(d) ? (
                  <View style={{ paddingLeft: 16 }}>
                    <HouseRow title={w.doors.allow} sub={w.doors.allowWarn} first>
                      <View style={{ minHeight: 44, justifyContent: 'center' }}>
                        <Switch
                          value={allowed}
                          accessibilityLabel={interpolate(w.doors.allowLabel, { name: d.name })}
                          onValueChange={(on) => edit((p) => setAppleHomeDoorAllow(p, d.id, on))}
                          accessibilityRole="switch"
                          {...switchColors(theme, allowed)}
                          // iOS draws its switch at the top of a taller frame: the 44dp box around it centres it there.
                          style={Platform.OS === 'android' ? { minHeight: 44 } : undefined}
                        />
                      </View>
                    </HouseRow>
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>
        {devices.hasMore ? (
          <Button
            label={w.picks.more}
            variant="secondary"
            disabled={devices.isFetching}
            onPress={devices.more}
          />
        ) : null}
      </View>

      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{w.doors.title}</HouseSectionLabel>
        <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {(['read_only', 'safe_only'] as const).map((p) => (
            <Button
              key={p}
              label={w.doors[p].label}
              variant={picks.doors.actionPolicy === p ? 'primary' : 'secondary'}
              accessibilityState={{ selected: picks.doors.actionPolicy === p }}
              onPress={() => edit((cur) => setAppleHomeDoorDefault(cur, p))}
            />
          ))}
        </View>
        {hint(w.doors[picks.doors.actionPolicy].hint)}
      </View>

      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{w.reset.title}</HouseSectionLabel>
        {asking ? (
          <ResetBox
            burrow={burrow}
            onClose={() => setAsking(false)}
            onDone={(pairing) => {
              setAsking(false);
              code.set(pairing);
              // While Apple Home is off there is no code yet: it shows once Apple Home is on.
              onToast(page.enabled ? w.reset.done : w.reset.doneOff);
            }}
            onRefused={(err) => {
              setAsking(false);
              setError(refusalWords(err, locale));
            }}
          />
        ) : (
          <HouseRow title={w.reset.title} sub={w.reset.hint} first>
            <Button label={w.reset.button} variant="secondary" onPress={() => setAsking(true)} />
          </HouseRow>
        )}
      </View>
    </View>
  );
}

/** The question before a reset, asked in place; a reset is never sent again by itself. */
function ResetBox({
  burrow,
  onClose,
  onDone,
  onRefused,
}: {
  burrow: string;
  onClose: () => void;
  onDone: (pairing: HouseAppleHomePairing | null) => void;
  onRefused: (err: unknown) => void;
}) {
  const locale = useLocale();
  const theme = useTheme();
  const w = houseAppleHomeWords(locale).reset;
  const reset = useHouseAppleHomeReset(burrow);
  const [lost, setLost] = useState(false);
  const confirm = async () => {
    setLost(false);
    let pairing: HouseAppleHomePairing | null = null;
    try {
      await reset.mutateAsync({
        onPairing: (p) => {
          pairing = p;
        },
      });
      onDone(pairing);
    } catch (err) {
      if (houseRefusal(err)) onRefused(err);
      else setLost(true);
    }
  };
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
        {w.ask}
      </Text>
      <Text size={14} color={theme.colors.mut}>
        {w.body}
      </Text>
      {lost ? (
        <Text size={14} color={theme.colors.bad} accessibilityLiveRegion="polite">
          {w.lost}
        </Text>
      ) : null}
      <Button label={w.confirm} busy={reset.isPending} disabled={lost} onPress={() => void confirm()} />
      <Button label={w.cancel} variant="secondary" disabled={reset.isPending} onPress={onClose} />
    </View>
  );
}

/** The word beside one of two switches on one row; the switch itself carries the full label for screen readers. */
function SwitchWord({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text size={12.5} color={theme.colors.mut} accessible={false} importantForAccessibility="no">
      {children}
    </Text>
  );
}
