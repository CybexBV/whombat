/**
 * What changes a libvirt VM as a whole (Whombat incus-unraid.md IU-13; AP-1653, AP-1654): Back up now (libvirt's own
 * backup job, running or stopped, into the backups folder with the VM's XML), Restore a backup as a new VM (a new
 * UUID and new MAC addresses), Delete a backup, Clone (stopped; disks copied), Rename (stopped) and Delete (stopped;
 * type its name; its disks and UEFI settings too, ticked by default). Each says in plain words what happens; the long
 * ones start a task the tracker follows (`tasks/HostTasks.tsx`).
 */
import {
  formatBytesBinary,
  formatDayTime,
  libvirtBackupTime,
  libvirtNameError,
  restoredName,
  storageWord,
} from '@whombat/client/hosts';
import type { HostBackupVolume, HostGuest } from '@whombat/core/domain';
import { useState } from 'react';
import { liveT } from '../../../i18n/live';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import { Check, FormDialog, SelectField, TextField } from '../manage/fields';
import { useLibvirtChoices, useLibvirtManage } from './useLibvirt';

export type LvGuestRef = Pick<HostGuest, 'id' | 'name' | 'state'>;

interface Base {
  burrow: string;
  serverId: string;
  guest: LvGuestRef;
  onClose: () => void;
}

/** The change started (its task's id), or was done at once (null). */
type Started = (taskId: string | null, newId?: string) => void;

/** “Oct 16, 02:00” for a backup. */
export function lvBackupWhen(b: HostBackupVolume, timeZone?: string): string {
  const t = libvirtBackupTime(b);
  return t != null ? formatDayTime(t, timeZone, currentLocale()) : b.volume;
}

/* Back up now ------------------------------------------------------------------------------------- */

export function LvBackupNowDialog({
  burrow,
  serverId,
  guest,
  backupsDir,
  onClose,
}: Base & { backupsDir?: string | null }) {
  const [compress, setCompress] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { send, busy } = useLibvirtManage(burrow, serverId);
  const stopped = guest.state === 'stopped';
  return (
    <FormDialog
      title={liveT('srv.backUpNameNow', { name: guest.name })}
      description={liveT('srv.valueItGoesToValue2With', {
        value: stopped ? liveT('srv.itsSwitchedOffSoItsDisks') : liveT('srv.libvirtBacksItUpWhileIt'),
        value2: backupsDir ? `${backupsDir}/${guest.name}` : liveT('srv.theBackupsFolder'),
      })}
      action={busy ? liveT('srv.starting') : liveT('srv.backUpNow')}
      busy={busy}
      error={error}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          const out = await send({
            op: 'backup.create',
            guestId: guest.id,
            params: compress ? { compress: true } : {},
            name: guest.name,
          });
          if (out.ok) onClose();
          else setError(out.message);
        })()
      }
    >
      <Check label={liveT('srv.compressItSmallerTakesLonger')} checked={compress} onChange={setCompress} />
    </FormDialog>
  );
}

/* Restore as a new VM ------------------------------------------------------------------------------ */

