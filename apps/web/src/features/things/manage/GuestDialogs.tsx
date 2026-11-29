/**
 * What changes a guest as a whole (ported from Rackoon's `LifecycleDialogs` and `BackupDialogs`; PX-01): Back up now
 * (storage, how, compression unless it's a Proxmox Backup Server, notes, protected), Restore a backup (over this guest
 * or as a new one, to a storage, new MAC addresses, start after), the backup's notes and Delete, Clone (full, or linked
 * from a template, to a storage), Convert to template, Move to another node (ONE-12: always asked) and Delete (type
 * its name, also out of backup jobs, replication and HA). Each says in plain words what happens; most start a task,
 * which the task tracker follows (`tasks/HostTasks.tsx`): `onStarted` gets its id to act when it ends.
 */
import { formatBytesBinary, formatDayTime, formatRelativeDay, storagesFor } from '@whombat/client/hosts';
import { useHostManageRead } from '@whombat/client/hosts/react';
import type { HostBackupVolume, HostChoices, HostGuest } from '@whombat/core/domain';
import { useState } from 'react';
import { SegmentedControl } from '../../../components/SegmentedControl';
import { liveT, liveText } from '../../../i18n/live';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import styles from '../Things.module.css';
import { Check, FormDialog, SelectField, TextField } from './fields';
import { useManage } from './useManage';

export type GuestRef = Pick<HostGuest, 'id' | 'name' | 'kind' | 'state' | 'vmid'>;

interface Base {
  burrow: string;
  serverId: string;
  guest: GuestRef;
  onClose: () => void;
}

/** The change started (its task's id), or was done at once (null). */
type Started = (taskId: string | null) => void;

function useChoices(burrow: string, serverId: string) {
  const r = useHostManageRead({ params: { burrow, serverId }, query: { op: 'choices', platform: 'pve' } });
  return r.data?.op === 'choices' ? r.data.choices : undefined;
}

type Store = HostChoices['storages'][number];

