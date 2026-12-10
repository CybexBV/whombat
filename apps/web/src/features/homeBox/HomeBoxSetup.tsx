/**
 * Settings → Whombat Home, from Home API 1.1 (docs/decisions/home.md): what the Home box reads, each source with its
 * address, pace and state, and the form that changes them; the backups this Whombat keeps of it, the recovery code
 * (written down once, typed again only to restore), deleting a backup and restoring one. A Home box before 1.1 answers
 * none of this, and the rows stay as they were. The backups are this Whombat's own, so they show when no Home box is
 * paired too, until an owner deletes them.
 */

import { Link } from '@tanstack/react-router';
import {
  HOME_MODBUS_MAKERS,
  type HomeBackupRowView,
  type HomeBoxApi,
  type HomeBoxSettings,
  type HomeModbusMaker,
  type HomeSources,
  type HomeSourcesDraft,
  type HomeViewOptions,
  homeBackupsView,
  homeBoxErrorCode,
  homeBoxErrorText,
  homeBoxWords,
  homeControlSettingView,
  homeRecoveryInput,
  homeRecoveryReady,
  homeRecoveryView,
  homeSetupWords,
  homeShellyDraft,
  homeSourceFloor,
  homeSourcesCheck,
  homeSourcesDraft,
  homeSourcesView,
} from '@whombat/client/home-box';
import {
  useHomeBackupDelete,
  useHomeBackupRestore,
  useHomeBackups,
  useHomeBoxStatus,
  useHomePause,
  useHomePauseSet,
  useHomeRecoveryWritten,
  useHomeSources,
  useHomeSourcesSave,
} from '@whombat/client/home-box/react';
import {
  homeDiscoverySpoken,
  homeDiscoveryWords,
  homeMigratePausedRow,
  type ShellyGeneration,
} from '@whombat/client/home-box-app';
import { Archive, Plus, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { StatusDot } from '../../components/StatusDot';
import { useToast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import { currentLocale, useWebI18n } from '../../i18n/provider';
import { useLocaleWords } from '../../i18n/words';
import { useHomeApi, useHomeBase, useHomeBoxHere } from '../homeBoxApp/context';
import styles from './HomeBox.module.css';
import { HomeBrandMark } from './HomeBrandMark';

const fill = (text: string, vars: Record<string, string>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => vars[key] ?? all);

function useOptions(): HomeViewOptions {
  return { locale: useWebI18n().tag };
}

/* Control switch ------------------------------------------------------------------------------------------------- */

/**
 * The owner's Control switch: on while control works, off pauses all control at once. It acts at once, both ways,
 * without asking: it is the stop for when something goes wrong. `rules`: the Home box runs automations, which a pause
 * stops too.
 */
export function ControlRow({
  api,
  me,
  rules = false,
}: {
  api: HomeBoxApi;
  me: string | null;
  rules?: boolean;
}) {
  const pause = useHomePause(api);
  const set = useHomePauseSet(api);
  const toast = useToast();
  const w = useLocaleWords(homeBoxWords);
  const labelId = useId();
  const view = homeControlSettingView(pause.data, me, { locale: currentLocale(), rules });
  // Paused for Shadow says so: turning control on there is the first step of Take over.
  const shadow =
    pause.data?.paused && pause.data.reason === 'shadow'
      ? homeMigratePausedRow(pause.data, me, { locale: currentLocale() })
      : null;
  return (
    <div
      className={cx(styles.row, styles.controlRow, !view.on && styles.controlPaused)}
      data-home-box-row="control"
    >
      <dt id={labelId} className={styles.rowLabel}>
        {view.label}
      </dt>
      <dd className={styles.rowText}>
        {shadow ? (
          <>
            <b className={styles.rowLead}>{shadow.strong}</b> {shadow.text}
          </>
        ) : (
          <>
            <b className={styles.rowLead}>{view.lead}</b> {view.text}
            <small className={styles.rowSmall}>{view.note}</small>
          </>
        )}
      </dd>
      <Toggle
        checked={view.on}
        disabled={!pause.data || set.isPending}
        aria-labelledby={labelId}
        onCheckedChange={(on) => set.mutate(!on, { onError: () => toast.show(w.control.failed) })}
        data-home-box-control=""
      />
    </div>
  );
}

/* What it reads ------------------------------------------------------------------------------------------------ */

/**
 * The *What it reads* row: each source with its address, pace and state, and Change; a Home box before 1.1 (or
 * before `sources` answers) keeps the row's one line.
 */
export function SourcesRow({ reads, readsNote }: { reads: string; readsNote: string }) {
  const homeBox = useHomeApi();
  const here = useHomeBoxHere();
  const base = useHomeBase();
  const o = useOptions();
  const b = useLocaleWords(homeBoxWords).box;
  const t = useLocaleWords(homeSetupWords).sources;
  const dw = homeDiscoveryWords(o.locale);
  const canDiscover = here?.state.phase === 'open' && homeDiscoverySpoken(here.state.api);
  const sources = useHomeSources(homeBox);
  const [editing, setEditing] = useState(false);
  const view = sources.data ? homeSourcesView(sources.data, o) : null;
  if (!reads && !view) return null;
  return (
    <div className={cx(styles.row, styles.rowWithAction)} data-home-box-row="reads">
      <dt className={styles.rowLabel}>{b.reads}</dt>
      <dd className={styles.rowText}>
        {view ? (
          <ul className={styles.sources} data-home-box-sources="">
            {view.rows.map((r) => (
              <li key={r.maker} className={cx(styles.source, !r.on && styles.sourceOff)}>
                <span className={styles.sourceName}>
                  <HomeBrandMark brand={r.brand} maker={r.maker} size={15} /> {r.name}
                </span>
                <span className={styles.sourceWhere}>
                  {r.address ? <span className={styles.mono}>{r.address}</span> : null}
                  {r.address && (r.pace || r.devices) ? ' · ' : null}
                  {[r.pace, r.devices].filter(Boolean).join(' · ')}
                </span>
                <span className={styles.sourceState}>
                  <StatusDot
                    tone={r.tone === 'ok' ? 'ok' : r.tone === 'warn' ? 'warn' : 'mut'}
                    size={7}
                    label={null}
                  />
                  {r.stateText}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          reads
        )}
        <small className={styles.rowSmall}>{readsNote}</small>
      </dd>
      <div className={styles.rowActions}>
        {canDiscover ? (
          <Link
            to={`${base}/discover` as never}
            className={styles.rowAction}
            data-home-box-sources-discover=""
          >
            {dw.addDevices}
          </Link>
        ) : null}
        {view ? (
          <button
            type="button"
            className={styles.rowAction}
            onClick={() => setEditing(true)}
            data-home-box-sources-change=""
          >
            {t.change}
          </button>
        ) : null}
        <Link to={`${base}/devices` as never} className={styles.rowAction}>
          {b.readsDevices}
        </Link>
      </div>
      {sources.data ? (
        <SourcesDialog open={editing} sources={sources.data} onClose={() => setEditing(false)} />
      ) : null}
    </div>
  );
}

/** Change what the Home box reads: each maker on or off, where it is, how often; the Shellys one by one. */
function SourcesDialog({
  open,
  sources,
  onClose,
}: {
  open: boolean;
  sources: HomeSources;
  onClose: () => void;
}) {
  const homeBox = useHomeApi();
  const o = useOptions();
  const t = useLocaleWords(homeSetupWords).sources;
  // While the Home box switches, the lead says where what it may send comes from.
  const status = useHomeBoxStatus(homeBox).data;
  const switching = status?.paired === true && status.mode === 'switching';
  const save = useHomeSourcesSave(homeBox);
  const toast = useToast();
  const id = useId();
  const [draft, setDraft] = useState<HomeSourcesDraft>(() => homeSourcesDraft(sources.settings));
  const [tried, setTried] = useState(false);
  const [nextKey, setNextKey] = useState(0);
  const saveReset = save.reset;

  // Each opening starts from what the Home box reads now.
  useEffect(() => {
    if (!open) return;
    setDraft(homeSourcesDraft(sources.settings));
    setTried(false);
    saveReset();
  }, [open, sources.settings, saveReset]);

  const check = homeSourcesCheck(draft, o);
  const problems = tried ? check.problems : {};
  const view = homeSourcesView(sources, o);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    if (!check.settings || save.isPending) return;
    save.mutate(check.settings, {
      onSuccess: () => {
        toast.show(t.saved);
        onClose();
      },
    });
  };

  const field = (
    key: string,
    label: string,
    value: string,
    onChange: (v: string) => void,
    opts: { mono?: boolean; hint?: string; placeholder?: string; inputMode?: 'numeric' } = {},
  ) => {
    const problem = problems[key];
    const fieldId = `${id}-${key}`;
    const describe = problem ? `${fieldId}-problem` : opts.hint ? `${fieldId}-hint` : undefined;
    return (
      <div className={styles.field}>
        <label className={styles.fieldLabel} htmlFor={fieldId}>
          {label}
        </label>
        <input
          id={fieldId}
          className={cx(styles.input, opts.mono && styles.monoInput)}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={opts.placeholder}
          inputMode={opts.inputMode}
          aria-invalid={problem ? true : undefined}
          aria-describedby={describe}
          autoComplete="off"
          spellCheck={false}
        />
        {problem ? (
          <span className={styles.fieldProblem} id={`${fieldId}-problem`}>
            {problem}
          </span>
        ) : opts.hint ? (
          <span className={styles.fieldHint} id={`${fieldId}-hint`}>
            {opts.hint}
          </span>
        ) : null}
      </div>
    );
  };

  const head = (maker: 'knx' | HomeModbusMaker | 'shelly', on: boolean, set: (on: boolean) => void) => {
    const name = t.makers[maker];
    return (
      <legend className={styles.sourceHead}>
        <span className={styles.sourceLegend}>{name}</span>
        <label className={styles.switchLabel} htmlFor={`${id}-${maker}-on`}>
          {t.read}
        </label>
        <Toggle
          id={`${id}-${maker}-on`}
          size="sm"
          checked={on}
          onCheckedChange={set}
          aria-label={`${t.read}: ${name}`}
        />
      </legend>
    );
  };

  const shellys = draft.shelly.devices;
  const setShelly = (i: number, next: Partial<(typeof shellys)[number]>) =>
    setDraft({
      ...draft,
      shelly: { ...draft.shelly, devices: shellys.map((d, j) => (j === i ? { ...d, ...next } : d)) },
    });

  return (
    <Modal
      open={open}
      onOpenChange={(next) => (next ? undefined : onClose())}
      padded={false}
      width="lg"
      className={cx(styles.dialog, styles.dialogWide)}
    >
      <form onSubmit={submit} noValidate data-home-box-sources-dialog="">
        <ModalTitle className={styles.dialogTitle}>{t.title}</ModalTitle>
        <p className={styles.dialogText}>{switching ? t.leadSwitching : t.lead}</p>
        <fieldset className={styles.sourceSet}>
          {head('knx', draft.knx.on, (on) => setDraft({ ...draft, knx: { ...draft.knx, on } }))}
          <div className={styles.fields}>
            {field(
              'knx.interface',
              t.interface,
              draft.knx.interface,
              (v) => setDraft({ ...draft, knx: { ...draft.knx, interface: v } }),
              { mono: true, placeholder: t.addressPlaceholder },
            )}
          </div>
        </fieldset>
        {HOME_MODBUS_MAKERS.map((maker) => (
          <fieldset key={maker} className={styles.sourceSet}>
            {head(maker, draft[maker].on, (on) => setDraft({ ...draft, [maker]: { ...draft[maker], on } }))}
            <div className={styles.fields}>
              {field(
                `${maker}.address`,
                t.address,
                draft[maker].address,
                (v) => setDraft({ ...draft, [maker]: { ...draft[maker], address: v } }),
                { mono: true, placeholder: t.addressPlaceholder },
              )}
              {field(
                `${maker}.every`,
                t.everySeconds,
                draft[maker].every,
                (v) => setDraft({ ...draft, [maker]: { ...draft[maker], every: v } }),
                { mono: true, hint: homeSourceFloor(maker, o), inputMode: 'numeric' },
              )}
            </div>
          </fieldset>
        ))}
        <fieldset className={styles.sourceSet}>
          {head('shelly', draft.shelly.on, (on) => setDraft({ ...draft, shelly: { ...draft.shelly, on } }))}
          {shellys.length ? (
            <ul className={styles.shellys}>
              {shellys.map((d, i) => {
                const label = d.name.trim() || fill(t.shellyFallback, { address: d.address || '…' });
                const addressProblem = problems[`shelly.${i}.address`];
                return (
                  <li key={d.key} className={styles.shelly}>
                    <div className={styles.field}>
                      <label className={styles.fieldLabel} htmlFor={`${id}-${d.key}-address`}>
                        {t.address}
                      </label>
                      <input
                        id={`${id}-${d.key}-address`}
                        className={cx(styles.input, styles.monoInput)}
                        value={d.address}
                        placeholder={t.addressPlaceholder}
                        onChange={(e) => setShelly(i, { address: e.target.value })}
                        aria-invalid={addressProblem ? true : undefined}
                        aria-describedby={addressProblem ? `${id}-${d.key}-problem` : undefined}
                        autoComplete="off"
                        spellCheck={false}
                      />
                    </div>
                    <div className={styles.field}>
                      <label className={styles.fieldLabel} htmlFor={`${id}-${d.key}-name`}>
                        {t.shellyName}
                      </label>
                      <input
                        id={`${id}-${d.key}-name`}
                        className={styles.input}
                        value={d.name}
                        maxLength={80}
                        onChange={(e) => setShelly(i, { name: e.target.value })}
                        autoComplete="off"
                      />
                    </div>
                    <div className={styles.field}>
                      <label className={styles.fieldLabel} htmlFor={`${id}-${d.key}-gen`}>
                        {t.shellyGeneration}
                      </label>
                      <select
                        id={`${id}-${d.key}-gen`}
                        className={styles.input}
                        value={d.generation}
                        onChange={(e) =>
                          setShelly(i, { generation: Number(e.target.value) as ShellyGeneration })
                        }
                      >
                        {([1, 2, 3, 4] as const).map((g) => (
                          <option key={g} value={g}>
                            {fill(t.shellyGenerationValue, { generation: String(g) })}
                          </option>
                        ))}
                      </select>
                    </div>
                    <label className={styles.check}>
                      <input
                        type="checkbox"
                        checked={d.sleeps}
                        onChange={(e) => setShelly(i, { sleeps: e.target.checked })}
                      />
                      {t.shellySleeps}
                    </label>
                    <button
                      type="button"
                      className={styles.iconButton}
                      aria-label={`${t.removeShelly}: ${label}`}
                      title={t.removeShelly}
                      onClick={() =>
                        setDraft({
                          ...draft,
                          shelly: { ...draft.shelly, devices: shellys.filter((_, j) => j !== i) },
                        })
                      }
                    >
                      <Icon icon={X} size={16} />
                    </button>
                    {addressProblem ? (
                      <span
                        className={cx(styles.fieldProblem, styles.shellyProblem)}
                        id={`${id}-${d.key}-problem`}
                      >
                        {addressProblem}
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
          <div className={styles.shellyAdd}>
            <Button
              size="sm"
              iconStart={<Icon icon={Plus} size={15} />}
              onClick={() => {
                setDraft({
                  ...draft,
                  shelly: { ...draft.shelly, devices: [...shellys, homeShellyDraft(`new-${nextKey}`)] },
                });
                setNextKey((k) => k + 1);
              }}
            >
              {t.addShelly}
            </Button>
          </div>
          {problems.shelly ? <p className={styles.problem}>{problems.shelly}</p> : null}
          <p className={styles.dialogNote}>{view.pushPort}</p>
        </fieldset>
        {problems.form ? (
          <p className={styles.problem} role="alert">
            {problems.form}
          </p>
        ) : null}
        {save.isError ? (
          <p className={styles.problem} role="alert">
            {homeBoxErrorText(save.error, o)}
          </p>
        ) : null}
        <div className={styles.dialogButtons}>
          <Button size="lg" onClick={onClose}>
            {t.cancel}
          </Button>
          <Button size="lg" variant="primary" type="submit" disabled={save.isPending}>
            {save.isPending ? t.saving : t.save}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* Backups -------------------------------------------------------------------------------------------------------- */

/**
 * The *Backups* row: how the Home box backs up and its last backup, the recovery code, the backups this Whombat keeps
 * (each with Delete) and Restore from a backup.
 */
export function BackupsRow({
  settings,
  text,
  last,
}: {
  settings: HomeBoxSettings;
  text: string;
  last: string;
}) {
  const homeBox = useHomeApi();
  const o = useOptions();
  const b = useLocaleWords(homeBoxWords).box;
  const t = useLocaleWords(homeSetupWords);
  const toast = useToast();
  const backups = useHomeBackups(homeBox);
  const written = useHomeRecoveryWritten(homeBox);
  const [restoring, setRestoring] = useState(false);
  const recovery = homeRecoveryView(settings, o);
  const view = backups.data ? homeBackupsView(backups.data, o) : null;
  return (
    <div className={styles.row} data-home-box-row="backups">
      <dt className={styles.rowLabel}>{b.backups}</dt>
      <dd className={styles.rowText}>
        {text}
        <small className={styles.rowSmall}>{last}</small>
        {recovery?.state === 'on_screen' ? (
          <div className={styles.recovery} data-home-box-recovery="on_screen">
            <span>{recovery.text}</span>
            <Button
              size="sm"
              disabled={written.isPending}
              onClick={() => written.mutate(undefined, { onSuccess: () => toast.show(t.recovery.done) })}
            >
              {written.isPending ? t.recovery.saving : recovery.action}
            </Button>
            {written.isError ? (
              <span className={styles.problem} role="alert">
                {homeBoxErrorText(written.error, o)}
              </span>
            ) : null}
          </div>
        ) : recovery ? (
          <small className={styles.rowSmall} data-home-box-recovery="written">
            {t.recovery.title}: {recovery.text}
          </small>
        ) : null}
        {view ? <KeptBackups view={view} /> : null}
        {view?.rows.length ? (
          <div className={styles.rowButtons}>
            <Button size="sm" onClick={() => setRestoring(true)} data-home-box-restore="">
              {t.backups.restore}
            </Button>
          </div>
        ) : null}
      </dd>
      {view?.rows.length ? (
        <RestoreDialog open={restoring} rows={view.rows} onClose={() => setRestoring(false)} />
      ) : null}
    </div>
  );
}

/** The kept backups as a summary line and one row each, newest first, each with Delete. */
function KeptBackups({ view }: { view: ReturnType<typeof homeBackupsView> }) {
  const t = useLocaleWords(homeSetupWords).backups;
  const [deleting, setDeleting] = useState<HomeBackupRowView | null>(null);
  return (
    <div className={styles.kept} data-home-box-backups="">
      <small className={styles.rowSmall}>
        {view.summary}
        {view.stay ? ` ${view.stay}` : ''}
      </small>
      {view.rows.length ? (
        <ul className={styles.backupList} aria-label={t.title}>
          {view.rows.map((r) => (
            <li key={r.name} className={styles.backupRow}>
              <span className={styles.backupWhen}>
                {fill(t.row, { when: r.when, size: r.size })}
                {r.newest ? <span className={styles.newest}>{t.newest}</span> : null}
              </span>
              <button
                type="button"
                className={cx(styles.rowAction, styles.rowActionSmall)}
                aria-label={fill(t.deleteLabel, { when: r.when })}
                onClick={() => setDeleting(r)}
              >
                {t.delete}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <DeleteBackupDialog backup={deleting} onClose={() => setDeleting(null)} />
    </div>
  );
}

/** Delete this backup?: it goes for good. */
function DeleteBackupDialog({ backup, onClose }: { backup: HomeBackupRowView | null; onClose: () => void }) {
  const homeBox = useHomeApi();
  const o = useOptions();
  const t = useLocaleWords(homeSetupWords).backups;
  const remove = useHomeBackupDelete(homeBox);
  const toast = useToast();
  const reset = remove.reset;
  const open = backup !== null;
  useEffect(() => {
    if (open) reset();
  }, [open, reset]);
  return (
    <Modal
      open={open}
      onOpenChange={(next) => (next ? undefined : onClose())}
      padded={false}
      className={styles.dialog}
    >
      <div data-home-box-delete-dialog="">
        <ModalTitle className={styles.dialogTitle}>{t.deleteTitle}</ModalTitle>
        <p className={styles.dialogText}>{fill(t.deleteText, { when: backup?.when ?? '' })}</p>
        {remove.isError ? (
          <p className={styles.problem} role="alert">
            {homeBoxErrorText(remove.error, o)}
          </p>
        ) : null}
        <div className={styles.dialogButtons}>
          <Button size="lg" onClick={onClose}>
            {t.cancel}
          </Button>
          <Button
            size="lg"
            variant="primary"
            className={styles.dangerFill}
            disabled={remove.isPending || !backup}
            onClick={() =>
              backup &&
              remove.mutate(backup.name, {
                onSuccess: () => {
                  toast.show(t.deleted);
                  onClose();
                },
              })
            }
          >
            {remove.isPending ? t.deleting : t.delete}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** Restore from a backup: which one (the newest at first) and the recovery code, then Restore. */
function RestoreDialog({
  open,
  rows,
  onClose,
}: {
  open: boolean;
  rows: readonly HomeBackupRowView[];
  onClose: () => void;
}) {
  const homeBox = useHomeApi();
  const o = useOptions();
  const t = useLocaleWords(homeSetupWords).backups;
  const restore = useHomeBackupRestore(homeBox);
  const toast = useToast();
  const id = useId();
  const [chosen, setChosen] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const reset = restore.reset;
  useEffect(() => {
    if (!open) return;
    setChosen(null);
    setCode('');
    reset();
  }, [open, reset]);
  const pick = rows.find((r) => r.name === chosen) ?? rows[0] ?? null;
  const ready = homeRecoveryReady(code);
  const wrong = homeBoxErrorCode(restore.error) === 'wrong_recovery_code';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!pick || !ready || restore.isPending) return;
    restore.mutate(
      { name: pick.name, recoveryCode: ready },
      {
        onSuccess: () => {
          toast.show(fill(t.restored, { when: pick.when }));
          onClose();
        },
      },
    );
  };
  return (
    <Modal
      open={open}
      onOpenChange={(next) => (next ? undefined : onClose())}
      padded={false}
      className={styles.dialog}
    >
      <form onSubmit={submit} noValidate data-home-box-restore-dialog="">
        <ModalTitle className={styles.dialogTitle}>{t.restoreTitle}</ModalTitle>
        <p className={styles.dialogText}>{t.restoreLead}</p>
        <fieldset className={styles.which}>
          <legend className={styles.fieldLabel}>{t.restorePick}</legend>
          {rows.map((r) => (
            <label key={r.name} className={styles.pickRow}>
              <input
                type="radio"
                name={`${id}-backup`}
                value={r.name}
                checked={pick?.name === r.name}
                onChange={() => setChosen(r.name)}
              />
              <span>{fill(t.row, { when: r.when, size: r.size })}</span>
              {r.newest ? <span className={styles.newest}>{t.newest}</span> : null}
            </label>
          ))}
        </fieldset>
        <div className={cx(styles.field, styles.codeField)}>
          <label className={styles.fieldLabel} htmlFor={`${id}-code`}>
            {t.recoveryCode}
          </label>
          <input
            id={`${id}-code`}
            className={cx(styles.input, styles.monoInput, styles.codeInput)}
            value={code}
            onChange={(e) => {
              setCode(homeRecoveryInput(e.target.value));
              if (wrong) restore.reset();
            }}
            placeholder={t.recoveryPlaceholder}
            aria-invalid={wrong || undefined}
            aria-describedby={`${id}-code-hint`}
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
          />
          <span className={styles.fieldHint} id={`${id}-code-hint`}>
            {t.recoveryHint}
          </span>
        </div>
        {restore.isError ? (
          <p className={styles.problem} role="alert">
            {homeBoxErrorText(restore.error, o)}
          </p>
        ) : null}
        <div className={styles.dialogButtons}>
          <Button size="lg" onClick={onClose}>
            {t.cancel}
          </Button>
          <Button size="lg" variant="primary" type="submit" disabled={!ready || !pick || restore.isPending}>
            {restore.isPending ? t.restoring : t.restoreSubmit}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Not paired: the backups this Whombat still keeps of a Home box, with Delete, until an owner deletes them. Nothing
 * when there are none (or this Whombat doesn't keep any).
 */
export function UnpairedBackups(): ReactNode {
  const homeBox = useHomeApi();
  const o = useOptions();
  const t = useLocaleWords(homeSetupWords).backups;
  const backups = useHomeBackups(homeBox);
  const titleId = useId();
  if (!backups.data || backups.data.backups.length === 0) return null;
  const view = homeBackupsView(backups.data, o);
  return (
    <section className={styles.card} aria-labelledby={titleId} data-home-box="backups">
      <div className={styles.unpairedRow}>
        <span className={styles.tile} aria-hidden="true">
          <Icon icon={Archive} size={18} />
        </span>
        <span className={styles.unpairedText}>
          <b id={titleId} className={styles.unpairedTitle}>
            {t.unpairedTitle}
          </b>
          <small className={styles.unpairedLine}>{t.unpairedLine}</small>
        </span>
      </div>
      <div className={styles.keptUnpaired}>
        <KeptBackups view={view} />
      </div>
    </section>
  );
}
