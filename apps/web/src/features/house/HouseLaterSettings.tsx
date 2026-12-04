/**
 * House settings on the web for scenes, the alarm, where the house is, and alerts (What Whombat watches, freezer and
 * fridge). Owner only, like the rest of House settings. The sheet places the rows and hands over its sub-views.
 */
import {
  alarmErrorKey,
  alarmSafetySensorRows,
  emptyHouseSceneDraft,
  formatHouseTemp,
  HOUSE_ALARM_DELAY_STEPS,
  HOUSE_ALARM_MODES,
  HOUSE_ALARM_TRIGGER_STEPS,
  type HouseSceneChoice,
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
import { useSessionProtocol } from '@whombat/client/react';
import type {
  HouseAlarmConfig,
  HouseAlarmSettingsResponse,
  HouseColdWatch,
  HouseColdWatchKind,
  HouseRoomsSetBody,
  HouseSettingsResponse,
  HouseSpot,
} from '@whombat/core';
import { type ReactNode, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import { WatchSettings } from '../things/quiet/WatchSettings';
import styles from './House.module.css';
import { CloseGlyph } from './HouseIcons';
import later from './HouseLater.module.css';
import { sameDraft, useUnsavedChanges } from './settingsGuard';
import { useDialogFocus } from './useDialogFocus';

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

type RoomsDraftBase = (s: HouseSettingsResponse) => Omit<HouseRoomsSetBody, 'spot'>;

function SettingsRow({ title, line, action }: { title: string; line?: string; action?: ReactNode }) {
  return (
    <div className={styles.ctl}>
      <div className={styles.ctlTx}>
        <b>{title}</b>
        {line ? <small>{line}</small> : null}
      </div>
      {action ? <div className={styles.ctlEnd}>{action}</div> : null}
    </div>
  );
}

function SmallButton({
  children,
  onClick,
  disabled,
  label,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  /** What a screen reader says, when the word alone doesn't say which row it changes. */
  label?: string;
}) {
  return (
    <button
      type="button"
      className={cx(styles.btn, styles.btnSm)}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
    >
      {children}
    </button>
  );
}

function Switch({
  on,
  label,
  onChange,
  disabled,
}: {
  on: boolean;
  label: string;
  onChange: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={styles.sw}
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onChange}
    />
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
  const { tag } = useWebI18n();
  const locale = tag ?? 'en';
  const protocol = useSessionProtocol();
  const scenesOn = houseScenesAvailable(protocol);
  const scenes = useHouseScenesList(burrow, { includeBuiltIn: false, enabled: scenesOn });
  const alarm = useHouseAlarmSettings(burrow);
  const sw = houseScenesWords(locale);
  const aw = houseAlarmWords(locale);
  const pw = housePeopleWords(locale);
  const config = alarm.data?.config;
  return (
    <>
      {scenesOn ? (
        <>
          <h3>{sw.settings.row}</h3>
          <SettingsRow
            title={scenes.total > 0 ? sw.settings.count(scenes.total) : sw.settings.none}
            line={sw.settings.line}
            action={
              <SmallButton
                onClick={() => onOpen('scenes')}
                label={`${sw.settings.change}: ${sw.settings.row}`}
              >
                {sw.settings.change}
              </SmallButton>
            }
          />
        </>
      ) : null}
      {alarm.available ? (
        <>
          <h3>{aw.title}</h3>
          <SettingsRow
            title={aw.row.title}
            line={config?.enabled ? aw.row.on(config.sensors.length) : aw.row.off}
            action={
              <SmallButton onClick={() => onOpen('alarm')} label={`${aw.row.change}: ${aw.row.title}`}>
                {aw.row.change}
              </SmallButton>
            }
          />
        </>
      ) : null}
      {settings.houseThingId ? (
        <>
          <h3>{pw.alerts.section}</h3>
          <SettingsRow
            title={pw.alerts.row}
            line={pw.alerts.rowLine}
            action={
              <SmallButton onClick={() => onOpen('alerts')} label={`${sw.settings.change}: ${pw.alerts.row}`}>
                {sw.settings.change}
              </SmallButton>
            }
          />
        </>
      ) : null}
    </>
  );
}

/** “Where the house is” under People: the circle phones compare themselves with. */
export function HouseSpotRow({ settings, onOpen }: { settings: HouseSettingsResponse; onOpen: () => void }) {
  const { tag } = useWebI18n();
  const locale = tag ?? 'en';
  if (settings.spot === undefined) return null;
  const w = housePeopleWords(locale);
  return (
    <SettingsRow
      title={w.spot.row}
      line={houseSpotLine(settings.spot, locale)}
      action={
        <SmallButton onClick={onOpen} label={`${houseScenesWords(locale).settings.change}: ${w.spot.row}`}>
          {houseScenesWords(locale).settings.change}
        </SmallButton>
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
  setSub,
  onToast,
  onError,
}: {
  burrow: string;
  sub: HouseLaterSub;
  settings: HouseSettingsResponse;
  roomsDraftBase: RoomsDraftBase;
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
      return <ColdWatchList burrow={burrow} settings={settings} onToast={onToast} onError={onError} />;
  }
}

function ScenesList({ burrow, onEdit }: { burrow: string; onEdit: (draft: HouseSceneDraft) => void }) {
  const { t, tag } = useWebI18n();
  const locale = tag ?? 'en';
  const w = houseScenesWords(locale);
  const list = useHouseScenesList(burrow, { includeBuiltIn: false });
  const full = list.total >= 100;
  return (
    <>
      <h3>{w.title}</h3>
      <p className={later.subHint}>{w.list.hint}</p>
      {list.isLoading ? <p className={styles.hint}>{t('common.loading')}</p> : null}
      {!list.isLoading && list.scenes.length === 0 ? <p className={styles.hint}>{w.list.empty}</p> : null}
      {list.scenes.map((scene) => (
        <SettingsRow
          key={scene.id}
          title={scene.name}
          line={houseSceneLine(scene, locale)}
          action={
            <SmallButton onClick={() => onEdit(houseSceneDraftFromScene(scene, locale))}>
              {w.list.edit}
            </SmallButton>
          }
        />
      ))}
      <div className={cx(styles.rowEnd, styles.fieldRow)}>
        {full ? <span className={styles.hint}>{w.list.max}</span> : null}
        <button
          type="button"
          className={cx(styles.btn, styles.btnPrimary)}
          disabled={full}
          onClick={() => onEdit(emptyHouseSceneDraft())}
        >
          {w.list.add}
        </button>
      </div>
    </>
  );
}

function SceneEditor({
  burrow,
  settings,
  draft,
  setDraft,
  onDone,
  onError,
}: {
  burrow: string;
  settings: HouseSettingsResponse;
  draft: HouseSceneDraft;
  setDraft: (next: HouseSceneDraft | ((prev: HouseSceneDraft) => HouseSceneDraft)) => void;
  onDone: (message: string) => void;
  onError: (message: string | null) => void;
}) {
  const { t, tag } = useWebI18n();
  const locale = tag ?? 'en';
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
    <>
      <h3>{draft.sceneId ? w.edit.editTitle : w.edit.newTitle}</h3>
      <div className={later.fieldStack}>
        <label className={styles.fieldLabel} htmlFor="house-scene-name">
          {w.edit.name}
        </label>
        <input
          id="house-scene-name"
          className={styles.input}
          value={draft.name}
          maxLength={120}
          placeholder={w.edit.namePlaceholder}
          onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
        />
        <label className={styles.fieldLabel} htmlFor="house-scene-room">
          {w.edit.room}
        </label>
        <select
          id="house-scene-room"
          className={styles.select}
          value={draft.roomId ?? ''}
          onChange={(e) => setDraft((prev) => ({ ...prev, roomId: e.target.value || null }))}
        >
          <option value="">{w.edit.wholeHouse}</option>
          {settings.rooms.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        <span className={styles.hint}>{w.edit.roomHint}</span>
      </div>

      <h3>{w.edit.actions}</h3>
      {draft.actions.length === 0 ? <p className={styles.hint}>{w.edit.actionsEmpty}</p> : null}
      {draft.actions.map((line) => {
        const name = houseSceneDraftActionName(line);
        const choices = houseSceneChoices(line.capabilityKind);
        const chosen = houseSceneChoiceOf(line.action);
        return (
          <div key={line.capabilityId} className={cx(styles.ctl, later.ctlWrap)}>
            <div className={styles.ctlTx}>
              <b>{name}</b>
              <small>{houseSceneActionLabel(line.action, locale, unit)}</small>
            </div>
            <div className={cx(styles.ctlEnd, later.sceneActions)}>
              {choices.length > 0 ? (
                <span className={styles.pick}>
                  {choices.map((choice: HouseSceneChoice) => (
                    <button
                      key={choice}
                      type="button"
                      aria-pressed={chosen === choice}
                      onClick={() =>
                        setLine(line.capabilityId, houseSceneActionForChoice(line.action, choice))
                      }
                    >
                      {w.action[choice]}
                    </button>
                  ))}
                </span>
              ) : line.action.kind === 'set_temperature' ? (
                <span className={styles.stepper}>
                  <button
                    type="button"
                    aria-label={w.action.lower}
                    onClick={() =>
                      setLine(
                        line.capabilityId,
                        houseSceneStepTemperature(houseSceneLineWithBounds(line, room.devices, unit), -1),
                      )
                    }
                  >
                    −
                  </button>
                  <b>
                    {formatHouseTemp(line.action.temperature, line.action.unit ?? unit, {
                      decimals: 1,
                      locale,
                    })}
                  </b>
                  <button
                    type="button"
                    aria-label={w.action.higher}
                    onClick={() =>
                      setLine(
                        line.capabilityId,
                        houseSceneStepTemperature(houseSceneLineWithBounds(line, room.devices, unit), 1),
                      )
                    }
                  >
                    +
                  </button>
                </span>
              ) : null}
              <button
                type="button"
                className={cx(styles.btn, styles.btnSq)}
                aria-label={w.edit.remove.replace('{name}', name)}
                onClick={() =>
                  setDraft((prev) => ({
                    ...prev,
                    actions: prev.actions.filter((a) => a.capabilityId !== line.capabilityId),
                  }))
                }
              >
                <CloseGlyph size={16} strokeWidth={1.8} />
              </button>
            </div>
          </div>
        );
      })}

      <h3>{w.edit.addFrom}</h3>
      <select
        className={styles.select}
        aria-label={w.edit.pickRoom}
        value={pickRoomId}
        onChange={(e) => setPickRoomId(e.target.value)}
      >
        {settings.rooms.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </select>
      {full ? <p className={styles.hint}>{w.edit.max}</p> : null}
      {pickRoomId && !room.isLoading && candidates.length === 0 ? (
        <p className={styles.hint}>{w.edit.nothingInRoom}</p>
      ) : null}
      {candidates.map((c) => (
        <SettingsRow
          key={c.capabilityId}
          title={houseSceneDraftActionName(c)}
          line={houseSceneActionLabel(c.action, locale, unit)}
          action={
            <SmallButton
              disabled={full}
              onClick={() => setDraft((prev) => ({ ...prev, actions: [...prev.actions, c] }))}
            >
              {w.edit.add}
            </SmallButton>
          }
        />
      ))}
      {room.hasMore ? (
        <div className={styles.fieldRow}>
          <SmallButton onClick={room.more} disabled={room.isFetching}>
            {t('house.showMore')}
          </SmallButton>
        </div>
      ) : null}

      <div className={cx(styles.rowEnd, styles.fieldRow)}>
        {draft.sceneId ? (
          <button
            type="button"
            className={cx(styles.btn, styles.btnDanger)}
            disabled={remove.isPending}
            onClick={() => setConfirmDelete(true)}
          >
            {w.edit.delete}
          </button>
        ) : null}
        <button
          type="button"
          className={cx(styles.btn, styles.btnPrimary)}
          disabled={!houseSceneDraftReady(draft) || save.isPending}
          onClick={() => void submit()}
        >
          {save.isPending ? w.edit.saving : w.edit.save}
        </button>
      </div>

      {confirmDelete ? (
        <ConfirmDialog
          title={w.edit.deleteTitle.replace('{name}', draft.name)}
          body={w.edit.deleteBody}
          cancel={w.edit.cancel}
          confirm={w.edit.deleteConfirm}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => void doDelete()}
        />
      ) : null}
    </>
  );
}

function ConfirmDialog({
  title,
  body,
  cancel,
  confirm,
  onCancel,
  onConfirm,
}: {
  title: string;
  body: string;
  cancel: string;
  confirm: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(true, ref);
  return (
    <>
      <div className={cx(styles.scrim, styles.scrimTop)} onClick={onCancel} aria-hidden="true" />
      <div
        ref={ref}
        tabIndex={-1}
        className={styles.dialog}
        role="alertdialog"
        aria-modal="true"
        aria-label={title}
      >
        <h2>{title}</h2>
        <p>{body}</p>
        <div className={styles.rowEnd}>
          <button type="button" className={styles.btn} onClick={onCancel}>
            {cancel}
          </button>
          <button type="button" className={cx(styles.btn, styles.btnPrimary)} onClick={onConfirm}>
            {confirm}
          </button>
        </div>
      </div>
    </>
  );
}

function SecondsStepper({
  value,
  steps,
  label,
  locale,
  onChange,
}: {
  value: number;
  steps: readonly number[];
  label: string;
  locale: string;
  onChange: (next: number) => void;
}) {
  const w = houseAlarmWords(locale);
  return (
    <span className={styles.stepper}>
      <button
        type="button"
        aria-label={`${w.lower}: ${label}`}
        disabled={value <= (steps[0] ?? 0)}
        onClick={() => onChange(houseAlarmStep(steps, value, -1))}
      >
        −
      </button>
      <b>{houseAlarmDuration(value, locale)}</b>
      <button
        type="button"
        aria-label={`${w.higher}: ${label}`}
        disabled={value >= (steps[steps.length - 1] ?? 0)}
        onClick={() => onChange(houseAlarmStep(steps, value, 1))}
      >
        +
      </button>
    </span>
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
  const { t, tag } = useWebI18n();
  const locale = tag ?? 'en';
  const alarm = useHouseAlarmSettings(burrow);
  if (!alarm.data) {
    return (
      <p className={styles.hint}>
        {alarm.error ? houseAlarmWords(locale).errors.failed : t('common.loading')}
      </p>
    );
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
  const { tag } = useWebI18n();
  const locale = tag ?? 'en';
  const w = houseAlarmWords(locale);
  const save = useHouseAlarmSave(burrow);
  // Picks that left the lists (a person without Alerts, a siren that went read-only) would stop every Save.
  const [initial] = useState<HouseAlarmConfig>(() => houseAlarmConfigForOptions(data));
  const [config, setConfig] = useState<HouseAlarmConfig>(initial);
  useUnsavedChanges(!sameDraft(config, initial));
  const intruders = data.sensorOptions.filter((o) => o.safetyKind === null);
  const safetyRows = alarmSafetySensorRows(data.sensorOptions, config);
  const sensorModes = (capabilityId: string) => config.sensors.find((s) => s.capabilityId === capabilityId);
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

  const sensorLine = (option: (typeof intruders)[number]) => houseAlarmSensorLine(option, locale);

  return (
    <>
      <h3>{w.settingsTitle}</h3>
      <p className={later.subHint}>
        {w.settingsNow.replace('{state}', w.states[data.runtime.state])} · {w.settingsSubtitle}
      </p>
      <SettingsRow
        title={w.enableLabel}
        line={w.enableHint}
        action={
          <Switch
            on={config.enabled}
            label={w.enableLabel}
            onChange={() => setConfig((p) => ({ ...p, enabled: !p.enabled }))}
          />
        }
      />
      {/* A box from before the trial run sends none, and has nothing to switch. */}
      {data.config.trial !== undefined ? (
        <SettingsRow
          title={w.trialLabel}
          line={w.trialHint}
          action={
            <Switch
              on={config.trial === true}
              label={w.trialLabel}
              onChange={() => setConfig((p) => ({ ...p, trial: !p.trial }))}
            />
          }
        />
      ) : null}

      <h3>{w.sections.sensors}</h3>
      <p className={later.subHint}>{w.sections.sensorsHint}</p>
      {intruders.length === 0 ? <p className={styles.hint}>{w.sections.sensorsEmpty}</p> : null}
      {intruders.map((option) => {
        const chosen = sensorModes(option.capabilityId);
        return (
          <div key={option.capabilityId} className={cx(styles.ctl, later.ctlWrap)}>
            <div className={styles.ctlTx}>
              <b>{option.name}</b>
              {sensorLine(option) ? (
                <small className={cx(!option.available && later.warnLine)}>{sensorLine(option)}</small>
              ) : null}
            </div>
            <div className={cx(styles.ctlEnd, later.sceneActions)}>
              <span className={styles.pick}>
                {HOUSE_ALARM_MODES.map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={Boolean(chosen?.modes.includes(mode))}
                    onClick={() => setConfig((p) => withAlarmSensorMode(p, option, mode))}
                  >
                    {w.modes[mode]}
                  </button>
                ))}
              </span>
              {chosen ? (
                <span className={styles.pick}>
                  <button
                    type="button"
                    aria-pressed={chosen.instant}
                    onClick={() => setConfig((p) => withAlarmSensorInstant(p, option.capabilityId))}
                  >
                    {w.sections.instant}
                  </button>
                </span>
              ) : null}
            </div>
          </div>
        );
      })}

      <h3>{w.sections.delays}</h3>
      {HOUSE_ALARM_MODES.map((mode) => (
        <SettingsRow
          key={`exit-${mode}`}
          title={w.modes[mode]}
          line={w.sections.exitDelay}
          action={
            <SecondsStepper
              value={config.exitDelaySeconds[mode]}
              steps={HOUSE_ALARM_DELAY_STEPS}
              label={`${w.sections.exitDelay} · ${w.modes[mode]}`}
              locale={locale}
              onChange={(v) =>
                setConfig((p) => ({ ...p, exitDelaySeconds: { ...p.exitDelaySeconds, [mode]: v } }))
              }
            />
          }
        />
      ))}
      {HOUSE_ALARM_MODES.map((mode) => (
        <SettingsRow
          key={`entry-${mode}`}
          title={w.modes[mode]}
          line={w.sections.entryDelay}
          action={
            <SecondsStepper
              value={config.entryDelaySeconds[mode]}
              steps={HOUSE_ALARM_DELAY_STEPS}
              label={`${w.sections.entryDelay} · ${w.modes[mode]}`}
              locale={locale}
              onChange={(v) =>
                setConfig((p) => ({ ...p, entryDelaySeconds: { ...p.entryDelaySeconds, [mode]: v } }))
              }
            />
          }
        />
      ))}
      <SettingsRow
        title={w.sections.triggerDuration}
        line={w.sections.triggerDurationHint}
        action={
          <SecondsStepper
            value={config.triggerDurationSeconds}
            steps={HOUSE_ALARM_TRIGGER_STEPS}
            label={w.sections.triggerDuration}
            locale={locale}
            onChange={(v) => setConfig((p) => ({ ...p, triggerDurationSeconds: v }))}
          />
        }
      />
      <SettingsRow
        title={w.disarmAfterTrigger}
        line={w.disarmAfterTriggerHint}
        action={
          <Switch
            on={config.disarmAfterTrigger}
            label={w.disarmAfterTrigger}
            onChange={() => setConfig((p) => ({ ...p, disarmAfterTrigger: !p.disarmAfterTrigger }))}
          />
        }
      />

      <h3>{w.sections.sirens}</h3>
      <p className={later.subHint}>{w.sections.sirensHint}</p>
      {data.sirenOptions.length === 0 ? <p className={styles.hint}>{w.sections.sirensEmpty}</p> : null}
      {data.sirenOptions.map((option) => (
        <SettingsRow
          key={option.capabilityId}
          title={option.name}
          line={houseAlarmSensorLine(option, locale)}
          action={
            <Switch
              on={config.sirens.some((s) => s.capabilityId === option.capabilityId)}
              label={option.name}
              onChange={() => setConfig((p) => withAlarmSiren(p, option))}
            />
          }
        />
      ))}

      <h3>{w.sections.recipients}</h3>
      <p className={later.subHint}>{w.sections.recipientsHint}</p>
      <SettingsRow
        title={w.sections.recipientsAll}
        line={config.notifyPrincipalIds === null ? undefined : w.recipientsPick}
        action={
          <Switch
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
              <SettingsRow
                key={r.principalId}
                title={r.name}
                action={
                  <Switch
                    on={(config.notifyPrincipalIds ?? []).includes(r.principalId as never)}
                    label={r.name}
                    onChange={() => setConfig((p) => withAlarmRecipient(p, r.principalId))}
                  />
                }
              />
            ))
        : null}

      <h3>{w.sections.safety}</h3>
      <p className={later.subHint}>{w.sections.safetyHint}</p>
      {(
        [
          ['smoke', w.sections.safetySmoke],
          ['carbonMonoxide', w.sections.safetyCo],
          ['waterLeak', w.sections.safetyWaterLeak],
        ] as const
      ).map(([key, label]) => (
        <div key={key} className={styles.ctl}>
          <div className={styles.ctlTx}>
            <b>{label}</b>
          </div>
          <div className={styles.ctlEnd}>
            <Switch
              on={config.safetySensors[key]}
              label={label}
              onChange={() =>
                setConfig((p) => ({
                  ...p,
                  safetySensors: { ...p.safetySensors, [key]: !p.safetySensors[key] },
                }))
              }
            />
          </div>
        </div>
      ))}
      {safetyRows.length > 0 ? (
        <>
          <h3>{w.sections.safetySensors}</h3>
          <p className={later.subHint}>{w.sections.safetySensorsHint}</p>
          {safetyRows.map(({ option, counts }) => (
            <SettingsRow
              key={option.capabilityId}
              title={option.name}
              line={sensorLine(option)}
              action={
                <Switch
                  on={counts}
                  label={option.name}
                  onChange={() => setConfig((p) => withSafetySensorCounted(p, option.capabilityId, !counts))}
                />
              }
            />
          ))}
        </>
      ) : null}
      {intruders.length > 0 ? (
        <>
          <h3>{w.extraSafety}</h3>
          <p className={later.subHint}>{w.extraSafetyHint}</p>
          {intruders.map((option) => (
            <SettingsRow
              key={`extra-${option.capabilityId}`}
              title={option.name}
              line={sensorLine(option)}
              action={
                <Switch
                  on={config.safetySensors.extraSensorIds.includes(option.capabilityId as never)}
                  label={`${w.extraSafety}: ${option.name}`}
                  onChange={() => setConfig((p) => withAlarmExtraSafetySensor(p, option.capabilityId))}
                />
              }
            />
          ))}
        </>
      ) : null}

      <div className={cx(styles.rowEnd, styles.fieldRow)}>
        <button
          type="button"
          className={cx(styles.btn, styles.btnPrimary)}
          disabled={save.isPending}
          onClick={() => void submit()}
        >
          {save.isPending ? w.saving : w.save}
        </button>
      </div>
    </>
  );
}

function SpotEditor({
  burrow,
  settings,
  roomsDraftBase,
  onDone,
  onError,
}: {
  burrow: string;
  settings: HouseSettingsResponse;
  roomsDraftBase: RoomsDraftBase;
  onDone: (message: string) => void;
  onError: (message: string | null) => void;
}) {
  const { tag } = useWebI18n();
  const locale = tag ?? 'en';
  const w = housePeopleWords(locale).spot;
  const roomsSet = useHouseRoomsSet(burrow);
  const spot = settings.spot ?? null;
  const [lat, setLat] = useState(spot ? String(spot.lat) : '');
  const [lon, setLon] = useState(spot ? String(spot.lon) : '');
  const [label, setLabel] = useState(spot?.label ?? '');
  const [radius, setRadius] = useState(spot?.radiusM ?? 150);
  const [locating, setLocating] = useState(false);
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

  const useHere = () => {
    setNote(null);
    if (!navigator.geolocation) {
      setNote(w.locateFailed);
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        setLat(pos.coords.latitude.toFixed(5));
        setLon(pos.coords.longitude.toFixed(5));
      },
      () => {
        setLocating(false);
        setNote(w.locateFailed);
      },
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  };

  const write = async (next: HouseSpot | null) => {
    onError(null);
    try {
      await roomsSet.mutateAsync({ ...roomsDraftBase(settings), spot: next });
      onDone(housePeopleWords(locale).me.saved);
    } catch {
      onError(housePeopleWords(locale).errors.failed);
    }
  };

  const submit = () => {
    const next = houseSpotFromInput({ lat, lon, radiusM: radius, label });
    if (!next) {
      setNote(w.invalid);
      return;
    }
    void write(next);
  };

  return (
    <>
      <h3>{w.title}</h3>
      <p className={later.subHint}>{w.hint}</p>
      <div className={styles.fieldRow}>
        <SmallButton onClick={useHere} disabled={locating}>
          {locating ? w.locating : w.useHere}
        </SmallButton>
      </div>
      {note ? (
        <p className={styles.errorNote} role="alert">
          {note}
        </p>
      ) : null}
      <div className={cx(later.coordRow, later.fieldStack)}>
        <label className={later.fieldStack}>
          <span className={styles.fieldLabel}>{w.lat}</span>
          <input
            className={styles.input}
            inputMode="decimal"
            value={lat}
            onChange={(e) => setLat(e.target.value)}
          />
        </label>
        <label className={later.fieldStack}>
          <span className={styles.fieldLabel}>{w.lon}</span>
          <input
            className={styles.input}
            inputMode="decimal"
            value={lon}
            onChange={(e) => setLon(e.target.value)}
          />
        </label>
      </div>
      <label className={later.fieldStack}>
        <span className={styles.fieldLabel}>{w.label}</span>
        <input
          className={styles.input}
          value={label}
          maxLength={120}
          placeholder={w.labelPlaceholder}
          onChange={(e) => setLabel(e.target.value)}
        />
      </label>
      <SettingsRow
        title={w.radius}
        line={houseSpotLine(
          { lat: 0, lon: 0, radiusM: radius, ...(label.trim() ? { label: label.trim() } : {}) },
          locale,
        )}
        action={
          <span className={styles.stepper}>
            <button
              type="button"
              aria-label={w.smaller}
              onClick={() => setRadius((r) => houseSpotRadiusStep(r, -1))}
            >
              −
            </button>
            <b>{w.radiusValue.replace('{radius}', String(radius))}</b>
            <button
              type="button"
              aria-label={w.larger}
              onClick={() => setRadius((r) => houseSpotRadiusStep(r, 1))}
            >
              +
            </button>
          </span>
        }
      />
      <div className={cx(styles.rowEnd, styles.fieldRow)}>
        {spot ? (
          <button
            type="button"
            className={styles.btn}
            disabled={roomsSet.isPending}
            onClick={() => void write(null)}
          >
            {w.clear}
          </button>
        ) : null}
        <button
          type="button"
          className={cx(styles.btn, styles.btnPrimary)}
          disabled={roomsSet.isPending}
          onClick={submit}
        >
          {w.save}
        </button>
      </div>
    </>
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
  const { tag } = useWebI18n();
  const locale = tag ?? 'en';
  const w = housePeopleWords(locale).alerts;
  const devices = useHouseDevicesPages(burrow, 'all');
  const watched = houseColdWatchRows(devices.devices).filter((r) => r.watch).length;
  return (
    <>
      <h3>{w.row}</h3>
      <p className={later.subHint}>{w.checksHint}</p>
      {settings.houseThingId ? <WatchSettings burrow={burrow} thing={settings.houseThingId} /> : null}
      <h3>{w.cold.row}</h3>
      <SettingsRow
        title={w.cold.row}
        line={watched > 0 ? w.cold.count(watched) : w.cold.none}
        action={
          <SmallButton onClick={onCold} label={`${houseScenesWords(locale).settings.change}: ${w.cold.row}`}>
            {houseScenesWords(locale).settings.change}
          </SmallButton>
        }
      />
    </>
  );
}

const COLD_KINDS: readonly ('off' | HouseColdWatchKind)[] = ['off', 'freezer', 'fridge'];

function ColdWatchList({
  burrow,
  settings,
  onToast,
  onError,
}: {
  burrow: string;
  settings: HouseSettingsResponse;
  onToast: (message: string) => void;
  onError: (message: string | null) => void;
}) {
  const { t, tag } = useWebI18n();
  const locale = tag ?? 'en';
  const w = housePeopleWords(locale);
  const [query, setQuery] = useState('');
  const devices = useHouseDevicesPages(burrow, 'all', query);
  const unit = settings.temperatureUnit ?? 'C';
  const rows = houseColdWatchRows(devices.devices);
  const roomName = new Map(settings.rooms.map((r) => [r.id, r.name]));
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
    <>
      <h3>{w.alerts.cold.title}</h3>
      <p className={later.subHint}>{w.alerts.cold.hint}</p>
      {devices.hasMore || query.trim() ? (
        <input
          type="search"
          className={styles.input}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('house.pickSearch')}
          aria-label={t('house.pickSearch')}
        />
      ) : null}
      {!devices.isFetching && rows.length === 0 ? <p className={styles.hint}>{w.alerts.cold.empty}</p> : null}
      {rows.map((row) => {
        const watch = writer.watchOf(row.capabilityId, row.watch);
        const name =
          row.name && row.name !== row.deviceName ? `${row.deviceName} · ${row.name}` : row.deviceName;
        const room = row.roomId ? roomName.get(row.roomId) : undefined;
        return (
          <div key={row.capabilityId} className={cx(styles.ctl, later.ctlWrap)}>
            <div className={styles.ctlTx}>
              <b>{name}</b>
              <small>
                {[room, watch ? w.alerts.cold.kind[watch.kind] : w.alerts.cold.kind.off]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </div>
            <div className={later.coldControls}>
              <span className={styles.pick}>
                {COLD_KINDS.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={(watch?.kind ?? 'off') === kind}
                    onClick={() =>
                      write(
                        row.deviceId,
                        row.capabilityId,
                        kind === 'off' ? null : houseColdWatchDefault(kind, watch?.unit ?? unit),
                        true,
                      )
                    }
                  >
                    {w.alerts.cold.kind[kind]}
                  </button>
                ))}
              </span>
              {watch ? (
                <span className={later.coldLimit}>
                  {w.alerts.cold.limit}
                  <span className={styles.stepper}>
                    <button
                      type="button"
                      aria-label={`${w.alerts.cold.lower}: ${name}`}
                      onClick={() => write(row.deviceId, row.capabilityId, houseColdWatchStep(watch, -1))}
                    >
                      −
                    </button>
                    <b>{formatHouseTemp(watch.maxTemp, watch.unit, { decimals: 0, locale })}</b>
                    <button
                      type="button"
                      aria-label={`${w.alerts.cold.higher}: ${name}`}
                      onClick={() => write(row.deviceId, row.capabilityId, houseColdWatchStep(watch, 1))}
                    >
                      +
                    </button>
                  </span>
                </span>
              ) : null}
            </div>
          </div>
        );
      })}
      {devices.hasMore ? (
        <div className={styles.fieldRow}>
          <SmallButton onClick={devices.more} disabled={devices.isFetching}>
            {t('house.showMore')}
          </SmallButton>
        </div>
      ) : null}
    </>
  );
}
