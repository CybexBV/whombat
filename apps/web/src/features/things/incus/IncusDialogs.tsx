/**
 * What changes an Incus instance as a whole (Whombat incus-unraid.md IU-04, IU-06, IU-07; AP-1569…AP-1572): Back up now
 * (a name, how long Incus keeps it, with or without its snapshots, optimized for the pool, compression), Restore a
 * backup (always as a new instance), delete a backup, Copy (to a project and a pool, with or without its snapshots),
 * Rename and Move (to another pool or project; both only while it's stopped), Make an image (from it stopped, or from a
 * snapshot) and Delete (type its name). Each says in plain words what happens; the long ones are Incus operations the
 * task tracker follows (toast with Show progress), and `onStarted` gets the task to act when it ends.
 */
import {
  backupNameError,
  formatBytesBinary,
  formatDayTime,
  incusBackupName,
  incusBackupParams,
  incusDoneText,
  incusNameError,
  incusObjectNameError,
  incusProjects,
  incusRef,
  incusTaskWhat,
} from '@whombat/client/hosts';
import { useHostManageRead } from '@whombat/client/hosts/react';
import type { HostBackupVolume, HostChoices, HostGuest } from '@whombat/core/domain';
import { useState } from 'react';
import { HOST_OPTIONS } from '../../../i18n/clientWords';
import { liveT } from '../../../i18n/live';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import { Check, FormDialog, SelectField, TextField } from '../manage/fields';
import { useManage } from '../manage/useManage';
import styles from '../Things.module.css';

export type IncusGuestRef = Pick<HostGuest, 'id' | 'name' | 'kind' | 'state' | 'self'>;

interface Base {
  burrow: string;
  serverId: string;
  guest: IncusGuestRef;
  onClose: () => void;
}

/** The change started (its task and the instance's new id), or was done at once (null task). */
export type IncusStarted = (taskId: string | null, newId?: string) => void;

/** The Incus host's pools, networks, profiles, images and projects (`choices`, of a project). */
export function useIncusChoices(burrow: string, serverId: string, project?: string): HostChoices | undefined {
  const r = useHostManageRead({
    params: { burrow, serverId },
    query: { op: 'choices', platform: 'incus', ...(project && project !== 'default' ? { project } : {}) },
  });
  return r.data?.op === 'choices' ? r.data.choices : undefined;
}

const poolLabel = (s: HostChoices['storages'][number]) =>
  [s.id, s.type, s.availBytes != null ? `${formatBytesBinary(s.availBytes)} free` : '']
    .filter(Boolean)
    .join(' · ');

/** “Oct 16, 03:00” for a backup's dialogs. */
export function incusBackupWhen(b: HostBackupVolume, timeZone?: string): string {
  return b.created ? formatDayTime(Date.parse(b.created), timeZone, currentLocale()) : b.volume;
}

/* Back up now ------------------------------------------------------------------------------------------- */