/** “pbs · Proxmox Backup Server · 2.7 TiB free”. */
export function storageLabel(s: Store): string {
  return [
    s.id,
    // i18n-ignore: a product's name
    s.type === 'pbs' ? 'Proxmox Backup Server' : s.type,
    s.availBytes != null ? liveT('lv.storageFree', { size: formatBytesBinary(s.availBytes) }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

const idError = (v: string) =>
  v.trim() && !(/^\d+$/.test(v.trim()) && Number(v) >= 100 && Number(v) <= 999_999_999)
    ? liveT('srv.useANumberFrom100')
    : null;

/** When a backup was made, for its dialogs (“Oct 16, 02:00”). */
export function backupWhen(b: HostBackupVolume, timeZone?: string): string {
  return b.created
    ? formatDayTime(Date.parse(b.created), timeZone, currentLocale())
    : (b.volume.split('/').pop() ?? b.volume);
}

/* Back up now --------------------------------------------------------------------------------------- */

const MODES = [
  liveText({ label: 'jobs.modeSnapshot', hint: 'guestDialogs.snapshotHint' }, { value: 'snapshot' as const }),
  liveText({ label: 'jobs.modeSuspend', hint: 'guestDialogs.suspendHint' }, { value: 'suspend' as const }),
  liveText({ label: 'jobs.modeStop', hint: 'guestDialogs.stopHint' }, { value: 'stop' as const }),
] as const;
type Mode = (typeof MODES)[number]['value'];

const COMPRESS = [
  {
    value: 'zstd',
    get label() {
      return liveT('srv.zstdFastAndSmall');
    },
  },
  {
    value: 'lzo',
    get label() {
      return liveT('srv.lzoFastest');
    },
  },
  {
    value: 'gzip',
    get label() {
      return liveT('srv.gzipSmallestSlow');
    },
  },
  {
    value: 'none',
    get label() {
      return liveT('srv.none');
    },
  },
] as const;
type Compress = (typeof COMPRESS)[number]['value'];

export function BackupNowDialog({ burrow, serverId, guest, onClose }: Base) {
  const { t } = useWebI18n();
  const choices = useChoices(burrow, serverId);
  const stores = storagesFor(choices, 'backup');
  const [storage, setStorage] = useState('');
  const [mode, setMode] = useState<Mode>('snapshot');
  const [compress, setCompress] = useState<Compress>('zstd');
  const [notes, setNotes] = useState('{{guestname}}');
  const [keep, setKeep] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { send, busy } = useManage(burrow, serverId);
  // A Proxmox Backup Server first (it dedups and verifies), else the first storage for backups.
  const target = storage || (stores.find((s) => s.type === 'pbs') ?? stores[0])?.id || '';
  const pbs = stores.find((s) => s.id === target)?.type === 'pbs';
  return (
    <FormDialog
      title={liveT('srv.backUpNameNow', { name: guest.name })}
      description={liveT('srv.theBackupRunsOnTheServer')}
      action={busy ? liveT('srv.starting') : liveT('srv.backUpNow')}
      busy={busy}
      disabled={!target}
      error={error ?? (choices && !stores.length ? liveT('srv.thisServerHasNoStorageFor') : null)}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          const out = await send({
            op: 'backup.create',
            guestId: guest.id,
            params: {
              storage: target,
              mode,
              ...(pbs ? {} : { compress }),
              ...(notes.trim() ? { notes: notes.trim() } : {}),
              ...(keep ? { protected: true } : {}),
            },
            name: guest.name,
          });
          if (out.ok) onClose();
          else setError(out.message);
        })()
      }
    >
      <SelectField
        label={t('guestDialogs.saveOn')}
        options={stores.map((s) => ({ value: s.id, label: storageLabel(s) }))}
        value={target}
        onChange={(e) => setStorage(e.target.value)}
      />
      <div className={styles.field}>
        <span>{liveT('srv.how')}</span>
        <SegmentedControl
          options={MODES.map((m) => ({ value: m.value, label: m.label }))}
          value={mode}
          onChange={setMode}
          label={liveT('srv.how')}
          variant="soft"
        />
        <small>{MODES.find((m) => m.value === mode)?.hint}</small>
      </div>
      {pbs ? null : (
        <SelectField
          label={liveT('srv.compression')}
          options={COMPRESS}
          value={compress}
          onChange={(e) => setCompress(e.target.value as Compress)}
        />
      )}
      <TextField
        label={liveT('srv.notes')}
        value={notes}
        maxLength={1024}
        hint={liveT('srv.shownWithTheBackupGuestnameVmid')}
        onChange={(e) => setNotes(e.target.value)}
      />
      <Check label={liveT('srv.protectItPruningAndDeletingLeave')} checked={keep} onChange={setKeep} />
    </FormDialog>
  );
}

/* Restore ------------------------------------------------------------------------------------------- */

