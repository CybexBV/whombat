/**
 * House settings on the phone for scenes, the alarm, where the house is, and alerts (What Whombat watches, freezer and
 * fridge). Owner only, like the rest of House settings: the sheet places the rows and hands over its pages. The rules
 * and words are the client's, shared with the web.
 */
import {
  alarmErrorKey,
  alarmSafetySensorRows,
  emptyHouseSceneDraft,
  formatHouseTemp,
  HOUSE_ALARM_DELAY_STEPS,
  HOUSE_ALARM_MODES,
  HOUSE_ALARM_TRIGGER_STEPS,
  type HouseSceneDraft,
  houseAlarmConfigForOptions,
  houseAlarmDuration,
  houseAlarmErrorWord,
  houseAlarmSensorLine,
  houseAlarmStep,
  houseAlarmWords,
  houseColdWatchDefault,
  houseColdWatchRows,
  houseColdWatchStep,
  housePeopleWords,
  houseSceneActionForChoice,
  houseSceneActionLabel,
  houseSceneCandidates,
  houseSceneChoiceOf,
  houseSceneChoices,
  houseSceneDraftActionName,
  houseSceneDraftFromScene,
  houseSceneDraftReady,
  houseSceneErrorMessage,
  houseSceneLine,
  houseSceneLineWithBounds,
  houseSceneSetBody,
  houseSceneStepTemperature,
  houseScenesAvailable,
  houseScenesWords,
  houseSpotFromInput,
  houseSpotLine,
  houseSpotRadiusStep,
  withAlarmAllRecipients,
  withAlarmExtraSafetySensor,
  withAlarmRecipient,
  withAlarmSensorInstant,
  withAlarmSensorMode,
  withAlarmSiren,
  withSafetySensorCounted,
} from '@whombat/client/house';
import {
  useHouseAlarmSave,
  useHouseAlarmSettings,
  useHouseColdWatchWriter,
  useHouseDevicesPages,
  useHouseRoomPages,
  useHouseRoomsSet,
  useHouseSceneRemove,
  useHouseSceneSave,
  useHouseScenesList,
} from '@whombat/client/house/react';
import { useQuietActions, useSessionProtocol, useThingWatch } from '@whombat/client/react';
import type {
  HouseAlarmConfig,
  HouseAlarmSettingsResponse,
  HouseColdWatch,
  HouseColdWatchKind,
  HouseRoomsSetBody,
  HouseSettingsResponse,
  HouseSpot,
} from '@whombat/core';
import { type ReactNode, useState } from 'react';
import { Platform, ScrollView, Switch, TextInput, View } from 'react-native';
import { useViewContext } from '../../data/BurrowProvider';
import { quietNote } from '../../data/quiet';
import { showToast } from '../../data/toast';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Minus, Plus, X } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { Segmented } from '../../ui/Segmented';
import { Sheet } from '../../ui/sheet';
import { switchColors } from '../../ui/switchColors';
import { Touchable } from '../../ui/Touchable';
import { WhatWhombatWatches } from '../thing/WhatWhombatWatches';
import { HouseSectionLabel } from './HouseIcons';
import { sameDraft, useHeaderSave, useUnsavedChanges } from './settingsGuard';

/** The House settings pages this file draws. */
export type HouseLaterSub = 'alarm' | 'scenes' | 'sceneEdit' | 'spot' | 'alerts' | 'cold';

const LATER_SUBS: ReadonlySet<string> = new Set<HouseLaterSub>([
  'alarm',
  'scenes',
  'sceneEdit',
  'spot',
  'alerts',
  'cold',
]);

export function isHouseLaterSub(sub: string): sub is HouseLaterSub {
  return LATER_SUBS.has(sub);
}

/** Where Back goes from a page: the scene editor to the scene list, freezer and fridge to Alerts, the rest to the start. */
export function houseLaterParent(sub: string): 'main' | HouseLaterSub {
  if (sub === 'sceneEdit') return 'scenes';
  if (sub === 'cold') return 'alerts';
  return 'main';
}

/** A page's title in the sheet's back header. */
export function houseLaterTitle(sub: HouseLaterSub, locale: string): string {
  switch (sub) {
    case 'scenes':
    case 'sceneEdit':
      return houseScenesWords(locale).title;
    case 'alarm':
      return houseAlarmWords(locale).title;
    case 'spot':
      return housePeopleWords(locale).spot.title;
    case 'alerts':
      return housePeopleWords(locale).alerts.title;
    case 'cold':
      return housePeopleWords(locale).alerts.cold.title;
  }
}

type RoomsDraftBase = (s: HouseSettingsResponse) => Omit<HouseRoomsSetBody, 'spot'>;

function Row({
  title,
  line,
  lineWarn = false,
  first = false,
  action,
  below,
}: {
  title: string;
  line?: string | null;
  lineWarn?: boolean;
  first?: boolean;
  action?: ReactNode;
  /** Controls too wide to sit beside the words go under them. */
  below?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        gap: 8,
        paddingVertical: 10,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text size={15} weight={600}>
            {title}
          </Text>
          {line ? (
            <Text size={12.5} color={lineWarn ? theme.colors.warnText : theme.colors.mut}>
              {line}
            </Text>
          ) : null}
        </View>
        {action}
      </View>
      {below}
    </View>
  );
}

function OnOff({ on, label, onChange }: { on: boolean; label: string; onChange: () => void }) {
  const theme = useTheme();
  return (
    <View style={{ minHeight: 44, justifyContent: 'center' }}>
      <Switch
        // iOS draws its switch at the top of a taller frame: the 44dp box around it centres it there.
        style={Platform.OS === 'android' ? { minHeight: 44 } : undefined}
        value={on}
        accessibilityLabel={label}
        onValueChange={onChange}
        {...switchColors(theme, on)}
      />
    </View>
  );
}

