/**
 * A Proxmox server's scheduled backup jobs (PX-03, beyond Rackoon; contracts 0.81 `backupjob.*`): the list with when
 * each runs, where it saves, what it covers, what it keeps and when it runs next; New backup job and Edit (a schedule
 * from the presets or typed, a storage for backups, all guests but some, chosen guests or a pool, how, compression,
 * what to keep, notes and a comment), Pause or Resume, Run now (a task) and Delete (asked). A guest no job covers gets
 * “Add to a backup job”: a job of chosen guests takes it in, a job of all guests stops leaving it out, or a new job
 * starts for it. Only on a runtime with `hosts.backup_jobs` (an older one refuses the ops).
 */
import {
  addToBackupJobParams,
  backupJobCovers,
  backupJobName,
  backupKeepText,
  backupScheduleText,
  DASH,
  detailGuests,
  formatRelativeDay,
  guestKind,
  storagesFor,
} from '@whombat/client/hosts';
import { useHostManageRead } from '@whombat/client/hosts/react';
import type { HostBackupJob, HostGuest, HostServerDetail } from '@whombat/core/domain';
import { Ellipsis, Plus } from 'lucide-react';
import { useState } from 'react';
import { useRowMenu } from '../../../app/shell/ContextMenu';
import { Button } from '../../../components/Button';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { SegmentedControl } from '../../../components/SegmentedControl';
import { HOST_OPTIONS } from '../../../i18n/clientWords';
import { liveT, liveText } from '../../../i18n/live';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import { GuestKindIcon } from '../GuestName';
import { Card, Empty, ErrorLine, StateCell } from '../parts';
import styles from '../Things.module.css';
import wb from '../wb.module.css';
import { Check, FormDialog, SelectField, TextField } from './fields';
import { storageLabel } from './GuestDialogs';
import { useManage } from './useManage';

type Job = HostBackupJob;

export function useBackupJobs(burrow: string, serverId: string, on: boolean) {
  const q = useHostManageRead(
    on ? { params: { burrow, serverId }, query: { op: 'backupjob.list', platform: 'pve' } } : null,
  );
  return { ...q, jobs: q.data?.op === 'backupjob.list' ? q.data.items : undefined };
}

function useChoices(burrow: string, serverId: string) {
  const r = useHostManageRead({ params: { burrow, serverId }, query: { op: 'choices', platform: 'pve' } });
  return r.data?.op === 'choices' ? r.data.choices : undefined;
}

const nameOfIn = (guests: readonly HostGuest[]) => (id: string) =>
  guests.find((g) => g.id === id)?.name ?? id.replace(/^pve:/, '');

/* The list ------------------------------------------------------------------------------------------ */

