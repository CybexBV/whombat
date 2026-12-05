/**
 * Bringing Home Assistant's automations, scripts, scenes and helpers over on the phone, in House settings: the list in
 * three groups and one item's page, with the place or mark fix right where a reason shows. The same screens as the
 * web app's, built from the audited primitives.
 */
import { useQueryClient } from '@tanstack/react-query';
import { formatHouseError, formatHouseTime, houseRefusal } from '@whombat/client/house';
import { useHouseDevicesSet } from '@whombat/client/house/react';
import {
  HOUSE_HA_GROUP_ORDER,
  houseHaAutomationsText,
  houseHaFix,
  invalidateHouseHaAutomations,
} from '@whombat/client/house-ha-automations';
import {
  type HouseHaAutomationTarget,
  useHouseHaAlarmPanelSupported,
  useHouseHaAutomationDetail,
  useHouseHaAutomations,
  useHouseHaAutomationsInfinite,
  useImportHouseHaAutomations,
  useRefreshHouseHaAutomations,
  useRemoveHouseHaAutomation,
  useSetHouseHaAlarmPanel,
  useSetHouseHaAutomationEnabled,
  useSwitchOffHaAutomation,
} from '@whombat/client/house-ha-automations/react';
import { houseOutcomeUnknown } from '@whombat/client/house-inventory';
import { useSetHouseInventoryToken } from '@whombat/client/house-inventory/react';
import { houseMovingWords, invalidateHouseMoves } from '@whombat/client/house-moving';
import { houseNativeWords } from '@whombat/client/house-native';
import type {
  HouseHaAlarmPanel,
  HouseHaKindFilter,
  HouseHaProposalItemSummary,
  HouseHaProposalStatus,
  HouseHaReason,
  HouseSettingsResponse,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { type ReactNode, useRef, useState } from 'react';
import { Platform, Switch, TextInput, View } from 'react-native';
import { useI18n } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';
import { switchColors } from '../../ui/switchColors';
import { HouseSectionLabel } from './HouseIcons';
import { MovingHead, ProblemBox } from './HouseMovingScreens';
import { AskBox, Row } from './HouseNativeScreens';
import { HouseMarkButtons, HousePlaceButtons, type HousePlacement } from './HousePlaceMark';

type Words = ReturnType<typeof houseHaAutomationsText>;

function useLocale(): string {
  const { rawLocale } = useI18n();
  return rawLocale ?? 'en';
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={{ gap: 6 }}>
      <HouseSectionLabel>{label}</HouseSectionLabel>
      {children}
    </View>
  );
}

/** What went wrong; when the answer was lost it may have happened, so the owner looks again before trying again. */
function Failure({
  failure,
  lookAgain,
  onLookAgain,
}: {
  failure: { text: string; unsure: boolean };
  lookAgain: string;
  onLookAgain: () => void;
}) {
  return (
    <View style={{ gap: 8 }}>
      <Note tone="bad">{failure.text}</Note>
      {failure.unsure ? <Button label={lookAgain} variant="secondary" onPress={onLookAgain} /> : null}
    </View>
  );
}

function Note({ children, tone = 'mut' }: { children: ReactNode; tone?: 'mut' | 'bad' }) {
  const theme = useTheme();
  return (
    <Text
      size={13.5}
      color={tone === 'bad' ? theme.colors.bad : theme.colors.mut}
      accessibilityLiveRegion={tone === 'bad' ? 'polite' : undefined}
    >
      {children}
    </Text>
  );
}

function useInputStyle() {
  const theme = useTheme();
  return {
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.line2,
    backgroundColor: theme.colors.sf,
    color: theme.colors.ink,
    fontSize: 15,
  } as const;
}

/** The page's header line: once it is brought over, whether Whombat's copy is on or added, not whether it can move. */
function headLine(w: Words, item: HouseHaProposalItemSummary): string {
  const rec = item.imported;
  if (!rec) return `${w.kind[item.kind]} · ${w.status[item.status]}`;
  const state =
    item.kind === 'automation'
      ? rec.enabled
        ? w.broughtOverOn
        : w.broughtOverOff
      : rec.enabled
        ? w.inWhombat
        : w.broughtOverNotAdded;
  return `${w.kind[item.kind]} · ${state}`;
}