export function RestoreDialog({
  burrow,
  serverId,
  guest,
  backup,
  newOnly = false,
  timeZone,
  onClose,
}: Base & {
  backup: HostBackupVolume;
  /** The guest is gone: only as a new one. */
  newOnly?: boolean;
  timeZone?: string;
}) {
  const { t } = useWebI18n();
  const choices = useChoices(burrow, serverId);
  const disks = storagesFor(choices, guest.kind === 'vm' ? 'images' : 'rootdir');
  const [mode, setMode] = useState<'new' | 'over'>('new');
  const [newId, setNewId] = useState('');
  const [storage, setStorage] = useState('');
  const [unique, setUnique] = useState(true);
  const [start, setStart] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { send, busy } = useManage(burrow, serverId);
  const when = backupWhen(backup, timeZone);
  const over = mode === 'over';
  const running = guest.state !== 'stopped';
  const bad = over ? null : idError(newId);
  return (
    <FormDialog
      title={liveT('srv.restoreTheBackupOfWhen', { when })}
      description={
        over
          ? liveT('srv.nameSDisksAndSettingsAre', { name: guest.name, when })
          : liveT('srv.aNewGuestIsMadeFrom', { name: guest.name, name2: guest.name })
      }
      action={
        busy
          ? liveT('srv.starting')
          : over
            ? liveT('srv.replaceName', { name: guest.name })
            : liveT('srv.restoreAsANewGuest')
      }
      serious={over}
      busy={busy}
      disabled={(over && running) || !!bad}
      error={
        error ?? (over && running ? liveT('srv.runningRestoreReplacesDisks', { name: guest.name }) : null)
      }
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          const out = await send({
            op: 'backup.restore',
            // PX-08: an over-restore names its guest on the request too.
            ...(over ? { guestId: guest.id } : {}),
            params: {
              platform: 'pve',
              volume: backup.volume,
              ...(over ? { guest: guest.id } : { ...(newId.trim() ? { newId: Number(newId) } : {}), unique }),
              ...(storage ? { storage } : {}),
              ...(start ? { start: true } : {}),
            },
            ...(over ? { confirm: true } : {}),
            name: guest.name,
            what: over
              ? liveT('srv.restoreOfName', { name: guest.name })
              : liveT('srv.restoreOfNameAsNew', { name: guest.name }),
          });
          if (out.ok) onClose();
          else setError(out.message);
        })()
      }
    >
      {newOnly ? null : (
        <SegmentedControl
          options={[
            { value: 'new', label: t('guestDialogs.asNewGuest') },
            { value: 'over', label: t('guestDialogs.over', { name: guest.name }) },
          ]}
          value={mode}
          onChange={setMode}
          label={liveT('srv.restore')}
          variant="soft"
        />
      )}
      {over ? null : (
        <TextField
          label={t('guestDialogs.newId')}
          mono
          inputMode="numeric"
          value={newId}
          placeholder={choices?.nextId ? String(choices.nextId) : liveT('srv.nextFree')}
          error={bad}
          onChange={(e) => setNewId(e.target.value)}
        />
      )}
      <SelectField
        label={t('guestDialogs.toStorage')}
        options={[
          { value: '', label: t('incus.asInBackup') },
          ...disks.map((s) => ({ value: s.id, label: storageLabel(s) })),
        ]}
        value={storage}
        onChange={(e) => setStorage(e.target.value)}
      />
      {over ? null : (
        <Check label={liveT('srv.newMACAddressesSoItCan')} checked={unique} onChange={setUnique} />
      )}
      <Check label={t('guestDialogs.startAfterRestore')} checked={start} onChange={setStart} />
    </FormDialog>
  );
}

/* A backup's notes and Delete ---------------------------------------------------------------------- */

export function BackupNotesDialog({
  burrow,
  serverId,
  backup,
  timeZone,
  onClose,
}: {
  burrow: string;
  serverId: string;
  backup: HostBackupVolume;
  timeZone?: string;
  onClose: () => void;
}) {
  const [notes, setNotes] = useState(backup.notes ?? '');
  const [error, setError] = useState<string | null>(null);
  const { send, busy } = useManage(burrow, serverId);
  return (
    <FormDialog
      title={liveT('srv.notesOfTheBackupOfBackupWhen', { backupWhen: backupWhen(backup, timeZone) })}
      action={busy ? liveT('srv.saving') : liveT('srv.save')}
      busy={busy}
      disabled={notes.trim() === (backup.notes ?? '').trim()}
      error={error}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          const out = await send({
            op: 'backup.update',
            params: { platform: 'pve', volume: backup.volume, notes: notes.trim() },
            name: liveT('srv.theBackup'),
          });
          if (out.ok) onClose();
          else setError(out.message);
        })()
      }
    >
      <TextField
        label={liveT('srv.notes')}
        value={notes}
        maxLength={1024}
        autoFocus
        onChange={(e) => setNotes(e.target.value)}
      />
    </FormDialog>
  );
}