export function BackupJobsCard({
  burrow,
  serverId,
  detail,
  timeZone,
}: {
  burrow: string;
  serverId: string;
  detail: HostServerDetail;
  timeZone?: string;
}) {
  const { t } = useWebI18n();
  const q = useBackupJobs(burrow, serverId, true);
  const { send, busy } = useManage(burrow, serverId);
  const menu = useRowMenu();
  const [dialog, setDialog] = useState<
    { kind: 'edit'; job: Job | null } | { kind: 'delete' | 'run'; job: Job } | null
  >(null);
  const guests = detailGuests(detail);
  const nameOf = nameOfIn(guests);
  const now = Date.parse(detail.asOf);
  const jobs = q.jobs ?? [];
  const pause = (job: Job) =>
    void send(
      {
        op: 'backupjob.update',
        params: { jobId: job.id, enabled: !job.enabled },
        ...(job.digest ? { digest: job.digest } : {}),
        name: backupJobName(job),
        done: job.enabled ? liveT('srv.backupPlanPaused') : liveT('srv.backupPlanRunsAgain'),
      },
      { inline: false },
    );
  return (
    <Card
      title={t('jobs.title')}
      meta={jobs.length ? t('jobs.meta') : undefined}
      link={
        <Button
          size="sm"
          style={{ marginLeft: 'auto' }}
          iconStart={<Icon icon={Plus} size={14} />}
          onClick={() => setDialog({ kind: 'edit', job: null })}
        >
          {t('jobs.new')}
        </Button>
      }
    >
      {q.error ? (
        <ErrorLine error={q.error} onRetry={() => void q.refetch()} />
      ) : jobs.length ? (
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col" className={styles.cellMain}>
                {t('jobs.job')}
              </th>
              <th scope="col" className={styles.dropM}>
                {t('jobs.savesTo')}
              </th>
              <th scope="col" className={styles.dropS}>
                {t('jobs.covers')}
              </th>
              <th scope="col" className={styles.dropL}>
                {t('jobs.keeps')}
              </th>
              <th scope="col" className={styles.dropXs}>
                {t('jobs.nextRun')}
              </th>
              <th scope="col">
                <span className={styles.srOnly}>{liveT('srv.actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {jobs.map((job) => {
              const name = backupJobName(job);
              const schedule = backupScheduleText(job.schedule);
              return (
                <tr key={job.id} className={job.enabled ? undefined : wb.wbOff}>
                  <td className={cx(wb.wbTd, styles.cellMain)}>
                    <div className={wb.wbJobName}>
                      <b>{name}</b>
                      {name !== schedule ? <small>{schedule}</small> : null}
                    </div>
                  </td>
                  <td className={cx(styles.mono, styles.dropM)}>{job.storage}</td>
                  <td className={cx(wb.wbTd, styles.dropS)}>{backupJobCovers(job, nameOf)}</td>
                  <td className={cx(styles.muted, wb.wbTd, styles.dropL)}>{backupKeepText(job.keep)}</td>
                  <td className={cx(styles.num, styles.dropXs)}>
                    {!job.enabled ? (
                      <StateCell tone="mut" text={liveT('srv.paused')} />
                    ) : job.nextRun ? (
                      formatRelativeDay(Date.parse(job.nextRun), now, timeZone, currentLocale())
                    ) : (
                      DASH
                    )}
                  </td>
                  <td>
                    <span className={wb.wbTools}>
                      <button
                        type="button"
                        className={styles.cardLink}
                        disabled={busy}
                        onClick={() => setDialog({ kind: 'run', job })}
                      >
                        {t('jobs.runNow')}
                        <span className={styles.srOnly}> {name}</span>
                      </button>
                      <button
                        type="button"
                        className={styles.iconBtn}
                        aria-label={liveT('srv.moreForName', { name })}
                        aria-haspopup="menu"
                        disabled={busy}
                        onClick={(e) =>
                          menu.openFrom(
                            e.currentTarget,
                            `job:${job.id}`,
                            name,
                            [
                              { label: liveT('srv.edit2'), onSelect: () => setDialog({ kind: 'edit', job }) },
                              {
                                label: job.enabled ? liveT('srv.pause') : liveT('srv.resume'),
                                onSelect: () => pause(job),
                              },
                              {
                                label: liveT('srv.delete'),
                                danger: true,
                                separated: true,
                                onSelect: () => setDialog({ kind: 'delete', job }),
                              },
                            ],
                            'end',
                          )
                        }
                      >
                        <Icon icon={Ellipsis} size={15} />
                      </button>
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <Empty>{q.isLoading ? liveT('srv.looking') : liveT('srv.noBackupPlansProxmoxBacksNothing')}</Empty>
      )}
      {menu.element}
      {dialog?.kind === 'edit' ? (
        <JobDialog
          burrow={burrow}
          serverId={serverId}
          guests={guests}
          job={dialog.job}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'delete' ? (
        <DeleteJobDialog
          burrow={burrow}
          serverId={serverId}
          job={dialog.job}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </Card>
  );
}

function DeleteJobDialog({
  burrow,
  serverId,
  job,
  onClose,
}: {
  burrow: string;
  serverId: string;
  job: Job;
  onClose: () => void;
}) {
  const { send, busy } = useManage(burrow, serverId);
  const [error, setError] = useState<string | null>(null);
  const name = backupJobName(job);
  return (
    <FormDialog
      title={liveT('srv.deleteName3', { name })}
      description={liveT('srv.proxmoxStopsMakingTheseBackupsThe')}
      action={busy ? liveT('srv.deleting') : liveT('srv.deleteJob')}
      serious
      busy={busy}
      error={error}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          const out = await send({
            op: 'backupjob.delete',
            params: { jobId: job.id },
            confirm: true,
            name,
            done: liveT('srv.deletedBackupPlan'),
          });
          if (out.ok) onClose();
          else setError(out.message);
        })()
      }
    />
  );
}

/* New or Edit --------------------------------------------------------------------------------------- */

const MODES = [
  liveText({ label: 'jobs.modeSnapshot' }, { value: 'snapshot' as const }),
  liveText({ label: 'jobs.modeSuspend' }, { value: 'suspend' as const }),
  liveText({ label: 'jobs.modeStop' }, { value: 'stop' as const }),
] as const;
type Mode = (typeof MODES)[number]['value'];
type Selection = Job['selection'];
type Compress = 'zstd' | 'lzo' | 'gzip' | '0';
const KEEPS = ['last', 'daily', 'weekly', 'monthly'] as const;
type KeepKey = (typeof KEEPS)[number];

export function JobDialog({
  burrow,
  serverId,
  guests,
  job,
  only,
  onClose,
}: {
  burrow: string;
  serverId: string;
  /** The server's guests, to pick from. */
  guests: readonly HostGuest[];
  /** null: a new job. */
  job: Job | null;
  /** A new job for this guest only (Add to a backup job). */
  only?: HostGuest;
  onClose: () => void;
}) {
  const { t } = useWebI18n();
  const choices = useChoices(burrow, serverId);
  const stores = storagesFor(choices, 'backup');
  const nodes = choices?.cluster ? [choices.node, ...(choices.nodes ?? [])].filter(Boolean) : [];
  const preset = job
    ? HOST_OPTIONS.backupSchedulePresets.some((p) => p.value === job.schedule)
      ? job.schedule
      : 'custom'
    : '02:00';
  const [when, setWhen] = useState(preset);
  const [custom, setCustom] = useState(job && preset === 'custom' ? job.schedule : '');
  const [storage, setStorage] = useState(job?.storage ?? '');
  const [node, setNode] = useState(job?.node ?? '');
  const [selection, setSelection] = useState<Selection>(job?.selection ?? (only ? 'guests' : 'all'));
  const [picked, setPicked] = useState<string[]>(job?.guests ?? (only ? [only.id] : []));
  const [exclude, setExclude] = useState<string[]>(job?.exclude ?? []);
  const [pool, setPool] = useState(job?.pool ?? '');
  const [mode, setMode] = useState<Mode>(job?.mode ?? 'snapshot');
  const [compress, setCompress] = useState<Compress>(
    (['zstd', 'lzo', 'gzip', '0'] as const).find((c) => c === job?.compress) ?? 'zstd',
  );
  const [keep, setKeep] = useState<Record<KeepKey, string>>(() => ({
    last: job ? String(job.keep?.last ?? '') : '3',
    daily: job ? String(job.keep?.daily ?? '') : '7',
    weekly: job ? String(job.keep?.weekly ?? '') : '4',
    monthly: job ? String(job.keep?.monthly ?? '') : '6',
  }));
  const [notes, setNotes] = useState(job ? (job.notesTemplate ?? '') : '{{guestname}}');
  const [comment, setComment] = useState(job?.comment ?? '');
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const { send, busy } = useManage(burrow, serverId);

  const target = storage || (stores.find((s) => s.type === 'pbs') ?? stores[0])?.id || '';
  const pbs = stores.find((s) => s.id === target)?.type === 'pbs' || (!stores.length && target === 'pbs');
  const schedule = when === 'custom' ? custom.trim() : when;
  const keepBad = KEEPS.some((k) => keep[k].trim() && !/^\d{1,4}$/.test(keep[k].trim()));
  const keepValue = (() => {
    const out: Partial<Record<KeepKey, number>> = {};
    for (const k of KEEPS) if (keep[k].trim()) out[k] = Number(keep[k]);
    return Object.keys(out).length ? out : null;
  })();
  const missing = !schedule
    ? liveT('srv.sayWhenItRuns')
    : !target
      ? liveT('srv.pickAStorageForBackups')
      : selection === 'guests' && !picked.length
        ? liveT('srv.pickTheGuestsItBacksUp')
        : selection === 'pool' && !pool.trim()
          ? liveT('srv.nameThePool')
          : null;
  const pickable = guests.filter((g) => g.platform === 'pve');

  const params = (): Record<string, unknown> => {
    const all: Record<string, unknown> = {
      schedule,
      storage: target,
      node: node || null,
      selection,
      ...(selection === 'guests' ? { guests: picked } : {}),
      ...(selection === 'all' ? { exclude } : {}),
      pool: selection === 'pool' ? pool.trim() : null,
      mode,
      compress: pbs ? null : compress,
      keep: keepValue,
      notesTemplate: notes.trim() || null,
      comment: comment.trim() || null,
    };
    if (!job) {
      // A new job: only what is set.
      return Object.fromEntries(
        Object.entries({ enabled: true, ...all }).filter(([, v]) => v !== null && v !== undefined),
      );
    }
    const was: Record<string, unknown> = {
      schedule: job.schedule,
      storage: job.storage,
      node: job.node ?? null,
      selection: job.selection,
      guests: job.guests ?? [],
      exclude: job.exclude ?? [],
      pool: job.pool ?? null,
      mode: job.mode,
      compress: job.compress ?? null,
      keep: job.keep ?? null,
      notesTemplate: job.notesTemplate ?? null,
      comment: job.comment ?? null,
    };
    // A pool is never sent as null: the service clears it itself when the selection moves away from a pool.
    const changed = Object.entries(all).filter(
      ([k, v]) => JSON.stringify(v) !== JSON.stringify(was[k]) && !(k === 'pool' && v === null),
    );
    return { jobId: job.id, ...Object.fromEntries(changed) };
  };
  const unchanged = !!job && Object.keys(params()).length === 1;

  const toggle = (list: string[], id: string, on: boolean) =>
    on ? [...new Set([...list, id])] : list.filter((x) => x !== id);

  return (
    <FormDialog
      title={
        job
          ? liveT('srv.editName', { name: backupJobName(job) })
          : only
            ? liveT('srv.aBackupPlanForName', { name: only.name })
            : liveT('srv.newBackupPlan')
      }
      description={job ? undefined : liveT('srv.proxmoxRunsItOnTheSchedule')}
      action={busy ? liveT('srv.saving') : job ? liveT('srv.save') : liveT('srv.createJob')}
      busy={busy}
      disabled={!!missing || keepBad || unchanged}
      error={error ?? (choices && !stores.length ? liveT('srv.thisServerHasNoStorageFor') : null)}
      width="lg"
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          setFields({});
          const out = await send({
            op: job ? 'backupjob.update' : 'backupjob.create',
            params: params(),
            ...(job?.digest ? { digest: job.digest } : {}),
            name: job ? backupJobName(job) : liveT('srv.theBackupPlan'),
            done: job ? liveT('srv.savedBackupPlan') : liveT('srv.createdBackupPlan'),
          });
          if (out.ok) onClose();
          else {
            setFields(out.fields);
            setError(out.conflict || !Object.keys(out.fields).length ? out.message : null);
          }
        })()
      }
    >
      <div className={styles.formRow}>
        <SelectField
          label={liveT('srv.runs')}
          options={[...HOST_OPTIONS.backupSchedulePresets, { value: 'custom', label: liveT('srv.custom') }]}
          value={when}
          error={when === 'custom' ? null : fields.schedule}
          onChange={(e) => setWhen(e.target.value)}
        />
        {when === 'custom' ? (
          <TextField
            label={liveT('srv.schedule')}
            mono
            value={custom}
            autoFocus
            placeholder="sat 03:00"
            hint={liveT('srv.like0200Sat0300')}
            error={fields.schedule}
            onChange={(e) => setCustom(e.target.value)}
          />
        ) : null}
        <SelectField
          label={t('jobs.saveTo')}
          options={stores.map((s) => ({ value: s.id, label: storageLabel(s) }))}
          value={target}
          error={fields.storage}
          onChange={(e) => setStorage(e.target.value)}
        />
        {nodes.length ? (
          <SelectField
            label={t('jobs.on')}
            options={[
              { value: '', label: t('jobs.everyNode') },
              ...nodes.map((n) => ({ value: n as string, label: n as string })),
            ]}
            value={node}
            error={fields.node}
            onChange={(e) => setNode(e.target.value)}
          />
        ) : null}
      </div>
      <div className={wb.wbRow}>
        <div className={styles.field}>
          <span>{t('jobs.backsUp')}</span>
          <SegmentedControl
            options={[
              { value: 'all', label: t('jobs.allGuests') },
              { value: 'guests', label: t('jobs.chosenGuests') },
              { value: 'pool', label: t('jobs.aPool') },
            ]}
            value={selection}
            onChange={setSelection}
            label={t('jobs.backsUp')}
            variant="soft"
          />
        </div>
        <div className={styles.field}>
          <span>{liveT('srv.how')}</span>
          <SegmentedControl
            options={MODES}
            value={mode}
            onChange={setMode}
            label={liveT('srv.how')}
            variant="soft"
          />
        </div>
        {pbs ? null : (
          <div className={wb.wbGrow}>
            <SelectField
              label={liveT('srv.compression')}
              options={[
                { value: 'zstd', label: liveT('srv.zstdFastAndSmall') },
                { value: 'lzo', label: liveT('srv.lzoFastest') },
                { value: 'gzip', label: liveT('srv.gzipSmallestSlow') },
                { value: '0', label: liveT('srv.none') },
              ]}
              value={compress}
              onChange={(e) => setCompress(e.target.value as Compress)}
            />
          </div>
        )}
      </div>
      {selection === 'pool' ? (
        <TextField
          label={liveT('srv.pool')}
          mono
          value={pool}
          hint={liveT('srv.aResourcePoolInProxmoxIts')}
          error={fields.pool}
          onChange={(e) => setPool(e.target.value)}
        />
      ) : (
        <fieldset className={wb.wbFieldset}>
          <legend>{selection === 'all' ? liveT('srv.leaveOut') : liveT('srv.guests')}</legend>
          <div className={wb.wbPick}>
            {pickable.length ? (
              pickable.map((g) => {
                const list = selection === 'all' ? exclude : picked;
                return (
                  <Check
                    key={g.id}
                    label={
                      <span className={styles.cellLine}>
                        <GuestKindIcon kind={guestKind(g, currentLocale())} />
                        <span className={styles.mono}>{g.name}</span>
                        {guestKind(g, currentLocale()).id ? (
                          <span className={styles.gId}>{guestKind(g, currentLocale()).id}</span>
                        ) : null}
                      </span>
                    }
                    checked={list.includes(g.id)}
                    onChange={(v) =>
                      selection === 'all'
                        ? setExclude((l) => toggle(l, g.id, v))
                        : setPicked((l) => toggle(l, g.id, v))
                    }
                  />
                );
              })
            ) : (
              <span className={styles.muted}>{t('jobs.noGuests')}</span>
            )}
          </div>
          {fields.guests || fields.exclude ? (
            <span className={styles.fieldError}>{fields.guests ?? fields.exclude}</span>
          ) : selection === 'all' ? (
            <small>{liveT('srv.newGuestsAreInItToo')}</small>
          ) : null}
        </fieldset>
      )}
      <fieldset className={wb.wbFieldset}>
        <legend>{liveT('srv.keep')}</legend>
        <div className={wb.wbKeep}>
          {KEEPS.map((k) => (
            <label key={k}>
              <span>{k === 'last' ? liveT('srv.theNewest') : k.charAt(0).toUpperCase() + k.slice(1)}</span>
              <input
                className={styles.input}
                inputMode="numeric"
                value={keep[k]}
                placeholder="0"
                aria-invalid={keep[k].trim() && !/^\d{1,4}$/.test(keep[k].trim()) ? true : undefined}
                onChange={(e) => setKeep((o) => ({ ...o, [k]: e.target.value }))}
              />
            </label>
          ))}
        </div>
        {keepBad || fields.keep ? (
          <span className={styles.fieldError}>
            {keepBad ? liveT('srv.wholeNumbersOrLeaveABox') : fields.keep}
          </span>
        ) : (
          <small>{liveT('srv.emptyEverywhereTheStorageDecides0')}</small>
        )}
      </fieldset>
      <div className={styles.formRow}>
        <TextField
          label={t('jobs.notes')}
          value={notes}
          maxLength={1000}
          hint={liveT('srv.guestnameVmidAndNodeAreFilled')}
          error={fields.notesTemplate ?? fields.notes_template}
          onChange={(e) => setNotes(e.target.value)}
        />
        <TextField
          label={liveT('srv.comment')}
          value={comment}
          maxLength={500}
          hint={t('jobs.notesHint')}
          error={fields.comment}
          onChange={(e) => setComment(e.target.value)}
        />
      </div>
      {missing && !busy ? <small className={styles.muted}>{missing}</small> : null}
    </FormDialog>
  );
}