export function LvRestoreDialog({
  burrow,
  serverId,
  backup,
  taken,
  timeZone,
  onClose,
}: {
  burrow: string;
  serverId: string;
  backup: HostBackupVolume;
  /** Names already taken on the server. */
  taken: readonly string[];
  timeZone?: string;
  onClose: () => void;
}) {
  const { t } = useWebI18n();
  const choices = useLibvirtChoices(burrow, serverId);
  const source = (backup.guest ?? '').replace(/^libvirt:/, '');
  const [name, setName] = useState(() => restoredName(source || 'vm', taken));
  const [storage, setStorage] = useState('');
  const [start, setStart] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const { send, busy } = useLibvirtManage(burrow, serverId);
  const when = lvBackupWhen(backup, timeZone);
  const bad = libvirtNameError(name, taken, undefined, currentLocale());
  return (
    <FormDialog
      title={liveT('srv.restoreTheBackupOfWhen', { when })}
      description={liveT('srv.aNewVMIsMadeFrom', { source, source2: source, source3: source })}
      action={busy ? liveT('srv.starting') : liveT('srv.restoreAsANewVM')}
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
              guest: backup.guest ?? '',
              volume: backup.volume,
              name: name.trim(),
              ...(storage ? { storage } : {}),
              ...(start ? { start: true } : {}),
            },
            name: source,
            what: liveT('srv.restoreOfNameAs', { name: source, newName: name.trim() }),
          });
          if (out.ok) onClose();
          else {
            setFields(out.fields);
            setError(Object.keys(out.fields).length ? null : out.message);
          }
        })()
      }
    >
      <TextField
        label={t('lv.newVmName')}
        mono
        value={name}
        autoFocus
        error={bad ?? fields.name}
        onChange={(e) => setName(e.target.value)}
      />
      <SelectField
        label={t('lv.disksOn')}
        options={[
          { value: '', label: t('incus.asInBackup') },
          ...(choices?.storages ?? []).map((s) => ({
            value: s.id,
            label: `${storageWord(s.id, currentLocale())}${s.availBytes != null ? liveT('srv.sizeFree', { size: formatBytesBinary(s.availBytes) }) : ''}`,
          })),
        ]}
        value={storage}
        error={fields.storage}
        onChange={(e) => setStorage(e.target.value)}
      />
      <Check label={t('guestDialogs.startAfterRestore')} checked={start} onChange={setStart} />
    </FormDialog>
  );
}

export function LvDeleteBackupDialog({
  burrow,
  serverId,
  backup,
  backupsDir,
  timeZone,
  onClose,
}: {
  burrow: string;
  serverId: string;
  backup: HostBackupVolume;
  backupsDir?: string | null;
  timeZone?: string;
  onClose: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const { send, busy } = useLibvirtManage(burrow, serverId);
  const when = lvBackupWhen(backup, timeZone);
  const vm = (backup.guest ?? '').replace(/^libvirt:/, '');
  return (
    <FormDialog
      title={liveT('srv.deleteVmSBackupOfWhen', { vm, when })}
      description={liveT('srv.itsRemovedFromValueForGood', {
        value: backupsDir ? `${backupsDir}/${vm}` : liveT('srv.theBackupsFolder'),
      })}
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
            params: { guest: backup.guest ?? '', volume: backup.volume },
            confirm: true,
            name: liveT('srv.theBackup'),
            done: liveT('srv.deletedVmsBackupOf', { vm, when }),
          });
          if (out.ok) onClose();
          else setError(out.message);
        })()
      }
    />
  );
}

/* Clone, rename, delete ---------------------------------------------------------------------------- */

/** The shared name check (`libvirtNameError`), quiet while the field is empty or still says `own`. */
const nameCheck = (name: string, taken: readonly string[], own?: string) => {
  const n = name.trim();
  return !n || n === own ? null : libvirtNameError(n, taken, undefined, currentLocale());
};