export function DeleteBackupDialog({
  burrow,
  serverId,
  backup,
  timeZone,
  onClose,
}: {
  burrow: string;
  serverId: string;
  backup: HostBackupVolume;
  timeZone?: string;
  onClose: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const { send, busy } = useManage(burrow, serverId);
  const when = backupWhen(backup, timeZone);
  return (
    <FormDialog
      title={liveT('srv.deleteTheBackupOfWhen', { when })}
      description={
        backup.protected
          ? liveT('srv.itsProtectedSoProxmoxKeepsIt')
          : liveT('srv.itsRemovedFromStorageForGood', { storage: backup.storage })
      }
      action={busy ? liveT('srv.deleting') : liveT('srv.deleteBackup')}
      serious
      busy={busy}
      disabled={!!backup.protected}
      error={error}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          const out = await send({
            op: 'backup.delete',
            params: { platform: 'pve', volume: backup.volume },
            confirm: true,
            name: liveT('srv.theBackup'),
            what: liveT('srv.deletingBackupOf', { when }),
          });
          if (out.ok) onClose();
          else setError(out.message);
        })()
      }
    />
  );
}

/* Clone --------------------------------------------------------------------------------------------- */

export function CloneDialog({
  burrow,
  serverId,
  guest,
  template = false,
  onClose,
  onStarted,
}: Base & { template?: boolean; onStarted?: Started }) {
  const { t } = useWebI18n();
  const choices = useChoices(burrow, serverId);
  const disks = storagesFor(choices, guest.kind === 'vm' ? 'images' : 'rootdir');
  const [name, setName] = useState(`${guest.name}-${template ? 'new' : 'copy'}`);
  const [newId, setNewId] = useState('');
  const [full, setFull] = useState(!template);
  const [storage, setStorage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const { send, busy } = useManage(burrow, serverId);
  const nameBad =
    /^[a-zA-Z0-9]([a-zA-Z0-9.-]{0,61}[a-zA-Z0-9])?$/.test(name.trim()) || !name.trim()
      ? null
      : liveT('srv.lettersDigitsDotsAndDashes');
  const bad = idError(newId);
  return (
    <FormDialog
      title={liveT('srv.cloneName', { name: guest.name })}
      description={template ? liveT('srv.aLinkedCloneSharesTheTemplates') : liveT('srv.aFullCopyWithItsOwn2')}
      action={busy ? liveT('srv.starting') : liveT('srv.clone')}
      busy={busy}
      disabled={!name.trim() || !!nameBad || !!bad}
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
              ...(newId.trim() ? { newId: Number(newId) } : {}),
              name: name.trim(),
              full,
              ...(full && storage ? { storage } : {}),
            },
            name: guest.name,
          });
          if (out.ok) {
            onStarted?.(out.result.task?.id ?? null);
            onClose();
          } else {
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
          autoFocus
          error={nameBad ?? fields.name}
          onChange={(e) => setName(e.target.value)}
        />
        <TextField
          label="ID"
          mono
          inputMode="numeric"
          value={newId}
          placeholder={choices?.nextId ? String(choices.nextId) : liveT('srv.nextFree')}
          error={bad ?? fields.new_id ?? fields.newId}
          onChange={(e) => setNewId(e.target.value)}
        />
      </div>
      {template ? (
        <SegmentedControl
          options={[
            { value: 'linked', label: t('guestDialogs.linkedClone') },
            { value: 'full', label: t('guestDialogs.fullClone') },
          ]}
          value={full ? 'full' : 'linked'}
          onChange={(v) => setFull(v === 'full')}
          label={t('guestDialogs.cloneMode')}
          variant="soft"
        />
      ) : null}
      {full ? (
        <SelectField
          label={t('guestDialogs.toStorage')}
          options={[
            { value: '', label: t('incus.sameAsOriginal') },
            ...disks.map((s) => ({ value: s.id, label: storageLabel(s) })),
          ]}
          value={storage}
          error={fields.storage}
          onChange={(e) => setStorage(e.target.value)}
        />
      ) : null}
    </FormDialog>
  );
}

/* Convert to template ------------------------------------------------------------------------------ */