/** A small button that stays pressed, for choices where more than one can be on (an alarm's modes). */
function Toggle({
  label,
  on,
  onPress,
  accessibilityLabel,
}: {
  label: string;
  on: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
}) {
  const theme = useTheme();
  return (
    <Touchable
      onPress={onPress}
      feedback={on ? 'fade' : 'wash'}
      ringRadius={10}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: on }}
      accessibilityLabel={accessibilityLabel ?? label}
      style={{
        minHeight: 44,
        minWidth: 44,
        paddingHorizontal: 12,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: on ? theme.colors.btn : theme.colors.line2,
        backgroundColor: on ? theme.colors.btn : theme.colors.sf,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text size={13.5} weight={on ? 600 : 500} color={on ? theme.colors.btnfg : theme.colors.ink2}>
        {label}
      </Text>
    </Touchable>
  );
}

/** One choice out of many that may not fit a segmented control (the house's rooms), scrolled sideways. */
function ChoiceRow<T extends string>({
  options,
  value,
  label,
  onChange,
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  label: string;
  onChange: (value: T) => void;
}) {
  const theme = useTheme();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      contentContainerStyle={{ gap: 6 }}
    >
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Touchable
            key={o.value}
            onPress={() => onChange(o.value)}
            feedback={on ? 'fade' : 'wash'}
            ringRadius={999}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            accessibilityLabel={o.label}
            style={{
              minHeight: 44,
              paddingHorizontal: 14,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: on ? theme.colors.btn : theme.colors.line2,
              backgroundColor: on ? theme.colors.btn : 'transparent',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text size={14} weight={500} color={on ? theme.colors.btnfg : theme.colors.ink}>
              {o.label}
            </Text>
          </Touchable>
        );
      })}
    </ScrollView>
  );
}

/** − value + with 44pt buttons, as the room sheet's thermostat. */
function Stepper({
  value,
  lowerLabel,
  higherLabel,
  canLower = true,
  canRaise = true,
  onLower,
  onRaise,
}: {
  value: string;
  lowerLabel: string;
  higherLabel: string;
  canLower?: boolean;
  canRaise?: boolean;
  onLower: () => void;
  onRaise: () => void;
}) {
  const theme = useTheme();
  const look = (enabled: boolean) => ({
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.line2,
    backgroundColor: theme.colors.sf,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
    opacity: enabled ? 1 : 0.4,
  });
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Touchable
        disabled={!canLower}
        onPress={onLower}
        feedback="wash"
        ringRadius={10}
        accessibilityRole="button"
        accessibilityLabel={lowerLabel}
        style={[{ minWidth: 44, minHeight: 44 }, look(canLower)]}
      >
        <Minus size={18} color={theme.colors.ink} strokeWidth={2} />
      </Touchable>
      <Text mono size={14} weight={500} style={{ minWidth: 52, textAlign: 'center' }}>
        {value}
      </Text>
      <Touchable
        disabled={!canRaise}
        onPress={onRaise}
        feedback="wash"
        ringRadius={10}
        accessibilityRole="button"
        accessibilityLabel={higherLabel}
        style={[{ minWidth: 44, minHeight: 44 }, look(canRaise)]}
      >
        <Plus size={18} color={theme.colors.ink} strokeWidth={2} />
      </Touchable>
    </View>
  );
}

function Hint({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text size={13} color={theme.colors.mut}>
      {children}
    </Text>
  );
}

/** The rows on House settings' first page: Scenes, Alarm and Alerts, each opening its own page. */
export function HouseLaterSettingsRows({
  burrow,
  settings,
  onOpen,
}: {
  burrow: string;
  settings: HouseSettingsResponse;
  onOpen: (sub: HouseLaterSub) => void;
}) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const protocol = useSessionProtocol();
  const scenesOn = houseScenesAvailable(protocol);
  const scenes = useHouseScenesList(burrow, { includeBuiltIn: false, enabled: scenesOn });
  const alarm = useHouseAlarmSettings(burrow);
  const sw = houseScenesWords(locale);
  const aw = houseAlarmWords(locale);
  const pw = housePeopleWords(locale);
  const config = alarm.data?.config;
  const change = (sub: HouseLaterSub, row: string) => (
    <ChangeButton word={sw.settings.change} row={row} onPress={() => onOpen(sub)} />
  );
  return (
    <>
      {scenesOn ? (
        <View style={{ gap: 6 }}>
          <HouseSectionLabel>{sw.settings.row}</HouseSectionLabel>
          <Row
            first
            title={scenes.total > 0 ? sw.settings.count(scenes.total) : sw.settings.none}
            line={sw.settings.line}
            action={change('scenes', sw.settings.row)}
          />
        </View>
      ) : null}
      {alarm.available ? (
        <View style={{ gap: 6 }}>
          <HouseSectionLabel>{aw.title}</HouseSectionLabel>
          <Row
            first
            title={aw.row.title}
            line={config?.enabled ? aw.row.on(config.sensors.length) : aw.row.off}
            action={<ChangeButton word={aw.row.change} row={aw.row.title} onPress={() => onOpen('alarm')} />}
          />
        </View>
      ) : null}
      {settings.houseThingId ? (
        <View style={{ gap: 6 }}>
          <HouseSectionLabel>{pw.alerts.section}</HouseSectionLabel>
          <Row
            first
            title={pw.alerts.row}
            line={pw.alerts.rowLine}
            action={change('alerts', pw.alerts.row)}
          />
        </View>
      ) : null}
    </>
  );
}

