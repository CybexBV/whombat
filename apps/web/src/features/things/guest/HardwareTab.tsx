/**
 * A guest's Hardware (VM) or Resources (container) (ported from Rackoon's `HardwareTab`): every device and resource
 * as a row with what it is now and what it becomes after the next restart, an Add menu (hard disk, CD/DVD drive,
 * Cloud-Init drive, network device, EFI disk, TPM; containers: mount point, network device), disk actions (options,
 * grow, move, detach to an unused disk), unused disks with Attach and Delete, DNS for containers, the boot order, and
 * settings only Proxmox changes shown with its lock. Every change goes through the review (`EditDialog`).
 */
import {
  bootOrder,
  cpuType,
  DISK_RE,
  discName,
  diskFile,
  diskOptsWords,
  diskSize,
  formatBytesBinary,
  isBindMount,
  isCdrom,
  isCloudInitDrive,
  isRestricted,
  keysOf,
  laterWords,
  MP_RE,
  machineType,
  mibText,
  moveBlocked,
  NET_RE,
  nicDetails,
  nicWords,
  optionLabel,
  parseProps,
  readMount,
  rowValue,
  typeOf,
  UNUSED_RE,
  volumeStorage,
  withMachineType,
  withType,
} from '@whombat/client/hosts';
import type { HostGuestDetail } from '@whombat/core/domain';
import { Plus } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { type ContextMenuItem, useRowMenu } from '../../../app/shell/ContextMenu';
import { Icon } from '../../../components/Icon';
import { HOST_OPTIONS } from '../../../i18n/clientWords';
import { liveT, liveTranslator } from '../../../i18n/live';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import { Card } from '../parts';
import styles from '../Things.module.css';
import type { EditCtx } from './EditDialog';
import { EditBtn, MoreBtn, OtherSettings, platformName, Row, useChoices } from './editParts';
import wa from './GuestEdit.module.css';
import {
  AddDiskDialog,
  AttachDialog,
  BootDialog,
  CdromDialog,
  CloudInitDriveDialog,
  CtCpuDialog,
  CtMemoryDialog,
  DiskOptionsDialog,
  DnsDialog,
  EfiDiskDialog,
  MountPointDialog,
  MoveDialog,
  NicDialog,
  RemoveDialog,
  ResizeDialog,
  SelectKeyDialog,
  TpmDialog,
  VmCpuDialog,
  VmMemoryDialog,
} from './hardwareDialogs';

export { EditBtn, Row } from './editParts';

type Open =
  | {
      kind:
        | 'memory'
        | 'cpu'
        | 'bios'
        | 'vga'
        | 'machine'
        | 'scsihw'
        | 'addDisk'
        | 'addCd'
        | 'addCloudInit'
        | 'addNic'
        | 'efi'
        | 'tpm'
        | 'addMp'
        | 'dns'
        | 'boot';
    }
  | {
      kind:
        | 'disk'
        | 'cd'
        | 'nic'
        | 'mp'
        | 'resize'
        | 'move'
        | 'detach'
        | 'remove'
        | 'deleteUnused'
        | 'attach';
      key: string;
    };

type SetOpen = (o: Open) => void;

const mib = (s: string | undefined) => mibText(Number(s ?? 512));
const sizeOf = (v: string | undefined) => {
  const n = diskSize(v);
  return n != null ? formatBytesBinary(n) : '';
};
const PROC_KEYS = ['sockets', 'cores', 'cpu', 'vcpus', 'cpulimit', 'cpuunits', 'numa'];