export function TemplateDialog({
  burrow,
  serverId,
  guest,
  onClose,
  onStarted,
}: Base & { onStarted?: Started }) {
  const [error, setError] = useState<string | null>(null);
  const { send, busy } = useManage(burrow, serverId);
  const running = guest.state !== 'stopped';
  return (
    <FormDialog
      title={liveT('srv.convertNameToATemplate', { name: guest.name })}
      description={liveT('srv.aTemplateCantBeStartedOr')}
      action={busy ? liveT('srv.converting') : liveT('srv.convertToTemplate')}
      serious
      busy={busy}
      disabled={running}
      error={error ?? (running ? liveT('srv.shutNameDownFirstOnlyA', { name: guest.name }) : null)}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          const out = await send({
            op: 'guest.template',
            guestId: guest.id,
            confirm: true,
            name: guest.name,
          });
          if (out.ok) {
            onStarted?.(out.result.task?.id ?? null);
            onClose();
          } else setError(out.message);
        })()
      }
    />
  );
}

/* Move to another node ----------------------------------------------------------------------------- */

export function MigrateDialog({ burrow, serverId, guest, onClose }: Base) {
  const choices = useChoices(burrow, serverId);
  const nodes = choices?.nodes ?? [];
  const [target, setTarget] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { send, busy } = useManage(burrow, serverId);
  const to = target || nodes[0] || '';
  const running = guest.state !== 'stopped';
  const how =
    guest.kind === 'vm'
      ? running
        ? liveT('srv.aLiveMoveItKeepsRunning')
        : liveT('srv.itsSwitchedOffSoItMoves')
      : running
        ? liveT('srv.containersRestartToMoveItsDown')
        : liveT('srv.itsSwitchedOffSoItMoves');
  return (
    <FormDialog
      title={liveT('srv.moveNameToAnotherServer', { name: guest.name })}
      description={liveT('srv.howItsBackupsMoveWithIt', { how })}
      action={busy ? liveT('srv.starting') : liveT('srv.moveIt')}
      busy={busy}
      disabled={!to}
      error={error ?? (choices && !nodes.length ? liveT('srv.thisServerIsntInACluster') : null)}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          const out = await send({
            op: 'guest.migrate',
            guestId: guest.id,
            params: { target: to },
            confirm: true,
            name: guest.name,
          });
          if (out.ok) onClose();
          else setError(out.message);
        })()
      }
    >
      <SelectField
        label={liveT('srv.to')}
        options={nodes.map((n) => ({ value: n, label: n }))}
        value={to}
        onChange={(e) => setTarget(e.target.value)}
      />
    </FormDialog>
  );
}

/* Delete -------------------------------------------------------------------------------------------- */

export function DeleteDialog({
  burrow,
  serverId,
  guest,
  protectedOn = false,
  onClose,
  onStarted,
}: Base & { protectedOn?: boolean; onStarted?: Started }) {
  const [typed, setTyped] = useState('');
  const [purge, setPurge] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { send, busy } = useManage(burrow, serverId);
  const running = guest.state !== 'stopped';
  const blocked = running || protectedOn;
  return (
    <FormDialog
      title={liveT('srv.deleteName', { name: guest.name })}
      description={liveT('srv.nameValueAndAllItsDisks', {
        name: guest.name,
        value: guest.vmid ? liveT('srv.idVmid', { vmid: guest.vmid }) : '',
        serverId,
      })}
      action={busy ? liveT('srv.deleting') : liveT('srv.deleteName2', { name: guest.name })}
      serious
      busy={busy}
      disabled={typed.trim() !== guest.name || blocked}
      error={
        error ??
        (running
          ? liveT('srv.nameRunningShutDownFirst', { name: guest.name })
          : protectedOn
            ? liveT('srv.protectionIsOnForNameTurn2', { name: guest.name })
            : null)
      }
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          const out = await send({
            op: 'guest.delete',
            guestId: guest.id,
            params: purge ? { purge: true } : {},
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
        disabled={blocked}
        onChange={(e) => setTyped(e.target.value)}
      />
      <Check
        label={liveT('srv.alsoRemoveItFromBackupPlans')}
        checked={purge}
        disabled={blocked}
        onChange={setPurge}
      />
    </FormDialog>
  );
}

/** “Today 02:00” for a backup row. */
export function backupMade(b: HostBackupVolume, now: number, timeZone?: string): string {
  return b.created ? formatRelativeDay(Date.parse(b.created), now, timeZone, currentLocale()) : '';
}