export function IncusBackupDialog({ burrow, serverId, guest, onClose }: Base) {
  const { t } = useWebI18n();
  const [name, setName] = useState(() => incusBackupName(Date.now()));
  const [days, setDays] = useState('7');
  const [snapshots, setSnapshots] = useState(true);
  const [optimized, setOptimized] = useState(false);
  const [compression, setCompression] = useState('zstd');
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const { send, busy } = useManage(burrow, serverId);
  const bad = backupNameError(name, currentLocale());
  return (
    <FormDialog
      title={liveT('srv.backUpNameNow', { name: guest.name })}
      description={liveT('srv.incusMakesTheBackupOnThe')}
      action={busy ? liveT('srv.starting') : liveT('srv.backUpNow')}
      busy={busy}
      disabled={!!bad}
      error={error}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          setFields({});
          const out = await send({
            op: 'backup.create',
            guestId: guest.id,
            params: incusBackupParams({
              name,
              days: Number(days),
              instanceOnly: !snapshots,
              optimized,
              compression,
              now: Date.now(),
            }),
            name: guest.name,
            what: incusTaskWhat('backup.create', guest.name, currentLocale()),
          });
          if (out.ok) onClose();
          else {
            setFields(out.fields);
            setError(Object.keys(out.fields).length ? null : out.message);
          }
        })()
      }
    >
      <div className={styles.formRow}>
        <TextField
          label={liveT('srv.name')}
          mono
          value={name}
          error={bad ?? fields.name}
          onChange={(e) => setName(e.target.value)}
        />
        <SelectField
          label={t('incus.keepFor')}
          options={HOST_OPTIONS.backupKeepDays}
          value={days}
          error={fields.expiresAt ?? fields.expires_at}
          onChange={(e) => setDays(e.target.value)}
        />
      </div>
      <SelectField
        label={liveT('srv.compression')}
        options={HOST_OPTIONS.backupCompression}
        value={compression}
        onChange={(e) => setCompression(e.target.value)}
      />
      <Check label={t('incus.includeSnapshots')} checked={snapshots} onChange={setSnapshots} />
      <Check
        label={t('incus.optimized')}
        hint={liveT('srv.fasterButItOnlyRestoresTo')}
        checked={optimized}
        onChange={setOptimized}
      />
    </FormDialog>
  );
}

/* Restore and delete a backup ------------------------------------------------------------------------------ */

export function IncusRestoreDialog({
  burrow,
  serverId,
  guest,
  backup,
  timeZone,
  onClose,
  onStarted,
}: Base & { backup: HostBackupVolume; timeZone?: string; onStarted?: IncusStarted }) {
  const { t } = useWebI18n();
  const choices = useIncusChoices(burrow, serverId, incusRef(guest.id).project);
  const [name, setName] = useState(`${guest.name}-restored`);
  const [pool, setPool] = useState('');
  const [start, setStart] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const { send, busy } = useManage(burrow, serverId);
  const bad = incusNameError(name, currentLocale());
  const when = incusBackupWhen(backup, timeZone);
  return (
    <FormDialog
      title={liveT('srv.restoreTheBackupOfWhen', { when })}
      description={liveT('srv.incusRestoresItAsANew', { name: guest.name })}
      action={busy ? liveT('srv.starting') : liveT('srv.restore')}
      busy={busy}
      disabled={!!bad}
      error={error}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          setFields({});
          const out = await send({
            op: 'backup.restore',
            params: {
              platform: 'incus',
              guest: guest.id,
              volume: backup.volume,
              name: name.trim(),
              ...(pool ? { storage: pool } : {}),
              ...(start ? { start: true } : {}),
            },
            confirm: true,
            name: name.trim(),
            what: liveT('srv.restoreOfNameAs', { name: guest.name, newName: name.trim() }),
          });
          if (out.ok) {
            onStarted?.(out.result.task?.id ?? null, out.result.newId);
            onClose();
          } else {
            setFields(out.fields);
            setError(Object.keys(out.fields).length ? null : out.message);
          }
        })()
      }
    >
      <TextField
        label={t('incus.newInstanceName')}
        mono
        value={name}
        autoFocus
        error={bad ?? fields.name}
        onChange={(e) => setName(e.target.value)}
      />
      <SelectField
        label={t('incus.storagePool')}
        options={[
          { value: '', label: t('incus.asInBackup') },
          ...(choices?.storages ?? []).map((s) => ({ value: s.id, label: poolLabel(s) })),
        ]}
        value={pool}
        error={fields.storage}
        onChange={(e) => setPool(e.target.value)}
      />
      <Check label={t('incus.startOnceRestored')} checked={start} onChange={setStart} />
    </FormDialog>
  );
}