/** A row's Change, which tells a screen reader which row it changes. */
function ChangeButton({ word, row, onPress }: { word: string; row: string; onPress: () => void }) {
  return <Button label={word} accessibilityLabel={`${word}: ${row}`} variant="secondary" onPress={onPress} />;
}

/** “Where the house is” under People: the circle phones compare themselves with. */
export function HouseSpotRow({ settings, onOpen }: { settings: HouseSettingsResponse; onOpen: () => void }) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  if (settings.spot === undefined) return null;
  return (
    <Row
      title={housePeopleWords(locale).spot.row}
      line={houseSpotLine(settings.spot, locale)}
      action={
        <ChangeButton
          word={houseScenesWords(locale).settings.change}
          row={housePeopleWords(locale).spot.row}
          onPress={onOpen}
        />
      }
    />
  );
}

/** One of the pages behind those rows. Stays mounted while the person moves between them, so a draft survives. */
export function HouseLaterSettingsView({
  burrow,
  sub,
  settings,
  roomsDraftBase,
  inputStyle,
  setSub,
  onToast,
  onError,
}: {
  burrow: string;
  sub: HouseLaterSub;
  settings: HouseSettingsResponse;
  roomsDraftBase: RoomsDraftBase;
  inputStyle: object;
  setSub: (sub: 'main' | HouseLaterSub) => void;
  onToast: (message: string) => void;
  onError: (message: string | null) => void;
}) {
  const [draft, setDraft] = useState<HouseSceneDraft>(() => emptyHouseSceneDraft());
  switch (sub) {
    case 'scenes':
      return (
        <ScenesList
          burrow={burrow}
          onEdit={(next) => {
            onError(null);
            setDraft(next);
            setSub('sceneEdit');
          }}
        />
      );
    case 'sceneEdit':
      return (
        <SceneEditor
          burrow={burrow}
          settings={settings}
          draft={draft}
          inputStyle={inputStyle}
          setDraft={setDraft}
          onDone={(message) => {
            onToast(message);
            setSub('scenes');
          }}
          onError={onError}
        />
      );
    case 'alarm':
      return (
        <AlarmSettings burrow={burrow} onToast={onToast} onError={onError} onDone={() => setSub('main')} />
      );
    case 'spot':
      return (
        <SpotEditor
          burrow={burrow}
          settings={settings}
          roomsDraftBase={roomsDraftBase}
          inputStyle={inputStyle}
          onDone={(message) => {
            onToast(message);
            setSub('main');
          }}
          onError={onError}
        />
      );
    case 'alerts':
      return <AlertSettings burrow={burrow} settings={settings} onCold={() => setSub('cold')} />;
    case 'cold':
      return (
        <ColdWatchList
          burrow={burrow}
          settings={settings}
          inputStyle={inputStyle}
          onToast={onToast}
          onError={onError}
        />
      );
  }
}

function ScenesList({ burrow, onEdit }: { burrow: string; onEdit: (draft: HouseSceneDraft) => void }) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const { t } = useMobileT();
  const w = houseScenesWords(locale);
  const list = useHouseScenesList(burrow, { includeBuiltIn: false });
  const full = list.total >= 100;
  return (
    <View style={{ gap: 10 }}>
      <Hint>{w.list.hint}</Hint>
      {list.isLoading ? <Hint>{t('house.loading')}</Hint> : null}
      {!list.isLoading && list.scenes.length === 0 ? <Hint>{w.list.empty}</Hint> : null}
      <View>
        {list.scenes.map((scene, idx) => (
          <Row
            key={scene.id}
            first={idx === 0}
            title={scene.name}
            line={houseSceneLine(scene, locale)}
            action={
              <Button
                label={w.list.edit}
                accessibilityLabel={`${w.list.edit}: ${scene.name}`}
                variant="secondary"
                onPress={() => onEdit(houseSceneDraftFromScene(scene, locale))}
              />
            }
          />
        ))}
      </View>
      {full ? <Hint>{w.list.max}</Hint> : null}
      <Button
        label={w.list.add}
        variant="primary"
        disabled={full}
        onPress={() => onEdit(emptyHouseSceneDraft())}
      />
    </View>
  );
}