export function LvCloneDialog({
  burrow,
  serverId,
  guest,
  taken,
  onClose,
}: Base & { taken: readonly string[] }) {
  const { t } = useWebI18n();
  const choices = useLibvirtChoices(burrow, serverId);
  const [name, setName] = useState(`${guest.name}-copy`);
  const [storage, setStorage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const { send, busy } = useLibvirtManage(burrow, serverId);
  const running = guest.state !== 'stopped';
  const bad = nameCheck(name, taken);
  return (
    <FormDialog
      title={liveT('srv.cloneName', { name: guest.name })}
      description={liveT('srv.aFullCopyWithItsOwn')}
      action={busy ? liveT('srv.starting') : liveT('srv.clone')}
      busy={busy}
      disabled={running || !name.trim() || !!bad}
      error={error ?? (running ? liveT('srv.shutNameDownFirstLibvirtCopies', { name: guest.name }) : null)}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          setFields({});
          const out = await send({
            op: 'guest.clone',
            guestId: guest.id,
            params: { name: name.trim(), ...(storage ? { storage } : {}) },
            name: guest.name,
          });
          if (out.ok) onClose();
          else {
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
        disabled={running}
        error={bad ?? fields.name}
        onChange={(e) => setName(e.target.value)}
      />
      <SelectField
        label={t('lv.disksOn')}
        options={[
          { value: '', label: t('incus.sameAsOriginal') },
          ...(choices?.storages ?? []).map((s) => ({
            value: s.id,
            label: `${storageWord(s.id, currentLocale())}${s.availBytes != null ? liveT('srv.sizeFree', { size: formatBytesBinary(s.availBytes) }) : ''}`,
          })),
        ]}
        value={storage}
        disabled={running}
        error={fields.storage}
        onChange={(e) => setStorage(e.target.value)}
      />
    </FormDialog>
  );
}

export function LvRenameDialog({
  burrow,
  serverId,
  guest,
  taken,
  onClose,
  onRenamed,
}: Base & { taken: readonly string[]; onRenamed: (newId: string) => void }) {
  const { t } = useWebI18n();
  const [name, setName] = useState(guest.name);
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const { send, busy } = useLibvirtManage(burrow, serverId);
  const running = guest.state !== 'stopped';
  const bad = nameCheck(name, taken, guest.name);
  return (
    <FormDialog
      title={liveT('srv.renameName', { name: guest.name })}
      description={liveT('srv.itsDisksBackupsAndSnapshotsStay')}
      action={busy ? liveT('srv.renaming') : liveT('srv.rename')}
      busy={busy}
      disabled={running || !name.trim() || name.trim() === guest.name || !!bad}
      error={error ?? (running ? liveT('srv.shutNameDownFirstLibvirtRenames', { name: guest.name }) : null)}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          setFields({});
          const next = name.trim();
          const out = await send({
            op: 'guest.rename',
            guestId: guest.id,
            params: { name: next },
            name: guest.name,
            done: `${guest.name} is ${next} now.`,
          });
          if (out.ok) {
            onRenamed(out.result.newId ?? `libvirt:${next}`);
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
        disabled={running}
        error={bad ?? fields.name}
        onChange={(e) => setName(e.target.value)}
      />
    </FormDialog>
  );
}

export function LvDeleteDialog({
  burrow,
  serverId,
  guest,
  disks,
  onClose,
  onStarted,
}: Base & { disks: readonly string[]; onStarted?: Started }) {
  const { t } = useWebI18n();
  const [typed, setTyped] = useState('');
  const [purge, setPurge] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { send, busy } = useLibvirtManage(burrow, serverId);
  const running = guest.state !== 'stopped';
  return (
    <FormDialog
      title={liveT('srv.deleteName', { name: guest.name })}
      description={liveT('srv.nameIsRemovedFromServerIdValue', {
        name: guest.name,
        serverId,
        value: purge
          ? liveT('srv.withItsDisksValueAndIts', { value: disks.length ? ` (${disks.join(', ')})` : '' })
          : liveT('srv.itsDisksStayWhereTheyAre'),
      })}
      action={busy ? liveT('srv.deleting') : liveT('srv.deleteName2', { name: guest.name })}
      serious
      busy={busy}
      disabled={typed.trim() !== guest.name || running}
      error={error ?? (running ? liveT('srv.nameRunningShutDownFirst', { name: guest.name }) : null)}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          const out = await send({
            op: 'guest.delete',
            guestId: guest.id,
            params: { purge },
            confirm: true,
            confirmName: guest.name,
            name: guest.name,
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
        disabled={running}
        onChange={(e) => setTyped(e.target.value)}
      />
      <Check label={t('lv.alsoDeleteDisks')} checked={purge} disabled={running} onChange={setPurge} />
    </FormDialog>
  );
}