export function IncusDeleteBackupDialog({
  burrow,
  serverId,
  guest,
  backup,
  timeZone,
  onClose,
}: Base & { backup: HostBackupVolume; timeZone?: string }) {
  const [error, setError] = useState<string | null>(null);
  const { send, busy } = useManage(burrow, serverId);
  const when = incusBackupWhen(backup, timeZone);
  return (
    <FormDialog
      title={liveT('srv.deleteTheBackupOfWhen', { when })}
      description={liveT('srv.volumeOfNameIsRemovedFrom', { volume: backup.volume, name: guest.name })}
      action={busy ? liveT('srv.deleting') : liveT('srv.deleteBackup')}
      serious
      busy={busy}
      error={error}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          const out = await send({
            op: 'backup.delete',
            params: { platform: 'incus', guest: guest.id, volume: backup.volume },
            confirm: true,
            name: liveT('srv.theBackup'),
            done: incusDoneText('backup.delete', '', currentLocale()),
            what: liveT('srv.deletingBackupOf', { when }),
          });
          if (out.ok) onClose();
          else setError(out.message);
        })()
      }
    />
  );
}

/* Copy ------------------------------------------------------------------------------------------------ */

export function IncusCopyDialog({
  burrow,
  serverId,
  guest,
  onClose,
  onStarted,
}: Base & { onStarted?: IncusStarted }) {
  const { t } = useWebI18n();
  const from = incusRef(guest.id).project;
  const [project, setProject] = useState(from);
  const choices = useIncusChoices(burrow, serverId, project);
  const [name, setName] = useState(`${guest.name}-copy`);
  const [pool, setPool] = useState('');
  const [snapshots, setSnapshots] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const { send, busy } = useManage(burrow, serverId);
  const bad = incusNameError(name, currentLocale());
  const projects = incusProjects(choices);
  return (
    <FormDialog
      title={liveT('srv.copyName', { name: guest.name })}
      description={guest.state === 'stopped' ? liveT('srv.aCopyWithItsOwnDisk') : liveT('srv.aCopyOfItAsIt')}
      action={busy ? liveT('srv.starting') : liveT('srv.copy')}
      busy={busy}
      disabled={!!bad}
      error={error}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          setFields({});
          const out = await send({
            op: 'guest.clone',
            guestId: guest.id,
            params: {
              name: name.trim(),
              ...(pool ? { storage: pool } : {}),
              ...(project !== from ? { project } : {}),
              instanceOnly: !snapshots,
            },
            name: guest.name,
            what: incusTaskWhat('guest.clone', guest.name, currentLocale()),
          });
          if (out.ok) {
            onStarted?.(out.result.task?.id ?? null, out.result.newId);
            onClose();
          } else {
            setFields(out.fields);
            setError(Object.keys(out.fields).length ? null : out.message);
          }
        })()
      }
    >
      <TextField
        label={liveT('srv.name')}
        mono
        value={name}
        autoFocus
        error={bad ?? fields.name}
        onChange={(e) => setName(e.target.value)}
      />
      <div className={styles.formRow}>
        <SelectField
          label={liveT('srv.project')}
          options={projects.map((p) => ({ value: p, label: p }))}
          value={project}
          error={fields.project}
          onChange={(e) => setProject(e.target.value)}
        />
        <SelectField
          label={t('incus.storagePool')}
          options={[
            { value: '', label: t('incus.sameAsOriginal') },
            ...(choices?.storages ?? []).map((s) => ({ value: s.id, label: poolLabel(s) })),
          ]}
          value={pool}
          error={fields.storage}
          onChange={(e) => setPool(e.target.value)}
        />
      </div>
      <Check label={t('incus.copySnapshots')} checked={snapshots} onChange={setSnapshots} />
    </FormDialog>
  );
}

/* Rename and move --------------------------------------------------------------------------------------- */

const stopFirst = (g: IncusGuestRef, verb: 'renames' | 'moves') =>
  g.state !== 'stopped'
    ? liveT(verb === 'renames' ? 'srv.stopFirstRenames' : 'srv.stopFirstMoves', { name: g.name })
    : null;