/* Add to a backup job ------------------------------------------------------------------------------- */

export function AddToJobDialog({
  burrow,
  serverId,
  guest,
  guests,
  onClose,
}: {
  burrow: string;
  serverId: string;
  guest: HostGuest;
  /** The server's guests (a new job's list). */
  guests: readonly HostGuest[];
  onClose: () => void;
}) {
  const { t } = useWebI18n();
  const q = useBackupJobs(burrow, serverId, true);
  const { send, busy } = useManage(burrow, serverId);
  const [pick, setPick] = useState<string>('');
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const jobs = q.jobs ?? [];
  const nameOf = nameOfIn(guests);
  const usable = jobs.filter((j) => addToBackupJobParams(j, guest.id, guest.node));
  const chosen = pick || usable[0]?.id || (q.jobs ? 'new' : '');
  if (creating)
    return (
      <JobDialog
        burrow={burrow}
        serverId={serverId}
        guests={guests}
        job={null}
        only={guest}
        onClose={onClose}
      />
    );
  const job = jobs.find((j) => j.id === chosen);
  return (
    <FormDialog
      title={t('jobs.addToPlanTitle', { name: guest.name })}
      description={t('jobs.addToPlanBody')}
      action={busy ? t('jobs.adding') : chosen === 'new' ? t('jobs.setUpNew') : t('jobs.addToJob')}
      busy={busy}
      disabled={!chosen}
      error={error ?? (q.error ? t('jobs.plansUnreadable') : null)}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          if (chosen === 'new') return setCreating(true);
          const p = job ? addToBackupJobParams(job, guest.id, guest.node) : null;
          if (!job || !p) return;
          setError(null);
          const out = await send({
            op: 'backupjob.update',
            params: p,
            ...(job.digest ? { digest: job.digest } : {}),
            name: backupJobName(job),
            done: liveT('srv.nameIsInJobNow', { name: guest.name, job: backupJobName(job) }),
          });
          if (out.ok) onClose();
          else setError(out.message);
        })()
      }
    >
      <div className={wb.wbChoices} role="radiogroup" aria-label={t('jobs.backupJob')}>
        {jobs.map((j) => {
          const ok = !!addToBackupJobParams(j, guest.id, guest.node);
          return (
            <label key={j.id} className={styles.check} aria-disabled={!ok || undefined}>
              <input
                type="radio"
                name="wb-job"
                value={j.id}
                checked={chosen === j.id}
                disabled={!ok}
                onChange={() => setPick(j.id)}
              />
              <span className={wb.wbChoice}>
                <b>{backupJobName(j)}</b>
                <small>
                  {ok
                    ? liveT('srv.coversToStorageValue', {
                        covers: backupJobCovers(j, nameOf),
                        storage: j.storage,
                        value: j.enabled ? '' : liveT('srv.paused2'),
                      })
                    : j.selection === 'pool'
                      ? liveT('srv.backsUpThePoolValueAdd', { value: j.pool ?? '', name: guest.name })
                      : liveT('srv.runsOnNodeOnly', { node: String(j.node) })}
                </small>
              </span>
            </label>
          );
        })}
        <label className={styles.check}>
          <input
            type="radio"
            name="wb-job"
            value="new"
            checked={chosen === 'new'}
            onChange={() => setPick('new')}
          />
          <span className={wb.wbChoice}>
            <b>{t('jobs.newFor', { name: guest.name })}</b>
            <small>{t('jobs.ownSchedule')}</small>
          </span>
        </label>
      </div>
    </FormDialog>
  );
}