function SceneEditor({
  burrow,
  settings,
  draft,
  inputStyle,
  setDraft,
  onDone,
  onError,
}: {
  burrow: string;
  settings: HouseSettingsResponse;
  draft: HouseSceneDraft;
  inputStyle: object;
  setDraft: (next: HouseSceneDraft | ((prev: HouseSceneDraft) => HouseSceneDraft)) => void;
  onDone: (message: string) => void;
  onError: (message: string | null) => void;
}) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const { t } = useMobileT();
  const theme = useTheme();
  const w = houseScenesWords(locale);
  const unit = settings.temperatureUnit ?? 'C';
  const save = useHouseSceneSave(burrow);
  const remove = useHouseSceneRemove(burrow);
  const [pickRoomId, setPickRoomId] = useState<string>(draft.roomId ?? settings.rooms[0]?.id ?? '');
  const room = useHouseRoomPages(burrow, pickRoomId || null);
  const candidates = houseSceneCandidates(room.devices, draft, locale, unit);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // The scene as the editor opened it: Back asks before it drops changes to it.
  const [opened] = useState(draft);
  useUnsavedChanges(!sameDraft(draft, opened));
  const full = draft.actions.length >= 60;
  const roomOptions = settings.rooms.map((r) => ({ value: r.id as string, label: r.name }));

  const submit = async () => {
    onError(null);
    try {
      await save.mutateAsync(houseSceneSetBody(draft));
      onDone(w.edit.saved);
    } catch (err) {
      onError(houseSceneErrorMessage(err, locale));
    }
  };

  const doDelete = async () => {
    if (!draft.sceneId) return;
    setConfirmDelete(false);
    onError(null);
    try {
      await remove.mutateAsync({ sceneId: draft.sceneId });
      onDone(w.edit.deleted);
    } catch (err) {
      onError(houseSceneErrorMessage(err, locale));
    }
  };

  const setLine = (capabilityId: string, next: (typeof draft.actions)[number]['action']) =>
    setDraft((prev) => ({
      ...prev,
      actions: prev.actions.map((a) => (a.capabilityId === capabilityId ? { ...a, action: next } : a)),
    }));

  return (
    <View style={{ gap: 12 }}>
      <Text size={16} weight={700} accessibilityRole="header">
        {draft.sceneId ? w.edit.editTitle : w.edit.newTitle}
      </Text>
      <View style={{ gap: 6 }}>
        <Text size={13} weight={600} color={theme.colors.ink2}>
          {w.edit.name}
        </Text>
        <TextInput
          style={inputStyle}
          value={draft.name}
          maxLength={120}
          placeholder={w.edit.namePlaceholder}
          placeholderTextColor={theme.colors.mut}
          accessibilityLabel={w.edit.name}
          onChangeText={(name) => setDraft((prev) => ({ ...prev, name }))}
        />
      </View>
      <View style={{ gap: 6 }}>
        <Text size={13} weight={600} color={theme.colors.ink2}>
          {w.edit.room}
        </Text>
        <ChoiceRow
          label={w.edit.room}
          value={draft.roomId ?? ''}
          options={[{ value: '', label: w.edit.wholeHouse }, ...roomOptions]}
          onChange={(roomId) => setDraft((prev) => ({ ...prev, roomId: roomId || null }))}
        />
        <Hint>{w.edit.roomHint}</Hint>
      </View>

      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{w.edit.actions}</HouseSectionLabel>
        {draft.actions.length === 0 ? <Hint>{w.edit.actionsEmpty}</Hint> : null}
        <View>
          {draft.actions.map((line, idx) => {
            const name = houseSceneDraftActionName(line);
            const choices = houseSceneChoices(line.capabilityKind);
            const chosen = houseSceneChoiceOf(line.action) ?? choices[0];
            return (
              <Row
                key={line.capabilityId}
                first={idx === 0}
                title={name}
                line={houseSceneActionLabel(line.action, locale, unit)}
                action={
                  <Touchable
                    onPress={() =>
                      setDraft((prev) => ({
                        ...prev,
                        actions: prev.actions.filter((a) => a.capabilityId !== line.capabilityId),
                      }))
                    }
                    feedback="wash"
                    ringRadius={10}
                    accessibilityRole="button"
                    accessibilityLabel={w.edit.remove.replace('{name}', name)}
                    style={{
                      minWidth: 44,
                      minHeight: 44,
                      borderRadius: 10,
                      borderWidth: 1,
                      borderColor: theme.colors.line2,
                      backgroundColor: theme.colors.sf,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <X size={16} color={theme.colors.ink2} strokeWidth={2} />
                  </Touchable>
                }
                below={
                  choices.length > 0 && chosen ? (
                    <Segmented
                      label={name}
                      value={chosen}
                      options={choices.map((c) => ({ value: c, label: w.action[c] }))}
                      onChange={(choice) =>
                        setLine(line.capabilityId, houseSceneActionForChoice(line.action, choice))
                      }
                    />
                  ) : line.action.kind === 'set_temperature' ? (
                    <Stepper
                      value={formatHouseTemp(line.action.temperature, line.action.unit ?? unit, {
                        decimals: 1,
                        locale,
                      })}
                      lowerLabel={`${w.action.lower}: ${name}`}
                      higherLabel={`${w.action.higher}: ${name}`}
                      onLower={() =>
                        setLine(
                          line.capabilityId,
                          houseSceneStepTemperature(houseSceneLineWithBounds(line, room.devices, unit), -1),
                        )
                      }
                      onRaise={() =>
                        setLine(
                          line.capabilityId,
                          houseSceneStepTemperature(houseSceneLineWithBounds(line, room.devices, unit), 1),
                        )
                      }
                    />
                  ) : null
                }
              />
            );
          })}
        </View>
      </View>

      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{w.edit.addFrom}</HouseSectionLabel>
        <ChoiceRow
          label={w.edit.pickRoom}
          value={pickRoomId}
          options={roomOptions}
          onChange={setPickRoomId}
        />
        {full ? <Hint>{w.edit.max}</Hint> : null}
        {pickRoomId && !room.isLoading && candidates.length === 0 ? (
          <Hint>{w.edit.nothingInRoom}</Hint>
        ) : null}
        <View>
          {candidates.map((c, idx) => {
            const name = houseSceneDraftActionName(c);
            return (
              <Row
                key={c.capabilityId}
                first={idx === 0}
                title={name}
                line={houseSceneActionLabel(c.action, locale, unit)}
                action={
                  <Button
                    label={w.edit.add}
                    accessibilityLabel={`${w.edit.add}: ${name}`}
                    variant="secondary"
                    disabled={full}
                    onPress={() => setDraft((prev) => ({ ...prev, actions: [...prev.actions, c] }))}
                  />
                }
              />
            );
          })}
        </View>
        {room.hasMore ? (
          <Button
            label={t('house.pick.more')}
            variant="secondary"
            busy={room.isFetching}
            onPress={room.more}
          />
        ) : null}
      </View>

      <View style={{ flexDirection: 'row', gap: 10 }}>
        {draft.sceneId ? (
          <Button
            label={w.edit.delete}
            variant="secondary"
            disabled={remove.isPending}
            style={{ flex: 1 }}
            onPress={() => setConfirmDelete(true)}
          />
        ) : null}
        <Button
          label={save.isPending ? w.edit.saving : w.edit.save}
          variant="primary"
          disabled={!houseSceneDraftReady(draft) || save.isPending}
          style={{ flex: 1 }}
          onPress={() => void submit()}
        />
      </View>

      <Sheet
        visible={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        label={w.edit.deleteTitle.replace('{name}', draft.name)}
      >
        <View style={{ paddingHorizontal: 18, paddingBottom: 24, gap: 12 }}>
          <Text size={19} weight={700}>
            {w.edit.deleteTitle.replace('{name}', draft.name)}
          </Text>
          <Text size={14.5} color={theme.colors.mut}>
            {w.edit.deleteBody}
          </Text>
          <View style={{ flexDirection: 'row', gap: 10, marginTop: 6 }}>
            <Button
              label={w.edit.cancel}
              variant="secondary"
              style={{ flex: 1 }}
              onPress={() => setConfirmDelete(false)}
            />
            <Button
              label={w.edit.deleteConfirm}
              variant="primary"
              style={{ flex: 1 }}
              onPress={() => void doDelete()}
            />
          </View>
        </View>
      </Sheet>
    </View>
  );
}

function AlarmSettings({
  burrow,
  onToast,
  onError,
  onDone,
}: {
  burrow: string;
  onToast: (message: string) => void;
  onError: (message: string | null) => void;
  onDone: () => void;
}) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const { t } = useMobileT();
  const alarm = useHouseAlarmSettings(burrow);
  if (!alarm.data) {
    return <Hint>{alarm.error ? houseAlarmWords(locale).errors.failed : t('house.loading')}</Hint>;
  }
  return (
    <AlarmEditor
      key={alarm.data.revision}
      burrow={burrow}
      data={alarm.data}
      onToast={onToast}
      onError={onError}
      onDone={onDone}
      onStale={() => void alarm.refetch()}
    />
  );
}

function AlarmEditor({
  burrow,
  data,
  onToast,
  onError,
  onDone,
  onStale,
}: {
  burrow: string;
  data: HouseAlarmSettingsResponse;
  onToast: (message: string) => void;
  onError: (message: string | null) => void;
  onDone: () => void;
  onStale: () => void;
}) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const w = houseAlarmWords(locale);
  const save = useHouseAlarmSave(burrow);
  // Picks that left the lists (a person without Alerts, a siren that went read-only) would stop every Save.
  const [initial] = useState<HouseAlarmConfig>(() => houseAlarmConfigForOptions(data));
  const [config, setConfig] = useState<HouseAlarmConfig>(initial);
  useUnsavedChanges(!sameDraft(config, initial));
  const intruders = data.sensorOptions.filter((o) => o.safetyKind === null);
  const safetyRows = alarmSafetySensorRows(data.sensorOptions, config);
  const sensorModes = (capabilityId: string) => config.sensors.find((s) => s.capabilityId === capabilityId);
  const seconds = (value: number) => houseAlarmDuration(value, locale);
  const first = (steps: readonly number[]) => steps[0] ?? 0;
  const last = (steps: readonly number[]) => steps[steps.length - 1] ?? 0;

  const submit = async () => {
    onError(null);
    try {
      const res = await save.mutateAsync({ revision: data.revision, config });
      if (res.status === 'ok') {
        onToast(w.saved);
        onDone();
      } else {
        onError(res.status === 'blocked' ? res.message : w.errors.failed);
      }
    } catch (err) {
      if (alarmErrorKey(err).endsWith('.stale')) onStale();
      onError(houseAlarmErrorWord(err, locale));
    }
  };

  // A long page: Save sits in the header, in reach wherever the person is on it.
  useHeaderSave({
    label: save.isPending ? w.saving : w.save,
    busy: save.isPending,
    disabled: save.isPending,
    onPress: () => void submit(),
  });

  const delayRow = (
    kind: 'exitDelaySeconds' | 'entryDelaySeconds',
    mode: (typeof HOUSE_ALARM_MODES)[number],
  ) => {
    const label = kind === 'exitDelaySeconds' ? w.sections.exitDelay : w.sections.entryDelay;
    const value = config[kind][mode];
    const set = (v: number) => setConfig((p) => ({ ...p, [kind]: { ...p[kind], [mode]: v } }));
    return (
      <Row
        key={`${kind}-${mode}`}
        title={w.modes[mode]}
        line={label}
        action={
          <Stepper
            value={seconds(value)}
            lowerLabel={`${w.lower}: ${label} · ${w.modes[mode]}`}
            higherLabel={`${w.higher}: ${label} · ${w.modes[mode]}`}
            canLower={value > first(HOUSE_ALARM_DELAY_STEPS)}
            canRaise={value < last(HOUSE_ALARM_DELAY_STEPS)}
            onLower={() => set(houseAlarmStep(HOUSE_ALARM_DELAY_STEPS, value, -1))}
            onRaise={() => set(houseAlarmStep(HOUSE_ALARM_DELAY_STEPS, value, 1))}
          />
        }
      />
    );
  };

  return (
    <View style={{ gap: 16 }}>
      <Hint>{`${w.settingsNow.replace('{state}', w.states[data.runtime.state])} · ${w.settingsSubtitle}`}</Hint>
      <Row
        first
        title={w.enableLabel}
        line={w.enableHint}
        action={
          <OnOff
            on={config.enabled}
            label={w.enableLabel}
            onChange={() => setConfig((p) => ({ ...p, enabled: !p.enabled }))}
          />
        }
      />
      {/* A box from before the trial run sends none, and has nothing to switch. */}
      {data.config.trial !== undefined ? (
        <Row
          title={w.trialLabel}
          line={w.trialHint}
          action={
            <OnOff
              on={config.trial === true}
              label={w.trialLabel}
              onChange={() => setConfig((p) => ({ ...p, trial: !p.trial }))}
            />
          }
        />
      ) : null}

      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{w.sections.sensors}</HouseSectionLabel>
        <Hint>{w.sections.sensorsHint}</Hint>
        {intruders.length === 0 ? <Hint>{w.sections.sensorsEmpty}</Hint> : null}
        <View>
          {intruders.map((option, idx) => {
            const chosen = sensorModes(option.capabilityId);
            return (
              <Row
                key={option.capabilityId}
                first={idx === 0}
                title={option.name}
                line={houseAlarmSensorLine(option, locale)}
                lineWarn={!option.available}
                below={
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {HOUSE_ALARM_MODES.map((mode) => (
                      <Toggle
                        key={mode}
                        label={w.modes[mode]}
                        accessibilityLabel={`${option.name}: ${w.modes[mode]}`}
                        on={Boolean(chosen?.modes.includes(mode))}
                        onPress={() => setConfig((p) => withAlarmSensorMode(p, option, mode))}
                      />
                    ))}
                    {chosen ? (
                      <Toggle
                        label={w.sections.instant}
                        accessibilityLabel={`${option.name}: ${w.sections.instant}`}
                        on={chosen.instant}
                        onPress={() => setConfig((p) => withAlarmSensorInstant(p, option.capabilityId))}
                      />
                    ) : null}
                  </View>
                }
              />
            );
          })}
        </View>
      </View>

      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{w.sections.delays}</HouseSectionLabel>
        <View>
          {HOUSE_ALARM_MODES.map((mode) => delayRow('exitDelaySeconds', mode))}
          {HOUSE_ALARM_MODES.map((mode) => delayRow('entryDelaySeconds', mode))}
          <Row
            title={w.sections.triggerDuration}
            line={w.sections.triggerDurationHint}
            below={
              <Stepper
                value={seconds(config.triggerDurationSeconds)}
                lowerLabel={`${w.lower}: ${w.sections.triggerDuration}`}
                higherLabel={`${w.higher}: ${w.sections.triggerDuration}`}
                canLower={config.triggerDurationSeconds > first(HOUSE_ALARM_TRIGGER_STEPS)}
                canRaise={config.triggerDurationSeconds < last(HOUSE_ALARM_TRIGGER_STEPS)}
                onLower={() =>
                  setConfig((p) => ({
                    ...p,
                    triggerDurationSeconds: houseAlarmStep(
                      HOUSE_ALARM_TRIGGER_STEPS,
                      p.triggerDurationSeconds,
                      -1,
                    ),
                  }))
                }
                onRaise={() =>
                  setConfig((p) => ({
                    ...p,
                    triggerDurationSeconds: houseAlarmStep(
                      HOUSE_ALARM_TRIGGER_STEPS,
                      p.triggerDurationSeconds,
                      1,
                    ),
                  }))
                }
              />
            }
          />
          <Row
            title={w.disarmAfterTrigger}
            line={w.disarmAfterTriggerHint}
            action={
              <OnOff
                on={config.disarmAfterTrigger}
                label={w.disarmAfterTrigger}
                onChange={() => setConfig((p) => ({ ...p, disarmAfterTrigger: !p.disarmAfterTrigger }))}
              />
            }
          />
        </View>
      </View>

      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{w.sections.sirens}</HouseSectionLabel>
        <Hint>{w.sections.sirensHint}</Hint>
        {data.sirenOptions.length === 0 ? <Hint>{w.sections.sirensEmpty}</Hint> : null}
        <View>
          {data.sirenOptions.map((option, idx) => (
            <Row
              key={option.capabilityId}
              first={idx === 0}
              title={option.name}
              line={houseAlarmSensorLine(option, locale)}
              action={
                <OnOff
                  on={config.sirens.some((s) => s.capabilityId === option.capabilityId)}
                  label={option.name}
                  onChange={() => setConfig((p) => withAlarmSiren(p, option))}
                />
              }
            />
          ))}
        </View>
      </View>

      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{w.sections.recipients}</HouseSectionLabel>
        <Hint>{w.sections.recipientsHint}</Hint>
        <View>
          <Row
            first
            title={w.sections.recipientsAll}
            line={config.notifyPrincipalIds === null ? undefined : w.recipientsPick}
            action={
              <OnOff
                on={config.notifyPrincipalIds === null}
                label={w.sections.recipientsAll}
                onChange={() =>
                  setConfig((p) =>
                    withAlarmAllRecipients(p, data.recipientOptions, p.notifyPrincipalIds !== null),
                  )
                }
              />
            }
          />
          {config.notifyPrincipalIds !== null
            ? data.recipientOptions
                .filter((r) => r.hasAlerts)
                .map((r) => (
                  <Row
                    key={r.principalId}
                    title={r.name}
                    action={
                      <OnOff
                        on={(config.notifyPrincipalIds ?? []).some((id) => id === r.principalId)}
                        label={r.name}
                        onChange={() => setConfig((p) => withAlarmRecipient(p, r.principalId))}
                      />
                    }
                  />
                ))
            : null}
        </View>
      </View>

      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{w.sections.safety}</HouseSectionLabel>
        <Hint>{w.sections.safetyHint}</Hint>
        <View>
          {(
            [
              ['smoke', w.sections.safetySmoke],
              ['carbonMonoxide', w.sections.safetyCo],
              ['waterLeak', w.sections.safetyWaterLeak],
            ] as const
          ).map(([key, label], idx) => (
            <Row
              key={key}
              first={idx === 0}
              title={label}
              action={
                <OnOff
                  on={config.safetySensors[key]}
                  label={label}
                  onChange={() =>
                    setConfig((p) => ({
                      ...p,
                      safetySensors: { ...p.safetySensors, [key]: !p.safetySensors[key] },
                    }))
                  }
                />
              }
            />
          ))}
        </View>
      </View>

      {safetyRows.length > 0 ? (
        <View style={{ gap: 6 }}>
          <HouseSectionLabel>{w.sections.safetySensors}</HouseSectionLabel>
          <Hint>{w.sections.safetySensorsHint}</Hint>
          <View>
            {safetyRows.map(({ option, counts }, idx) => (
              <Row
                key={option.capabilityId}
                first={idx === 0}
                title={option.name}
                line={houseAlarmSensorLine(option, locale)}
                lineWarn={!option.available}
                action={
                  <OnOff
                    on={counts}
                    label={option.name}
                    onChange={() =>
                      setConfig((p) => withSafetySensorCounted(p, option.capabilityId, !counts))
                    }
                  />
                }
              />
            ))}
          </View>
        </View>
      ) : null}

      {intruders.length > 0 ? (
        <View style={{ gap: 6 }}>
          <HouseSectionLabel>{w.extraSafety}</HouseSectionLabel>
          <Hint>{w.extraSafetyHint}</Hint>
          <View>
            {intruders.map((option, idx) => (
              <Row
                key={`extra-${option.capabilityId}`}
                first={idx === 0}
                title={option.name}
                line={houseAlarmSensorLine(option, locale)}
                lineWarn={!option.available}
                action={
                  <OnOff
                    on={config.safetySensors.extraSensorIds.some((id) => id === option.capabilityId)}
                    label={`${w.extraSafety}: ${option.name}`}
                    onChange={() => setConfig((p) => withAlarmExtraSafetySensor(p, option.capabilityId))}
                  />
                }
              />
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}

function SpotEditor({
  burrow,
  settings,
  roomsDraftBase,
  inputStyle,
  onDone,
  onError,
}: {
  burrow: string;
  settings: HouseSettingsResponse;
  roomsDraftBase: RoomsDraftBase;
  inputStyle: object;
  onDone: (message: string) => void;
  onError: (message: string | null) => void;
}) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const theme = useTheme();
  const pw = housePeopleWords(locale);
  const w = pw.spot;
  const roomsSet = useHouseRoomsSet(burrow);
  const spot = settings.spot ?? null;
  const [lat, setLat] = useState(spot ? String(spot.lat) : '');
  const [lon, setLon] = useState(spot ? String(spot.lon) : '');
  const [label, setLabel] = useState(spot?.label ?? '');
  const [radius, setRadius] = useState(spot?.radiusM ?? 150);
  const [note, setNote] = useState<string | null>(null);
  useUnsavedChanges(
    !sameDraft(
      { lat, lon, label, radius },
      {
        lat: spot ? String(spot.lat) : '',
        lon: spot ? String(spot.lon) : '',
        label: spot?.label ?? '',
        radius: spot?.radiusM ?? 150,
      },
    ),
  );

  const write = async (next: HouseSpot | null) => {
    onError(null);
    try {
      await roomsSet.mutateAsync({ ...roomsDraftBase(settings), spot: next });
      onDone(pw.me.saved);
    } catch {
      onError(pw.errors.failed);
    }
  };

  const submit = () => {
    const next = houseSpotFromInput({ lat, lon, radiusM: radius, label });
    if (!next) {
      setNote(w.invalid);
      return;
    }
    setNote(null);
    void write(next);
  };

  const field = (title: string, value: string, onChange: (v: string) => void, numeric: boolean) => (
    <View style={{ gap: 6, flex: 1 }}>
      <Text size={13} weight={600} color={theme.colors.ink2}>
        {title}
      </Text>
      <TextInput
        style={inputStyle}
        value={value}
        onChangeText={onChange}
        accessibilityLabel={title}
        keyboardType={numeric ? 'numbers-and-punctuation' : 'default'}
        autoCorrect={false}
        maxLength={numeric ? 20 : 120}
        placeholder={numeric ? undefined : w.labelPlaceholder}
        placeholderTextColor={theme.colors.mut}
      />
    </View>
  );

  return (
    <View style={{ gap: 12 }}>
      <Hint>{w.hint}</Hint>
      {note ? (
        <Text size={14} color={theme.colors.bad} accessibilityLiveRegion="polite">
          {note}
        </Text>
      ) : null}
      <View style={{ flexDirection: 'row', gap: 10 }}>
        {field(w.lat, lat, setLat, true)}
        {field(w.lon, lon, setLon, true)}
      </View>
      {field(w.label, label, setLabel, false)}
      <Row
        first
        title={w.radius}
        line={houseSpotLine(
          { lat: 0, lon: 0, radiusM: radius, ...(label.trim() ? { label: label.trim() } : {}) },
          locale,
        )}
        action={
          <Stepper
            value={w.radiusValue.replace('{radius}', String(radius))}
            lowerLabel={w.smaller}
            higherLabel={w.larger}
            onLower={() => setRadius((r) => houseSpotRadiusStep(r, -1))}
            onRaise={() => setRadius((r) => houseSpotRadiusStep(r, 1))}
          />
        }
      />
      <View style={{ flexDirection: 'row', gap: 10 }}>
        {spot ? (
          <Button
            label={w.clear}
            variant="secondary"
            disabled={roomsSet.isPending}
            style={{ flex: 1 }}
            onPress={() => void write(null)}
          />
        ) : null}
        <Button
          label={w.save}
          variant="primary"
          disabled={roomsSet.isPending}
          style={{ flex: 1 }}
          onPress={submit}
        />
      </View>
    </View>
  );
}

function AlertSettings({
  burrow,
  settings,
  onCold,
}: {
  burrow: string;
  settings: HouseSettingsResponse;
  onCold: () => void;
}) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const w = housePeopleWords(locale).alerts;
  const devices = useHouseDevicesPages(burrow, 'all');
  const watched = houseColdWatchRows(devices.devices).filter((r) => r.watch).length;
  return (
    <View style={{ gap: 16 }}>
      <Hint>{w.checksHint}</Hint>
      {settings.houseThingId ? <HouseWatch burrow={burrow} thingId={settings.houseThingId} /> : null}
      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{w.cold.row}</HouseSectionLabel>
        <Row
          first
          title={w.cold.row}
          line={watched > 0 ? w.cold.count(watched) : w.cold.none}
          action={
            <ChangeButton word={houseScenesWords(locale).settings.change} row={w.cold.row} onPress={onCold} />
          }
        />
      </View>
    </View>
  );
}

/** The house's checks with their switches, as a connection's What Whombat watches lists them. */
function HouseWatch({ burrow, thingId }: { burrow: string; thingId: string }) {
  const { now, timeZone } = useViewContext();
  const watch = useThingWatch({ params: { burrow, thing: thingId } }, { retry: false });
  const quiet = useQuietActions(burrow, thingId, { timeZone, note: quietNote(showToast) });
  return (
    <WhatWhombatWatches
      watch={watch.data}
      pending={watch.isPending}
      failed={watch.isError}
      onRetry={() => void watch.refetch()}
      actions={quiet}
      timeZone={timeZone}
      now={now.getTime()}
      divider="bottom"
      inset={0}
    />
  );
}

const COLD_KINDS: readonly ('off' | HouseColdWatchKind)[] = ['off', 'freezer', 'fridge'];

function ColdWatchList({
  burrow,
  settings,
  inputStyle,
  onToast,
  onError,
}: {
  burrow: string;
  settings: HouseSettingsResponse;
  inputStyle: object;
  onToast: (message: string) => void;
  onError: (message: string | null) => void;
}) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const { t } = useMobileT();
  const theme = useTheme();
  const w = housePeopleWords(locale);
  const [query, setQuery] = useState('');
  const devices = useHouseDevicesPages(burrow, 'all', query);
  const unit = settings.temperatureUnit ?? 'C';
  const rows = houseColdWatchRows(devices.devices);
  const roomName = new Map(settings.rooms.map((r) => [r.id as string, r.name]));
  // Taps show at once; the limit is saved once after the taps stop, in order.
  const writer = useHouseColdWatchWriter(burrow, {
    onSaved: () => onToast(w.alerts.cold.saved),
    onError: () => onError(w.errors.failed),
  });
  const write = (deviceId: string, capabilityId: string, watch: HouseColdWatch | null, now = false) => {
    onError(null);
    writer.set(deviceId, capabilityId, watch, { now });
  };

  return (
    <View style={{ gap: 10 }}>
      <Hint>{w.alerts.cold.hint}</Hint>
      {devices.hasMore || query.trim() ? (
        <TextInput
          style={inputStyle}
          value={query}
          onChangeText={setQuery}
          placeholder={t('house.pick.search')}
          placeholderTextColor={theme.colors.mut}
          accessibilityLabel={t('house.pick.search')}
          autoCapitalize="none"
          autoCorrect={false}
          clearButtonMode="while-editing"
        />
      ) : null}
      {!devices.isFetching && rows.length === 0 ? <Hint>{w.alerts.cold.empty}</Hint> : null}
      <View>
        {rows.map((row, idx) => {
          const watch = writer.watchOf(row.capabilityId, row.watch);
          const name =
            row.name && row.name !== row.deviceName ? `${row.deviceName} · ${row.name}` : row.deviceName;
          const room = row.roomId ? roomName.get(row.roomId) : undefined;
          return (
            <Row
              key={row.capabilityId}
              first={idx === 0}
              title={name}
              line={[room, w.alerts.cold.kind[watch?.kind ?? 'off']].filter(Boolean).join(' · ')}
              below={
                <View style={{ gap: 8 }}>
                  <Segmented
                    label={name}
                    value={watch?.kind ?? 'off'}
                    options={COLD_KINDS.map((kind) => ({ value: kind, label: w.alerts.cold.kind[kind] }))}
                    onChange={(kind) =>
                      write(
                        row.deviceId,
                        row.capabilityId,
                        kind === 'off' ? null : houseColdWatchDefault(kind, watch?.unit ?? unit),
                        true,
                      )
                    }
                  />
                  {watch ? (
                    <View
                      style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}
                    >
                      <Text size={13.5} color={theme.colors.mut}>
                        {w.alerts.cold.limit}
                      </Text>
                      <Stepper
                        value={formatHouseTemp(watch.maxTemp, watch.unit, { decimals: 0, locale })}
                        lowerLabel={`${w.alerts.cold.lower}: ${name}`}
                        higherLabel={`${w.alerts.cold.higher}: ${name}`}
                        onLower={() => write(row.deviceId, row.capabilityId, houseColdWatchStep(watch, -1))}
                        onRaise={() => write(row.deviceId, row.capabilityId, houseColdWatchStep(watch, 1))}
                      />
                    </View>
                  ) : null}
                </View>
              }
            />
          );
        })}
      </View>
      {devices.hasMore ? (
        <Button
          label={t('house.pick.more')}
          variant="secondary"
          busy={devices.isFetching}
          onPress={devices.more}
        />
      ) : null}
    </View>
  );
}