export function IncusRenameDialog({
  burrow,
  serverId,
  guest,
  onClose,
  onStarted,
}: Base & { onStarted?: IncusStarted }) {
  const { t } = useWebI18n();
  const [name, setName] = useState(guest.name);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const { send, busy } = useManage(burrow, serverId);
  const running = stopFirst(guest, 'renames');
  const bad = incusNameError(name, currentLocale());
  const same = name.trim() === guest.name;
  return (
    <FormDialog
      title={liveT('srv.renameName', { name: guest.name })}
      description={liveT('srv.itsDisksSnapshotsAndBackupsKeep')}
      action={busy ? liveT('srv.starting') : liveT('srv.rename')}
      busy={busy}
      disabled={!!running || !!bad || same}
      error={error ?? running}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          setFields({});
          const out = await send({
            op: 'guest.rename',
            guestId: guest.id,
            params: { name: name.trim() },
            name: guest.name,
            what: incusTaskWhat('guest.rename', guest.name, currentLocale()),
            done: incusDoneText('guest.rename', name.trim(), currentLocale()),
          });
          if (out.ok) {
            onStarted?.(out.result.task?.id ?? null, out.result.newId);
            onClose();
          } else {
            setFields(out.fields);
            setError(Object.keys(out.fields).length ? null : out.message);
          }
        })()
      }
    >
      <TextField
        label={t('lv.newName')}
        mono
        value={name}
        autoFocus
        disabled={!!running}
        error={same ? null : (bad ?? fields.name)}
        onChange={(e) => setName(e.target.value)}
      />
    </FormDialog>
  );
}

export function IncusMoveDialog({
  burrow,
  serverId,
  guest,
  pool: currentPool,
  onClose,
  onStarted,
}: Base & { pool?: string; onStarted?: IncusStarted }) {
  const { t } = useWebI18n();
  const from = incusRef(guest.id).project;
  const [project, setProject] = useState(from);
  const choices = useIncusChoices(burrow, serverId, project);
  const [pool, setPool] = useState(currentPool ?? '');
  const [error, setError] = useState<string | null>(null);
  const { send, busy } = useManage(burrow, serverId);
  const running = stopFirst(guest, 'moves');
  const changed = (pool && pool !== currentPool) || project !== from;
  const projects = incusProjects(choices);
  return (
    <FormDialog
      title={liveT('srv.moveName', { name: guest.name })}
      description={liveT('srv.itsDiskAndSnapshotsMoveWith')}
      action={busy ? liveT('srv.starting') : liveT('srv.moveIt')}
      serious
      busy={busy}
      disabled={!!running || !changed}
      error={error ?? running}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          const out = await send({
            op: 'guest.move',
            guestId: guest.id,
            params: {
              ...(pool && pool !== currentPool ? { pool } : {}),
              ...(project !== from ? { project } : {}),
            },
            confirm: true,
            name: guest.name,
            what: incusTaskWhat('guest.move', guest.name, currentLocale()),
          });
          if (out.ok) {
            onStarted?.(out.result.task?.id ?? null, out.result.newId);
            onClose();
          } else setError(out.message);
        })()
      }
    >
      <div className={styles.formRow}>
        <SelectField
          label={t('incus.storagePool')}
          options={(choices?.storages ?? []).map((s) => ({
            value: s.id,
            label: s.id === currentPool ? liveT('srv.idWhereItIsNow', { id: s.id }) : poolLabel(s),
          }))}
          value={pool}
          disabled={!!running}
          onChange={(e) => setPool(e.target.value)}
        />
        <SelectField
          label={liveT('srv.project')}
          options={projects.map((p) => ({
            value: p,
            label: p === from ? liveT('srv.pWhereItIsNow', { p }) : p,
          }))}
          value={project}
          disabled={!!running}
          onChange={(e) => setProject(e.target.value)}
        />
      </div>
    </FormDialog>
  );
}

/* Make an image -------------------------------------------------------------------------------------------- */