/** One row's second line: its kind, then what the owner most wants to know about it. */
function itemLine(w: Words, item: HouseHaProposalItemSummary): string {
  const parts: string[] = [w.kind[item.kind]];
  const rec = item.imported;
  // For one brought over, what runs it now comes from its record: Home Assistant's still on, nothing at all, or
  // whether a scene, script or helper has been added to Whombat.
  if (rec) {
    if (rec.itemKind === 'automation') {
      parts.push(rec.enabled ? w.broughtOverOn : w.broughtOverOff);
      if (rec.haStillEnabled) parts.push(w.haStillOn);
      else if (!rec.enabled) parts.push(w.nothingRunsItShort);
    } else {
      parts.push(rec.enabled ? w.inWhombat : w.broughtOverNotAdded);
    }
  } else if (item.status === 'stays_in_ha' && item.topReasonCode) {
    parts.push(w.reasonText({ code: item.topReasonCode, allowlistCode: item.topAllowlistCode ?? undefined }));
  } else if (item.status === 'can_move_with_changes') parts.push(w.changeCount(item.changeCount));
  if (item.haEnabled === false && !item.imported) parts.push(w.haOff);
  return parts.join(' · ');
}

function HaGroup({
  burrow,
  sourceId,
  status,
  kind,
  q,
  onOpen,
}: {
  burrow: string;
  sourceId: string | null;
  status: HouseHaProposalStatus;
  kind: HouseHaKindFilter;
  q: string;
  onOpen: (target: HouseHaAutomationTarget) => void;
}) {
  const locale = useLocale();
  const w = houseHaAutomationsText(locale);
  const qc = useQueryClient();
  const open = houseMovingWords(locale).section.open;
  const setEnabled = useSetHouseHaAutomationEnabled(burrow);
  const [adoptingId, setAdoptingId] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ text: string; unsure: boolean } | null>(null);
  const list = useHouseHaAutomationsInfinite(burrow, {
    ...(sourceId ? { sourceId } : {}),
    status,
    kind,
    ...(q.trim() ? { q: q.trim() } : {}),
    limit: 25,
  });
  const items = (list.data?.pages ?? []).flatMap((p) => p.items);
  const total = list.data?.pages[0]?.total ?? 0;
  if (!list.isSuccess || items.length === 0) return null;

  const adopt = async (whombatId: string) => {
    if (adoptingId !== null) return;
    setAdoptingId(whombatId);
    setFailure(null);
    try {
      await setEnabled.mutateAsync({ whombatId, enabled: true });
    } catch (err) {
      if (houseOutcomeUnknown(err)) {
        setFailure({ text: w.notSure, unsure: true });
        invalidateHouseHaAutomations(qc);
      } else setFailure({ text: w.refusalText(err), unsure: false });
    } finally {
      setAdoptingId(null);
    }
  };

  return (
    <Section label={`${w.groups[status]} · ${total}`}>
      {failure ? (
        <Failure failure={failure} lookAgain={w.lookAgain} onLookAgain={() => void list.refetch()} />
      ) : null}
      <View>
        {items.map((item, idx) => {
          const rec = item.imported;
          const canAdopt = Boolean(rec && item.kind !== 'automation' && !rec.enabled);
          return (
            <Row
              key={`${item.kind}:${item.haEntityId}`}
              first={idx === 0}
              title={item.name}
              line={itemLine(w, item)}
              end={
                canAdopt && rec ? (
                  <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                    <Button
                      label={adoptingId === rec.whombatId ? w.adopting : w.adopt}
                      busy={adoptingId === rec.whombatId}
                      disabled={adoptingId !== null}
                      accessibilityLabel={`${w.adopt}: ${item.name}`}
                      onPress={() => void adopt(rec.whombatId)}
                    />
                    <Button
                      label={open}
                      variant="secondary"
                      accessibilityLabel={`${open}: ${item.name}`}
                      onPress={() =>
                        onOpen({
                          kind: item.kind,
                          haEntityId: item.haEntityId,
                          ...(sourceId ? { sourceId } : {}),
                        })
                      }
                    />
                  </View>
                ) : (
                  <Button
                    label={open}
                    variant="secondary"
                    accessibilityLabel={`${open}: ${item.name}`}
                    onPress={() =>
                      onOpen({
                        kind: item.kind,
                        haEntityId: item.haEntityId,
                        ...(sourceId ? { sourceId } : {}),
                      })
                    }
                  />
                )
              }
            />
          );
        })}
      </View>
      {list.hasNextPage ? (
        <Button
          label={w.showMore}
          variant="secondary"
          busy={list.isFetchingNextPage}
          onPress={() => void list.fetchNextPage()}
        />
      ) : null}
    </Section>
  );
}