function procWords(v: Record<string, string>): string {
  const sockets = Number(v.sockets ?? 1);
  const cores = Number(v.cores ?? 1);
  return [
    `${sockets > 1 ? liveTranslator().tp('srv.socketsTimes', sockets) : ''}${liveTranslator().tp('srv.countCores', cores)}`,
    cpuType(v.cpu) || 'kvm64',
    v.vcpus ? liveTranslator().tp('srv.countVcpu', Number(v.vcpus)) : '',
    v.cpulimit ? `limit ${v.cpulimit}` : '',
    v.cpuunits ? `weight ${v.cpuunits}` : '',
    v.numa === '1' ? 'NUMA' : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

export function HardwareTab({ ctx }: { ctx: EditCtx; guest: HostGuestDetail }) {
  const { t } = useWebI18n();
  const choices = useChoices(ctx);
  const [open, setOpen] = useState<Open | null>(null);
  const cfg = ctx.config;
  const vm = cfg.kind === 'vm';
  const close = () => setOpen(null);
  const p = { ctx, choices, onClose: close };
  const name = ctx.guest.name;
  const cloudInitTab = vm && Object.values(cfg.values).some((x) => /cloudinit/.test(x));

  let dialog: ReactNode = null;
  if (open)
    switch (open.kind) {
      case 'memory':
        dialog = vm ? <VmMemoryDialog {...p} /> : <CtMemoryDialog {...p} />;
        break;
      case 'cpu':
        dialog = vm ? <VmCpuDialog {...p} /> : <CtCpuDialog {...p} />;
        break;
      case 'bios':
        dialog = (
          <SelectKeyDialog
            {...p}
            k="bios"
            title={liveT('srv.firmwareOfName', { name })}
            label="BIOS"
            options={HOST_OPTIONS.biosTypes}
            hint={(x) => (x === 'ovmf' && !cfg.values.efidisk0 ? liveT('srv.addAnEFIDiskTooOr') : undefined)}
          />
        );
        break;
      case 'vga':
        dialog = (
          <SelectKeyDialog
            {...p}
            k="vga"
            title={liveT('srv.displayOfName', { name })}
            label={t('hardware.graphicsCard')}
            options={HOST_OPTIONS.vgaTypes}
            read={typeOf}
            write={(x, cur) => withType(cur, x)}
          />
        );
        break;
      case 'machine':
        dialog = (
          <SelectKeyDialog
            {...p}
            k="machine"
            title={liveT('srv.machineTypeOfName', { name })}
            label={liveT('srv.machine')}
            options={HOST_OPTIONS.machineTypes}
            read={machineType}
            write={(x, cur) => withMachineType(cur, x)}
            hint={() => liveT('srv.changingItCanRenameDevicesInside')}
          />
        );
        break;
      case 'scsihw':
        dialog = (
          <SelectKeyDialog
            {...p}
            k="scsihw"
            title={liveT('srv.scsiControllerOfName', { name })}
            label={t('hardware.scsiController')}
            options={HOST_OPTIONS.scsiControllers}
            hint={(x) => (x === 'virtio-scsi-single' ? liveT('srv.letsEachDiskHaveItsOwn') : undefined)}
          />
        );
        break;
      case 'addDisk':
        dialog = <AddDiskDialog {...p} />;
        break;
      case 'addCd':
        dialog = <CdromDialog {...p} />;
        break;
      case 'addCloudInit':
        dialog = <CloudInitDriveDialog {...p} />;
        break;
      case 'addNic':
        dialog = <NicDialog {...p} />;
        break;
      case 'efi':
        dialog = <EfiDiskDialog {...p} />;
        break;
      case 'tpm':
        dialog = <TpmDialog {...p} />;
        break;
      case 'addMp':
        dialog = <MountPointDialog {...p} />;
        break;
      case 'dns':
        dialog = <DnsDialog {...p} />;
        break;
      case 'boot':
        dialog = <BootDialog {...p} />;
        break;
      case 'disk':
        dialog = <DiskOptionsDialog {...p} k={open.key} />;
        break;
      case 'cd':
        dialog = <CdromDialog {...p} k={open.key} />;
        break;
      case 'nic':
        dialog = <NicDialog {...p} k={open.key} />;
        break;
      case 'mp':
        dialog = <MountPointDialog {...p} k={open.key} />;
        break;
      case 'resize':
        dialog = <ResizeDialog {...p} k={open.key} />;
        break;
      case 'move':
        dialog = <MoveDialog {...p} k={open.key} />;
        break;
      case 'attach':
        dialog = <AttachDialog {...p} k={open.key} />;
        break;
      case 'detach':
        dialog = (
          <RemoveDialog
            {...p}
            k={open.key}
            title={liveT('srv.detachKeyFromName', { key: open.key, name })}
            description={detachWords(cfg.kind, open.key, bootOrder(cfg.values.boot)[0] === open.key)}
          />
        );
        break;
      case 'remove':
        dialog = (
          <RemoveDialog
            {...p}
            k={open.key}
            title={liveT('srv.removeKeyFromName', { key: open.key, name })}
            description={removeWords(open.key, cfg.values[open.key])}
          />
        );
        break;
      case 'deleteUnused':
        dialog = (
          <RemoveDialog
            {...p}
            k={open.key}
            destructive
            title={liveT('srv.deleteKey', { key: open.key })}
            description={
              <>
                <span className={styles.mono}>{diskFile(cfg.values[open.key])}</span>{' '}
                {liveT('srv.isDestroyedWithEverythingOnIt')}
              </>
            }
          />
        );
        break;
    }

  return (
    <>
      {vm ? <VmCards ctx={ctx} setOpen={setOpen} /> : <CtCards ctx={ctx} setOpen={setOpen} />}
      <OtherSettings ctx={ctx} cloudInit={cloudInitTab} />
      {dialog}
    </>
  );
}

function detachWords(kind: string, key: string, boots: boolean): string {
  const stays = kind === 'vm' ? liveT('srv.detachDiskStays') : liveT('srv.detachVolumeStays');
  const first = boots
    ? kind === 'vm'
      ? liveT('srv.firstBootDeviceVm')
      : liveT('srv.firstBootDeviceIt')
    : '';
  return `${stays}${first}${key === 'efidisk0' ? liveT('srv.itsUEFISettingsGoWithIt') : ''}`;
}

function removeWords(key: string, v: string | undefined): string {
  if (NET_RE.test(key)) return liveT('srv.theNetworkDeviceIsTakenOut');
  if (isCloudInitDrive(v)) return liveT('srv.theCloudInitDriveIsTaken');
  if (isCdrom(v)) return liveT('srv.theCDDVDDriveIsTaken');
  return liveT('srv.itStaysOnItsStorageAs');
}

/** A row's values now and after the next restart, worded. */
function useRows(ctx: EditCtx) {
  const cfg = ctx.config;
  const platform = platformName(cfg);
  return {
    cfg,
    lock: (k: string) => (isRestricted(cfg, k) ? platform : undefined),
    /** What a single key becomes after the next restart, worded; "" when it goes. */
    next: (k: string, fmt: (v: string) => string): string | undefined => {
      const r = rowValue(cfg, k);
      return r.next === undefined ? undefined : r.removed ? '' : fmt(r.next);
    },
    /** A second-line key's “ → then (after restart)”. */
    later: (k: string, fmt: (v: string | undefined) => string): string => {
      const r = rowValue(cfg, k);
      if (r.next === undefined) return '';
      return liveT('srv.valueAfterRestart', { value: r.removed ? fmt(undefined) : fmt(r.next) });
    },
  };
}

function AddMenu({ label, items }: { label: string; items: ContextMenuItem[] }) {
  const menu = useRowMenu();
  return (
    <>
      <button
        type="button"
        className={`${styles.cardLink} ${wa.waAdd}`}
        aria-haspopup="menu"
        aria-expanded={menu.openKey === 'add'}
        onClick={(e) => menu.openFrom(e.currentTarget, 'add', label, items, 'end')}
      >
        <Icon icon={Plus} size={14} />
        {liveT('srv.add')}
      </button>
      {menu.element}
    </>
  );
}

function VmCards({ ctx, setOpen }: { ctx: EditCtx; setOpen: SetOpen }) {
  const { t } = useWebI18n();
  const { cfg, lock, next, later } = useRows(ctx);
  const v = cfg.values;
  const pend = cfg.pending ?? {};
  const has = (k: string) => k in v || k in pend;
  const disks = keysOf(cfg, DISK_RE);
  const drive = (k: string) => pend[k] ?? v[k];
  const cds = disks.filter((k) => isCdrom(drive(k)));
  const hds = disks.filter((k) => !cds.includes(k));
  const ci = cds.find((k) => isCloudInitDrive(drive(k)));
  const boot = bootOrder(pend.boot ?? v.boot);
  const add: ContextMenuItem[] = [
    { label: t('hardware.hardDisk'), onSelect: () => setOpen({ kind: 'addDisk' }) },
    { label: t('hardware.cdDrive'), onSelect: () => setOpen({ kind: 'addCd' }) },
    ...(ci
      ? []
      : [{ label: t('hardware.cloudInitDrive'), onSelect: () => setOpen({ kind: 'addCloudInit' }) }]),
    { label: t('hardware.networkDevice'), onSelect: () => setOpen({ kind: 'addNic' }) },
    ...(has('efidisk0')
      ? []
      : [
          {
            label: t('hardware.efiDisk'),
            description: v.bios === 'ovmf' ? undefined : t('hardware.forOvmf'),
            onSelect: () => setOpen({ kind: 'efi' as const }),
          },
        ]),
    ...(has('tpmstate0') ? [] : [{ label: 'TPM', onSelect: () => setOpen({ kind: 'tpm' as const }) }]),
  ];
  const more = (k: string, items: (ContextMenuItem | false)[]) => (
    <MoreBtn label={k} items={items.filter((x): x is ContextMenuItem => !!x)} />
  );
  const balloon = (x: string | undefined) =>
    x === '0'
      ? liveT('srv.fixed')
      : x
        ? liveT('srv.canShrinkToSize', { size: mib(x) })
        : liveT('srv.canShrink');
  return (
    <>
      <Card
        title={liveT('srv.hardware')}
        link={<AddMenu label={liveT('srv.addHardwareToName', { name: ctx.guest.name })} items={add} />}
      >
        <div className={styles.rows}>
          <Row
            title={liveT('srv.memory')}
            value={mib(v.memory)}
            next={next('memory', mib)}
            sub={
              `${v.balloon !== undefined ? balloon(v.balloon) : ''}${later('balloon', balloon)}` || undefined
            }
            locked={lock('memory')}
            action={<EditBtn label="memory" onClick={() => setOpen({ kind: 'memory' })} />}
          />
          <Row
            title={liveT('srv.processors')}
            value={procWords(v)}
            next={laterWords(cfg, PROC_KEYS, procWords)}
            locked={lock('cores') ?? lock('cpu')}
            action={<EditBtn label="processors" onClick={() => setOpen({ kind: 'cpu' })} />}
          />
          <Row
            title="BIOS"
            value={optionLabel(HOST_OPTIONS.biosTypes, v.bios ?? 'seabios')}
            next={next('bios', (x) => optionLabel(HOST_OPTIONS.biosTypes, x || 'seabios'))}
            sub={v.bios === 'ovmf' && !has('efidisk0') ? liveT('srv.withoutAnEFIDiskItsUEFI') : undefined}
            locked={lock('bios')}
            action={<EditBtn label="BIOS" onClick={() => setOpen({ kind: 'bios' })} />}
          />
          <Row
            title={liveT('srv.display')}
            value={vgaWords(v.vga)}
            next={next('vga', vgaWords)}
            locked={lock('vga')}
            action={<EditBtn label="display" onClick={() => setOpen({ kind: 'vga' })} />}
          />
          <Row
            title={liveT('srv.machine')}
            value={optionLabel(HOST_OPTIONS.machineTypes, machineType(v.machine))}
            next={next('machine', (x) => optionLabel(HOST_OPTIONS.machineTypes, machineType(x)))}
            locked={lock('machine')}
            action={<EditBtn label={liveT('srv.machineType')} onClick={() => setOpen({ kind: 'machine' })} />}
          />
          <Row
            title={t('hardware.scsiController')}
            value={optionLabel(HOST_OPTIONS.scsiControllers, v.scsihw ?? 'lsi')}
            next={next('scsihw', (x) => optionLabel(HOST_OPTIONS.scsiControllers, x || 'lsi'))}
            locked={lock('scsihw')}
            action={
              <EditBtn label={t('hardware.scsiController')} onClick={() => setOpen({ kind: 'scsihw' })} />
            }
          />
        </div>
      </Card>
      <Card title={t('hardware.disksAndDrives')}>
        <div className={styles.rows}>
          {hds.map((k) => {
            const now = v[k];
            return (
              <Row
                key={k}
                title={liveT('srv.hardDiskK', { k })}
                value={now === undefined ? liveT('srv.new') : sizeOf(now) || diskFile(now)}
                muted={now === undefined}
                next={next(k, diskLine)}
                sub={[
                  diskFile(now ?? pend[k]),
                  boot[0] === k ? liveT('srv.startsFromIt') : '',
                  ...diskOptsWords(now),
                ]
                  .filter(Boolean)
                  .join(' · ')}
                locked={lock(k)}
                action={
                  now === undefined ? undefined : (
                    <>
                      <EditBtn label={`${k} options`} onClick={() => setOpen({ kind: 'disk', key: k })} />
                      {more(k, [
                        { label: t('hardware.grow'), onSelect: () => setOpen({ kind: 'resize', key: k }) },
                        {
                          label: t('hardware.moveStorage'),
                          onSelect: () => setOpen({ kind: 'move', key: k }),
                        },
                        {
                          label: liveT('srv.detach'),
                          danger: true,
                          onSelect: () => setOpen({ kind: 'detach', key: k }),
                        },
                      ])}
                    </>
                  )
                }
              />
            );
          })}
          {cds.map((k) => {
            const now = v[k];
            const cloud = isCloudInitDrive(drive(k));
            return (
              <Row
                key={k}
                title={cloud ? liveT('srv.cloudInitDriveK', { k }) : liveT('srv.cdDVDDriveK', { k })}
                value={
                  now === undefined
                    ? liveT('srv.new')
                    : cloud
                      ? diskFile(now)
                      : discName(diskFile(now), currentLocale())
                }
                mono={cloud && now !== undefined}
                muted={now === undefined}
                next={next(k, (x) => (cloud ? diskFile(x) : discName(diskFile(x), currentLocale())))}
                sub={
                  cloud ? liveT('srv.itsSettingsAreOnTheCloud') : volumeStorage(diskFile(now)) || undefined
                }
                locked={lock(k)}
                action={
                  now === undefined ? undefined : (
                    <>
                      {cloud ? null : <EditBtn label={k} onClick={() => setOpen({ kind: 'cd', key: k })} />}
                      {more(k, [
                        {
                          label: liveT('srv.remove'),
                          danger: true,
                          onSelect: () => setOpen({ kind: 'remove', key: k }),
                        },
                      ])}
                    </>
                  )
                }
              />
            );
          })}
          {(['efidisk0', 'tpmstate0'] as const).filter(has).map((k) => {
            const now = v[k];
            const blocked = moveBlocked(cfg, k, currentLocale());
            return (
              <Row
                key={k}
                title={k === 'efidisk0' ? liveT('srv.efiDisk') : 'TPM'}
                value={now === undefined ? liveT('srv.new') : diskFile(now)}
                mono={now !== undefined}
                muted={now === undefined}
                next={next(k, diskFile)}
                sub={efiWords(now ?? pend[k]) || undefined}
                locked={lock(k)}
                action={
                  now === undefined
                    ? undefined
                    : more(k, [
                        {
                          label: t('hardware.moveStorage'),
                          description: blocked ? t('hardware.onlyVmOff') : undefined,
                          onSelect: () => setOpen({ kind: 'move', key: k }),
                        },
                        {
                          label: liveT('srv.remove'),
                          danger: true,
                          onSelect: () => setOpen({ kind: 'detach', key: k }),
                        },
                      ])
                }
              />
            );
          })}
          <UnusedRows ctx={ctx} setOpen={setOpen} />
          {!hds.length && !cds.length ? <Row title={t('hardware.noDisks')} value="" /> : null}
        </div>
      </Card>
      <Card title={liveT('srv.network')}>
        <div className={styles.rows}>
          <NicRows ctx={ctx} setOpen={setOpen} />
        </div>
      </Card>
      <Card title={t('hardware.bootOrder')}>
        <div className={styles.rows}>
          <Row
            title={t('hardware.startsFrom')}
            value={bootOrder(v.boot).join(' → ') || t('hardware.defaultOrder')}
            next={next('boot', (x) => bootOrder(x).join(' → ') || t('hardware.defaultOrderLower'))}
            mono
            locked={lock('boot')}
            action={<EditBtn label={liveT('srv.bootOrder')} onClick={() => setOpen({ kind: 'boot' })} />}
          />
        </div>
      </Card>
    </>
  );
}

function vgaWords(x: string | undefined): string {
  if (!x) return liveT('srv.default');
  const rest = parseProps(x, 'type')
    .filter((i) => i.key !== 'type')
    .map((i) =>
      i.key === 'memory' ? liveT('srv.valueMiBVideoMemory', { value: i.value }) : `${i.key}=${i.value}`,
    );
  return [optionLabel(HOST_OPTIONS.vgaTypes, typeOf(x), typeOf(x)), ...rest].join(' · ');
}

function diskLine(x: string): string {
  return [sizeOf(x), volumeStorage(diskFile(x)), ...diskOptsWords(x)].filter(Boolean).join(' · ');
}

function efiWords(x: string | undefined): string {
  return parseProps(x ?? '', 'file')
    .flatMap((i) =>
      i.key === 'pre-enrolled-keys' && i.value === '1'
        ? [liveT('srv.secureBootKeysEnrolled')]
        : i.key === 'version'
          ? [`version ${i.value.replace(/^v/, '')}`]
          : [],
    )
    .join(' · ');
}

function UnusedRows({ ctx, setOpen }: { ctx: EditCtx; setOpen: SetOpen }) {
  const cfg = ctx.config;
  const { next } = useRows(ctx);
  return (
    <>
      {keysOf(cfg, UNUSED_RE).map((k) => (
        <Row
          key={k}
          title={liveT('srv.unusedDiskK', { k })}
          value={diskFile(cfg.values[k])}
          mono
          next={next(k, diskFile)}
          sub={liveT('srv.notAttachedItStillTakesSpace')}
          action={
            <>
              <EditBtn
                label={k}
                text={liveT('srv.attach')}
                onClick={() => setOpen({ kind: 'attach', key: k })}
              />
              <EditBtn
                label={k}
                text={liveT('srv.delete')}
                serious
                onClick={() => setOpen({ kind: 'deleteUnused', key: k })}
              />
            </>
          }
        />
      ))}
    </>
  );
}

function NicRows({ ctx, setOpen }: { ctx: EditCtx; setOpen: SetOpen }) {
  const { t } = useWebI18n();
  const { cfg, lock, next } = useRows(ctx);
  const kind = cfg.kind;
  const nics = keysOf(cfg, NET_RE);
  return (
    <>
      {nics.map((k) => {
        const now = cfg.values[k];
        return (
          <Row
            key={k}
            title={liveT('srv.networkDeviceK', { k })}
            value={now === undefined ? liveT('srv.new') : nicWords(now, kind)}
            muted={now === undefined}
            next={next(k, (x) => nicWords(x, kind))}
            sub={nicDetails(now ?? cfg.pending?.[k], kind) || undefined}
            locked={lock(k)}
            action={
              now === undefined ? undefined : (
                <>
                  <EditBtn label={k} onClick={() => setOpen({ kind: 'nic', key: k })} />
                  <MoreBtn
                    label={k}
                    items={[
                      {
                        label: liveT('srv.remove'),
                        danger: true,
                        onSelect: () => setOpen({ kind: 'remove', key: k }),
                      },
                    ]}
                  />
                </>
              )
            }
          />
        );
      })}
      {!nics.length ? <Row title={t('hardware.noNetworkDevice')} value="" /> : null}
    </>
  );
}

function CtCards({ ctx, setOpen }: { ctx: EditCtx; setOpen: SetOpen }) {
  const { t } = useWebI18n();
  const { cfg, lock, next, later } = useRows(ctx);
  const v = cfg.values;
  const blocked = moveBlocked(cfg, 'rootfs', currentLocale());
  const moveItem = (k: string): ContextMenuItem => ({
    label: t('hardware.moveStorage'),
    description: blocked ? t('hardware.onlyStopped') : undefined,
    onSelect: () => setOpen({ kind: 'move', key: k }),
  });
  const add: ContextMenuItem[] = [
    { label: t('hardware.mountPoint'), onSelect: () => setOpen({ kind: 'addMp' }) },
    { label: t('hardware.networkDevice'), onSelect: () => setOpen({ kind: 'addNic' }) },
  ];
  const cores = (x: string | undefined) =>
    x ? liveTranslator().tp('srv.countCores', Number(x)) : liveT('srv.allTheServersCores');
  const mps = keysOf(cfg, MP_RE);
  return (
    <>
      <Card
        title={liveT('srv.resources')}
        link={<AddMenu label={liveT('srv.addToName', { name: ctx.guest.name })} items={add} />}
      >
        <div className={styles.rows}>
          <Row
            title={liveT('srv.memory')}
            value={mib(v.memory)}
            next={next('memory', mib)}
            sub={liveT('srv.swapSizeLater', { size: mib(v.swap), later: later('swap', mib) })}
            locked={lock('memory')}
            action={<EditBtn label="memory" onClick={() => setOpen({ kind: 'memory' })} />}
          />
          <Row
            title={liveT('srv.processors')}
            value={cores(v.cores)}
            next={rowValue(cfg, 'cores').removed ? cores(undefined) : next('cores', cores)}
            sub={
              [v.cpulimit ? `limit ${v.cpulimit}` : '', v.cpuunits ? `weight ${v.cpuunits}` : '']
                .filter(Boolean)
                .join(' · ') + later('cpulimit', (x) => (x ? `limit ${x}` : liveT('srv.noLimit'))) ||
              undefined
            }
            locked={lock('cores')}
            action={<EditBtn label="processors" onClick={() => setOpen({ kind: 'cpu' })} />}
          />
          {'rootfs' in v ? (
            <Row
              title={t('hardware.rootDisk')}
              value={sizeOf(v.rootfs) || diskFile(v.rootfs)}
              sub={[diskFile(v.rootfs), ...diskOptsWords(v.rootfs)].join(' · ')}
              locked={lock('rootfs')}
              action={
                <MoreBtn
                  label="rootfs"
                  items={[
                    { label: liveT('srv.grow'), onSelect: () => setOpen({ kind: 'resize', key: 'rootfs' }) },
                    moveItem('rootfs'),
                  ]}
                />
              }
            />
          ) : null}
          {mps.map((k) => {
            const now = v[k];
            const val = now ?? cfg.pending?.[k];
            const bind = isBindMount(val);
            return (
              <Row
                key={k}
                title={liveT('srv.mountPointK', { k })}
                value={now === undefined ? liveT('srv.new') : readMount(now).path || diskFile(now)}
                mono={now !== undefined}
                muted={now === undefined}
                next={next(k, (x) => readMount(x).path)}
                sub={[
                  bind ? liveT('srv.fromTheServer') : sizeOf(val),
                  diskFile(val),
                  readMount(val).backup ? liveT('srv.inBackups') : liveT('srv.leftOutOfBackups'),
                  ...diskOptsWords(val, ['mp', 'backup']),
                ]
                  .filter(Boolean)
                  .join(' · ')}
                locked={lock(k) ?? (bind ? platformName(cfg) : undefined)}
                action={
                  now === undefined ? undefined : (
                    <>
                      <EditBtn label={k} onClick={() => setOpen({ kind: 'mp', key: k })} />
                      <MoreBtn
                        label={k}
                        items={[
                          { label: t('hardware.grow'), onSelect: () => setOpen({ kind: 'resize', key: k }) },
                          moveItem(k),
                          {
                            label: liveT('srv.detach'),
                            danger: true,
                            onSelect: () => setOpen({ kind: 'detach', key: k }),
                          },
                        ]}
                      />
                    </>
                  )
                }
              />
            );
          })}
          <UnusedRows ctx={ctx} setOpen={setOpen} />
        </div>
      </Card>
      <Card title={liveT('srv.network')}>
        <div className={styles.rows}>
          <NicRows ctx={ctx} setOpen={setOpen} />
          <Row
            title="DNS"
            value={v.searchdomain ?? (v.nameserver ? liveT('srv.noDomain') : liveT('srv.theServersSettings'))}
            muted={!v.searchdomain && !v.nameserver}
            mono={!!v.searchdomain}
            next={next('searchdomain', (x) => x) ?? next('nameserver', (x) => `servers ${x}`)}
            sub={v.nameserver ? liveT('srv.serversNameserver', { nameserver: v.nameserver }) : undefined}
            locked={lock('searchdomain') ?? lock('nameserver')}
            action={<EditBtn label="DNS" onClick={() => setOpen({ kind: 'dns' })} />}
          />
        </div>
      </Card>
    </>
  );
}