export function IncusPublishDialog({ burrow, serverId, guest, onClose }: Base) {
  const { t } = useWebI18n();
  const snaps = useHostManageRead({
    params: { burrow, serverId },
    query: { op: 'snapshot.list', guestId: guest.id, platform: 'incus' },
  });
  const list = snaps.data?.op === 'snapshot.list' ? snaps.data.items.filter((s) => !s.current) : [];
  const stopped = guest.state === 'stopped';
  const [snapshot, setSnapshot] = useState('');
  const [alias, setAlias] = useState(`${guest.name}/${new Date().toISOString().slice(0, 10)}`);
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const { send, busy } = useManage(burrow, serverId);
  const from = snapshot || (stopped ? '' : (list[list.length - 1]?.name ?? ''));
  const blocked = !stopped && !from ? liveT('srv.stopNameFirstOrTakeA', { name: guest.name }) : null;
  const bad = alias.trim() ? incusObjectNameError(alias, { slash: true }, currentLocale()) : null;
  return (
    <FormDialog
      title={liveT('srv.makeAnImageOfName', { name: guest.name })}
      description={liveT('srv.newInstancesCanStartFromThe')}
      action={busy ? liveT('srv.starting') : liveT('srv.makeTheImage')}
      busy={busy}
      disabled={!!blocked || !!bad}
      error={error ?? blocked}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          setFields({});
          const out = await send({
            op: 'guest.publish',
            guestId: guest.id,
            params: {
              ...(alias.trim() ? { alias: alias.trim() } : {}),
              ...(description.trim() ? { description: description.trim() } : {}),
              ...(from ? { snapshot: from } : {}),
            },
            name: guest.name,
            what: incusTaskWhat('guest.publish', guest.name, currentLocale()),
          });
          if (out.ok) onClose();
          else {
            setFields(out.fields);
            setError(Object.keys(out.fields).length ? null : out.message);
          }
        })()
      }
    >
      <SelectField
        label={liveT('srv.from')}
        options={[
          ...(stopped ? [{ value: '', label: t('incus.asItIsNow', { name: guest.name }) }] : []),
          ...list.map((s) => ({ value: s.name, label: t('incus.theSnapshot', { name: s.name }) })),
          ...(!stopped && !list.length ? [{ value: '', label: t('incus.noSnapshot') }] : []),
        ]}
        value={from}
        disabled={!stopped && !list.length}
        onChange={(e) => setSnapshot(e.target.value)}
      />
      <TextField
        label={liveT('srv.nameAlias')}
        mono
        value={alias}
        error={bad ?? fields.alias}
        hint={t('incus.aliasHint')}
        onChange={(e) => setAlias(e.target.value)}
      />
      <TextField
        label={liveT('srv.description')}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
    </FormDialog>
  );
}

/* Delete ------------------------------------------------------------------------------------------------- */

export function IncusDeleteDialog({
  burrow,
  serverId,
  guest,
  protectedOn = false,
  onClose,
  onStarted,
}: Base & { protectedOn?: boolean; onStarted?: IncusStarted }) {
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { send, busy } = useManage(burrow, serverId);
  const running = guest.state !== 'stopped';
  const blocked = running
    ? liveT('srv.nameRunningStopFirst', { name: guest.name })
    : protectedOn
      ? liveT('srv.protectionIsOnForNameTurn', { name: guest.name })
      : null;
  return (
    <FormDialog
      title={liveT('srv.deleteName', { name: guest.name })}
      description={liveT('srv.nameItsDiskAndItsSnapshots', { name: guest.name, serverId })}
      action={busy ? liveT('srv.deleting') : liveT('srv.deleteName2', { name: guest.name })}
      serious
      busy={busy}
      disabled={typed.trim() !== guest.name || !!blocked}
      error={error ?? blocked}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          const out = await send({
            op: 'guest.delete',
            guestId: guest.id,
            confirm: true,
            confirmName: guest.name,
            name: guest.name,
            what: incusTaskWhat('guest.delete', guest.name, currentLocale()),
          });
          if (out.ok) {
            onStarted?.(out.result.task?.id ?? null);
            onClose();
          } else setError(out.message);
        })()
      }
    >
      <TextField
        label={liveT('srv.typeNameToConfirm', { name: guest.name })}
        mono
        value={typed}
        autoFocus
        disabled={!!blocked}
        onChange={(e) => setTyped(e.target.value)}
      />
    </FormDialog>
  );
}