/** House settings → Moving from Home Assistant → Automations: what can come over, in three groups. */
/**
 * Home Assistant's alarm panels on this source, each with a switch that makes Whombat's alarm stand in for it in what
 * is brought over. Off while Whombat's alarm is off: there is nothing to stand in yet.
 */
function AlarmPanels({
  burrow,
  sourceId,
  panels,
  alarmOn,
  w,
  onFailure,
}: {
  burrow: string;
  sourceId: string | null;
  panels: readonly HouseHaAlarmPanel[];
  alarmOn: boolean;
  w: ReturnType<typeof houseHaAutomationsText>;
  onFailure: (err: unknown) => void;
}) {
  const theme = useTheme();
  const setPanel = useSetHouseHaAlarmPanel(burrow);
  if (panels.length === 0) return null;
  return (
    <View>
      {panels.map((panel) => {
        const blocked = !alarmOn && !panel.usesWhombatAlarm;
        return (
          <View
            key={panel.entityId}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44, paddingVertical: 6 }}
          >
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text size={15} weight={600}>
                {panel.name}
              </Text>
              <Text size={12.5} color={theme.colors.mut}>
                {blocked
                  ? w.alarmPanel.alarmOff
                  : panel.usesWhombatAlarm
                    ? w.alarmPanel.on
                    : w.alarmPanel.off}
              </Text>
            </View>
            <View style={{ minHeight: 44, justifyContent: 'center' }}>
              <Switch
                value={panel.usesWhombatAlarm}
                disabled={setPanel.isPending || blocked}
                accessibilityLabel={w.alarmPanelLabel(panel.name)}
                accessibilityRole="switch"
                onValueChange={(usesWhombatAlarm) =>
                  void setPanel
                    .mutateAsync({
                      ...(sourceId ? { sourceId } : {}),
                      entityId: panel.entityId,
                      usesWhombatAlarm,
                    })
                    .catch(onFailure)
                }
                {...switchColors(theme, panel.usesWhombatAlarm)}
                // iOS draws its switch at the top of a taller frame: the 44dp box around it centres it there.
                style={Platform.OS === 'android' ? { minHeight: 44 } : undefined}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}

export function HouseHaAutomationsPage({
  burrow,
  sourceId,
  onOpen,
}: {
  burrow: string;
  sourceId: string | null;
  onOpen: (target: HouseHaAutomationTarget) => void;
}) {
  const locale = useLocale();
  const theme = useTheme();
  const inputStyle = useInputStyle();
  const w = houseHaAutomationsText(locale);
  const head = useHouseHaAutomations(burrow, { ...(sourceId ? { sourceId } : {}), limit: 1 });
  const refresh = useRefreshHouseHaAutomations(burrow);
  const setToken = useSetHouseInventoryToken(burrow);
  const [kind, setKind] = useState<HouseHaKindFilter>('all');
  const [q, setQ] = useState('');
  const [token, setTokenText] = useState('');
  const [failure, setFailure] = useState<{ text: string; unsure: boolean } | null>(null);
  const info = head.data;
  const source = info?.sources.find((s) => s.sourceId === (sourceId ?? info.sourceId)) ?? null;
  const needsToken = Boolean(info && !info.readWithAdminToken && !info.hasAdminToken);
  const panelsSupported = useHouseHaAlarmPanelSupported();

  // A lost answer may have gone through: say so and read the list again, never claim it failed.
  const failed = (err: unknown) => {
    if (houseOutcomeUnknown(err)) {
      setFailure({ text: w.notSure, unsure: true });
      void head.refetch();
    } else setFailure({ text: w.refusalText(err), unsure: false });
  };

  const read = async () => {
    setFailure(null);
    try {
      await refresh.mutateAsync(sourceId ? { sourceId } : {});
    } catch (err) {
      failed(err);
    }
  };

  const sendToken = async () => {
    setFailure(null);
    try {
      await setToken.mutateAsync({ ...(sourceId ? { sourceId } : {}), token: token.trim() });
      setTokenText('');
      await read();
    } catch (err) {
      failed(err);
    }
  };

  const kinds: readonly HouseHaKindFilter[] = ['all', 'automation', 'script', 'scene', 'helper'];
  return (
    <View style={{ gap: 16 }}>
      <MovingHead integration="homeassistant" title={w.title} sub={source?.name ?? null} />
      <Text size={14.5}>{w.intro}</Text>

      {head.isPending ? (
        <Note>{w.reading}</Note>
      ) : head.isError ? (
        <Note tone="bad">{w.refusalText(head.error)}</Note>
      ) : (
        <Row
          first
          title={
            info?.hasRead && info.readAt ? w.readAt(formatHouseTime(info.readAt, { locale })) : w.neverRead
          }
          line={info && info.missingParts.length > 0 ? w.missingParts : null}
          end={
            <Button
              label={info?.hasRead ? w.readAgain : w.read}
              variant="secondary"
              busy={refresh.isPending}
              onPress={() => void read()}
            />
          }
        />
      )}

      {info?.alarmPanels && panelsSupported ? (
        <AlarmPanels
          burrow={burrow}
          sourceId={sourceId}
          panels={info.alarmPanels}
          alarmOn={info.whombatAlarmOn === true}
          w={w}
          onFailure={(err) => {
            setFailure(null);
            failed(err);
          }}
        />
      ) : null}

      {needsToken ? (
        <View style={{ gap: 8 }}>
          <Note>{w.needsToken}</Note>
          <TextInput
            value={token}
            onChangeText={setTokenText}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel={w.token.label}
            placeholder={w.token.label}
            placeholderTextColor={theme.colors.mut}
            style={inputStyle}
          />
          <Text size={12.5} color={theme.colors.mut}>
            {w.token.line}
          </Text>
          <Button
            label={w.token.use}
            disabled={!token.trim()}
            busy={setToken.isPending || refresh.isPending}
            onPress={() => void sendToken()}
          />
        </View>
      ) : null}

      {failure ? (
        <Failure failure={failure} lookAgain={w.lookAgain} onLookAgain={() => void head.refetch()} />
      ) : null}

      {info?.hasRead ? (
        <>
          <TextInput
            value={q}
            onChangeText={setQ}
            accessibilityLabel={w.search}
            placeholder={w.search}
            placeholderTextColor={theme.colors.mut}
            style={inputStyle}
          />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {kinds.map((k) => (
              <Button
                key={k}
                label={w.kinds[k]}
                variant={kind === k ? 'primary' : 'secondary'}
                accessibilityState={{ selected: kind === k }}
                onPress={() => setKind(k)}
              />
            ))}
          </View>
          {HOUSE_HA_GROUP_ORDER.map((status) => (
            <HaGroup
              key={status}
              burrow={burrow}
              sourceId={sourceId}
              status={status}
              kind={kind}
              q={q}
              onOpen={onOpen}
            />
          ))}
          {info.total === 0 ? <Note>{w.empty}</Note> : null}
        </>
      ) : null}
    </View>
  );
}

/** A reason that stays only because of how a device is set up: place or mark it right here, then look again. */
function ReasonFix({
  reason,
  rooms,
  busy,
  w,
  onFix,
}: {
  reason: HouseHaReason;
  rooms: HouseSettingsResponse['rooms'];
  busy: boolean;
  w: Words;
  onFix: (
    input: { deviceId: string } & (HousePlacement | { deviceClass: 'everyday' | 'door' | 'owner' }),
  ) => void;
}) {
  const theme = useTheme();
  const fix = houseHaFix(reason);
  if (!fix) return null;
  const name = fix.name || reason.entityId || '';
  return (
    <View style={{ gap: 8 }}>
      {fix.kind === 'place_or_mark' ? (
        <>
          <Text size={13} color={theme.colors.mut}>
            {interpolate(w.fix.place, { name })}
          </Text>
          <HousePlaceButtons
            rooms={rooms}
            roomId={null}
            busy={busy}
            technical={false}
            onPlace={(place) => onFix({ deviceId: fix.deviceId, ...place })}
          />
        </>
      ) : null}
      <Text size={13} color={theme.colors.mut}>
        {interpolate(w.fix.mark, { name })}
      </Text>
      <HouseMarkButtons
        current={null}
        busy={busy}
        onMark={(deviceClass) => onFix({ deviceId: fix.deviceId, deviceClass })}
      />
    </View>
  );
}

/** One Home Assistant automation, script, scene or helper: what it does, what changes, and Whombat's copy. */
export function HouseHaAutomationPage({
  burrow,
  target,
  rooms,
}: {
  burrow: string;
  target: HouseHaAutomationTarget;
  rooms: HouseSettingsResponse['rooms'];
}) {
  const locale = useLocale();
  const theme = useTheme();
  const w = houseHaAutomationsText(locale);
  const qc = useQueryClient();
  const detail = useHouseHaAutomationDetail(burrow, target);
  const bring = useImportHouseHaAutomations(burrow);
  const setEnabled = useSetHouseHaAutomationEnabled(burrow);
  const switchOff = useSwitchOffHaAutomation(burrow);
  const remove = useRemoveHouseHaAutomation(burrow);
  const devicesSet = useHouseDevicesSet(burrow);
  const [failure, setFailure] = useState<{ text: string; unsure: boolean } | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  // One change at a time: a second tap while one is on its way never sends it again.
  const inFlight = useRef(false);
  const [fixState, setFixState] = useState<'idle' | 'looking' | 'moves' | 'stays'>('idle');
  const [askRemove, setAskRemove] = useState(false);
  const busy =
    bring.isPending ||
    setEnabled.isPending ||
    switchOff.isPending ||
    remove.isPending ||
    devicesSet.isPending ||
    fixState === 'looking';

  const item = detail.data?.item;
  if (!item) {
    return detail.isError ? <Note tone="bad">{w.refusalText(detail.error)}</Note> : <Note>{w.reading}</Note>;
  }

  const rec = item.imported;
  const haWritable = detail.data?.haWritable ?? false;
  const summary = w.describeSummary(item.summary);
  // A branch's or loop's steps sit one step in under its “If:” or “Repeat”, so it shows which step is whose.
  const lines = [
    ...[...summary.triggers, ...summary.conditions].map((text) => ({ text, depth: 0 })),
    ...summary.stepLines,
    ...(summary.helperNow ? [{ text: summary.helperNow, depth: 0 }] : []),
  ];
  const neededNow = item.dependencies.filter((d) => !d.imported && d.status !== 'stays_in_ha');

  // Nothing runs it when Whombat's copy is off and Home Assistant's is off too.
  const nothingRunsIt = Boolean(rec && item.kind === 'automation' && !rec.enabled && !rec.haStillEnabled);

  const lookAgain = () => {
    invalidateHouseHaAutomations(qc);
    invalidateHouseMoves(qc);
    void detail.refetch();
  };

  // A lost answer may have gone through: say so and read it again, never claim it failed or send it again.
  const act = async (fn: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setFailure(null);
    setSaid(null);
    try {
      await fn();
    } catch (err) {
      if (houseOutcomeUnknown(err)) {
        setFailure({ text: w.notSure, unsure: true });
        lookAgain();
      } else setFailure({ text: w.refusalText(err), unsure: false });
    } finally {
      inFlight.current = false;
    }
  };

  const fixDevice = async (input: Parameters<typeof devicesSet.mutateAsync>[0]) => {
    setFailure(null);
    setFixState('looking');
    try {
      await devicesSet.mutateAsync(input);
      invalidateHouseHaAutomations(qc);
      const again = await detail.refetch();
      setFixState(again.data?.item.status === 'stays_in_ha' ? 'stays' : 'moves');
    } catch (err) {
      const ref = houseRefusal(err);
      setFailure(
        houseOutcomeUnknown(err)
          ? { text: w.notSure, unsure: true }
          : { text: formatHouseError(ref?.code, locale, { reason: ref?.reason }), unsure: false },
      );
      if (houseOutcomeUnknown(err)) lookAgain();
      setFixState('idle');
    }
  };

  const bullets = (list: readonly (string | { text: string; depth: number })[]) => (
    <View style={{ gap: 4 }}>
      {list.map((item, i) => {
        const line = typeof item === 'string' ? { text: item, depth: 0 } : item;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: two steps may read the same
          <Text key={`${line.text}-${i}`} size={14} style={{ marginLeft: Math.min(line.depth, 4) * 16 }}>
            {`${line.depth > 0 ? '◦' : '•'} ${line.text}`}
          </Text>
        );
      })}
    </View>
  );

  return (
    <View style={{ gap: 16 }}>
      <MovingHead integration="homeassistant" title={item.name} sub={headLine(w, item)} />
      {item.haEnabled === false && !rec ? <Note>{w.haOff}</Note> : null}

      {rec ? (
        <Section label={w.broughtOver}>
          {item.kind === 'automation' ? (
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                minHeight: 44,
              }}
            >
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text size={15} weight={600}>
                  {w.whombatCopy}
                </Text>
                <Text size={12.5} color={theme.colors.mut}>
                  {rec.enabled ? w.onInWhombat : w.startsOff}
                </Text>
              </View>
              <View style={{ minHeight: 44, justifyContent: 'center' }}>
                <Switch
                  value={rec.enabled}
                  disabled={busy}
                  accessibilityLabel={w.whombatCopy}
                  onValueChange={(enabled) =>
                    void act(async () => {
                      await setEnabled.mutateAsync({ whombatId: rec.whombatId, enabled });
                    })
                  }
                  accessibilityRole="switch"
                  {...switchColors(theme, rec.enabled)}
                  // iOS draws its switch at the top of a taller frame: the 44dp box around it centres it there.
                  style={Platform.OS === 'android' ? { minHeight: 44 } : undefined}
                />
              </View>
            </View>
          ) : (
            <Row
              first
              title={w.whombatCopy}
              line={rec.enabled ? w.adoptedLine[item.kind] : w.adoptLine[item.kind]}
              end={
                !rec.enabled ? (
                  <Button
                    label={setEnabled.isPending ? w.adopting : w.adopt}
                    busy={setEnabled.isPending}
                    disabled={busy}
                    onPress={() =>
                      void act(async () => {
                        await setEnabled.mutateAsync({ whombatId: rec.whombatId, enabled: true });
                        await detail.refetch();
                      })
                    }
                  />
                ) : undefined
              }
            />
          )}
          {item.kind === 'automation' ? (
            <Row
              title={w.haName(item.name)}
              line={
                rec.haStillEnabled
                  ? w.haStillOn
                  : rec.haSwitchedOffAt
                    ? interpolate(w.haOffSince, { time: formatHouseTime(rec.haSwitchedOffAt, { locale }) })
                    : w.haOff
              }
            />
          ) : null}
          {/* While Home Assistant's is still on next to Whombat's, the owner can always say it's off there. */}
          {item.kind === 'automation' && rec.haStillEnabled && rec.enabled ? (
            <>
              {haWritable ? (
                <Button
                  label={switchOff.isPending ? w.switching : w.switchOff}
                  busy={switchOff.isPending}
                  disabled={busy}
                  onPress={() =>
                    void act(async () => {
                      const res = await switchOff.mutateAsync({
                        whombatId: rec.whombatId,
                        confirmManual: false,
                      });
                      setSaid(w.switchOutcomeText(res.outcome));
                    })
                  }
                />
              ) : (
                <Note>{w.haLookOnly}</Note>
              )}
              <Button
                label={w.switchedByHand}
                variant="secondary"
                disabled={busy}
                onPress={() =>
                  void act(async () => {
                    const res = await switchOff.mutateAsync({
                      whombatId: rec.whombatId,
                      confirmManual: true,
                    });
                    setSaid(w.switchOutcomeText(res.outcome));
                  })
                }
              />
            </>
          ) : null}
          {rec.bothOn ? (
            <ProblemBox
              text={w.bothOn}
              lines={[rec.bothOnSince ? w.bothOnSince(formatHouseTime(rec.bothOnSince, { locale })) : null]}
            />
          ) : null}
          {nothingRunsIt ? <ProblemBox text={w.nothingRunsIt} /> : null}
          {item.scenePendingRuntimeWiring ? <Note>{w.scenePending}</Note> : null}
        </Section>
      ) : item.status !== 'stays_in_ha' ? (
        <View style={{ gap: 8 }}>
          <Text size={14.5}>{item.kind === 'automation' ? w.startsOff : w.bringOverNote}</Text>
          {neededNow.length > 0 ? <Note>{w.alsoNeeds(neededNow.map((d) => d.name))}</Note> : null}
          <Button
            label={bring.isPending ? w.bringingOver : w.bringOver}
            busy={bring.isPending}
            disabled={busy}
            onPress={() =>
              void act(async () => {
                await bring.mutateAsync({
                  ...(target.sourceId ? { sourceId: target.sourceId } : {}),
                  items: [{ kind: item.kind, haEntityId: item.haEntityId }],
                  includeDependencies: true,
                });
                await detail.refetch();
              })
            }
          />
        </View>
      ) : null}

      {failure ? <Failure failure={failure} lookAgain={w.lookAgain} onLookAgain={lookAgain} /> : null}
      {said ? <Note>{said}</Note> : null}

      {item.reasons.length > 0 ? (
        <Section label={w.whyItStays}>
          {item.reasons.map((r, i) => (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: a reason has no id of its own
              key={`${r.code}-${i}`}
              style={{
                padding: 12,
                gap: 8,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: theme.colors.line2,
                backgroundColor: theme.colors.sf,
              }}
            >
              <Text size={13.5} color={theme.colors.bad}>
                {w.reasonText(r)}
              </Text>
              {r.targetName ? (
                <Text size={13} color={theme.colors.mut}>
                  {r.targetName}
                </Text>
              ) : null}
              <ReasonFix
                reason={r}
                rooms={rooms}
                busy={busy}
                w={w}
                onFix={(input) => void fixDevice(input)}
              />
            </View>
          ))}
        </Section>
      ) : null}
      {fixState !== 'idle' ? (
        <Note>
          {fixState === 'looking' ? w.fix.looking : fixState === 'moves' ? w.fix.nowMoves : w.fix.stillStays}
        </Note>
      ) : null}

      {lines.length > 0 ? <Section label={w.whatItDoes}>{bullets(lines)}</Section> : null}
      {item.changes.length > 0 ? (
        <Section label={w.whatChanges}>{bullets(item.changes.map((c) => w.changeText(c)))}</Section>
      ) : null}

      {item.dependencies.length > 0 ? (
        <Section label={w.needs}>
          <View>
            {item.dependencies.map((d, idx) => (
              <Row
                key={`${d.kind}:${d.haEntityId}`}
                first={idx === 0}
                title={d.name}
                line={`${w.kind[d.kind]} · ${d.imported ? w.broughtOver : w.status[d.status]}`}
              />
            ))}
          </View>
        </Section>
      ) : null}

      {rec && (item.kind !== 'automation' || !rec.enabled) ? (
        askRemove ? (
          <AskBox
            title={w.remove}
            body={w.removeConfirm(item.name)}
            confirm={w.remove}
            cancel={houseNativeWords(locale).setup.cancel}
            busy={remove.isPending}
            onCancel={() => setAskRemove(false)}
            onConfirm={async () => {
              await act(async () => {
                await remove.mutateAsync({ whombatId: rec.whombatId });
                await detail.refetch();
              });
              setAskRemove(false);
            }}
          />
        ) : (
          <Button label={w.remove} variant="secondary" disabled={busy} onPress={() => setAskRemove(true)} />
        )
      ) : null}
    </View>
  );
}
