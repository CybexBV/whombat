/**
 * A libvirt VM's Hardware (Whombat incus-unraid.md IU-13; AP-1651): the Proxmox tab's cards (AP-1387) in libvirt's
 * keys — memory and processors with the CPU mode, firmware, TPM, machine and display locked (“Change this in
 * virt-manager” or “in Unraid’s VM page”), disks with Grow and Detach (the file stays), CD/DVD drives with their disc,
 * network cards with their cable, the boot order, passed-through devices (locked) and the settings no row shows. Every
 * row says what it becomes at the VM's next start; every change goes through the review.
 */
import {
  currentValue,
  displayWords,
  firmwareWords,
  hostdevWords,
  isRestricted,
  keysOf,
  LIBVIRT_LATER,
  LV_CDROM_RE,
  LV_DISK_RE,
  LV_HOSTDEV_RE,
  LV_NET_RE,
  laterWords,
  libvirtOtherKeys,
  lvBootOrder,
  lvBootWords,
  lvCdromSource,
  lvCdromWords,
  lvCpuWords,
  lvDiskValue,
  lvDiskWords,
  lvMemoryWords,
  lvNicDetails,
  lvNicWords,
  lvSourcePlace,
  readLvDisk,
  readLvNic,
  rowValue,
  tpmWords,
} from '@whombat/client/hosts';
import { Plus } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { type ContextMenuItem, useRowMenu } from '../../../app/shell/ContextMenu';
import { Icon } from '../../../components/Icon';
import { liveT, liveTranslator } from '../../../i18n/live';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import type { EditCtx } from '../guest/EditDialog';
import { EditBtn, LockNote, MoreBtn, Row, useChoices } from '../guest/editParts';
import wa from '../guest/GuestEdit.module.css';
import { RemoveDialog, ResizeDialog } from '../guest/hardwareDialogs';
import { Card } from '../parts';
import styles from '../Things.module.css';
import {
  LvAddDiskDialog,
  LvBootDialog,
  LvCdromDialog,
  LvCpuDialog,
  LvEjectDialog,
  LvLinkDialog,
  LvMemoryDialog,
  LvNicDialog,
} from './LibvirtHardwareDialogs';

type Open =
  | { kind: 'memory' | 'cpu' | 'addDisk' | 'addCd' | 'addNic' | 'boot' }
  | { kind: 'cd' | 'eject' | 'nic' | 'link' | 'resize' | 'detach' | 'remove'; key: string };

export interface LibvirtTabProps {
  ctx: EditCtx;
  /** “virt-manager” or “Unraid’s VM page”: where locked settings are changed. */
  lockPlace: string;
  /** This Whombat itself (IU-02): shown, not changed. */
  readOnly?: boolean;
}

export function LibvirtHardwareTab({ ctx, lockPlace, readOnly }: LibvirtTabProps) {
  const { t } = useWebI18n();
  const choices = useChoices(ctx);
  const [open, setOpen] = useState<Open | null>(null);
  const cfg = ctx.config;
  const v = cfg.values;
  const pend = cfg.pending ?? {};
  const name = ctx.guest.name;
  const close = () => setOpen(null);
  const p = { ctx, choices, onClose: close };
  const lock = (k: string) => (isRestricted(cfg, k) ? lockPlace : undefined);
  const next = (k: string, fmt: (x: string) => string): string | undefined => {
    const r = rowValue(cfg, k);
    return r.next === undefined ? undefined : r.removed ? '' : fmt(r.next);
  };
  const act = (node: ReactNode) => (readOnly ? undefined : node);
  const disks = keysOf(cfg, LV_DISK_RE);
  const cds = keysOf(cfg, LV_CDROM_RE);
  const nics = keysOf(cfg, LV_NET_RE);
  const hostdevs = keysOf(cfg, LV_HOSTDEV_RE);
  const bootsFromDisk = lvBootOrder(currentValue(cfg, 'boot'))[0] === 'hd';

  let dialog: ReactNode = null;
  if (open)
    switch (open.kind) {
      case 'memory':
        dialog = <LvMemoryDialog {...p} />;
        break;
      case 'cpu':
        dialog = <LvCpuDialog {...p} />;
        break;
      case 'addDisk':
        dialog = <LvAddDiskDialog {...p} />;
        break;
      case 'addCd':
        dialog = <LvCdromDialog {...p} />;
        break;
      case 'addNic':
        dialog = <LvNicDialog {...p} />;
        break;
      case 'boot':
        dialog = <LvBootDialog {...p} />;
        break;
      case 'cd':
        dialog = <LvCdromDialog {...p} k={open.key} />;
        break;
      case 'eject':
        dialog = <LvEjectDialog {...p} k={open.key} />;
        break;
      case 'nic':
        dialog = <LvNicDialog {...p} k={open.key} />;
        break;
      case 'link':
        dialog = <LvLinkDialog {...p} k={open.key} />;
        break;
      case 'resize':
        dialog = <ResizeDialog {...p} k={open.key} />;
        break;
      case 'detach': {
        const src = readLvDisk(currentValue(cfg, open.key)).source;
        dialog = (
          <RemoveDialog
            {...p}
            k={open.key}
            title={liveT('srv.detachKeyFromName', { key: open.key, name })}
            description={
              <>
                {liveTranslator().tx('srv.fileStaysNothingDeleted', {
                  file: <span className={styles.mono}>{src}</span>,
                })}
                {cfg.running ? liveT('srv.letsGoWhenNextStarts', { name }) : ''}
              </>
            }
          />
        );
        break;
      }
      case 'remove':
        dialog = (
          <RemoveDialog
            {...p}
            k={open.key}
            title={liveT('srv.removeKeyFromName', { key: open.key, name })}
            description={
              LV_NET_RE.test(open.key)
                ? liveT('srv.theNetworkCardIsTakenOut', {
                    name,
                    value: cfg.running ? liveT('srv.whenItNextStarts') : '',
                  })
                : liveT('srv.theCDDVDDriveIsTaken2', {
                    value: cfg.running ? liveT('srv.whenNameNextStarts', { name }) : '',
                  })
            }
          />
        );
        break;
    }

  const add: ContextMenuItem[] = [
    { label: t('hardware.hardDisk'), onSelect: () => setOpen({ kind: 'addDisk' }) },
    { label: t('hardware.cdDrive'), onSelect: () => setOpen({ kind: 'addCd' }) },
    { label: t('hardware.networkDevice'), onSelect: () => setOpen({ kind: 'addNic' }) },
  ];
  const others = libvirtOtherKeys(cfg);

  return (
    <>
      <Card
        title={liveT('srv.hardware')}
        link={readOnly ? undefined : <AddMenu label={liveT('srv.addHardwareToName', { name })} items={add} />}
      >
        <div className={styles.rows}>
          <Row
            title={liveT('srv.memory')}
            value={lvMemoryWords(v)}
            next={laterWords(cfg, ['memory_mb', 'memory_max_mb'], lvMemoryWords)}
            later={LIBVIRT_LATER}
            locked={lock('memory_mb')}
            action={act(<EditBtn label="memory" onClick={() => setOpen({ kind: 'memory' })} />)}
          />
          <Row
            title={liveT('srv.processors')}
            value={lvCpuWords(v)}
            next={laterWords(cfg, ['vcpus', 'vcpus_max', 'cpu_mode'], lvCpuWords)}
            later={LIBVIRT_LATER}
            locked={lock('vcpus') ?? lock('cpu_mode')}
            action={act(<EditBtn label="processors" onClick={() => setOpen({ kind: 'cpu' })} />)}
          />
          <Row title={liveT('srv.firmware')} value={firmwareWords(v)} locked={lockPlace} />
          {v.tpm ? <Row title="TPM" value={tpmWords(v.tpm)} locked={lockPlace} /> : null}
          {v.machine ? <Row title={liveT('srv.machine')} value={v.machine} locked={lockPlace} /> : null}
          <Row title={liveT('srv.display')} value={displayWords(v)} locked={lockPlace} />
        </div>
      </Card>
      <Card title={t('hardware.disksAndDrives')}>
        <div className={styles.rows}>
          {disks.map((k, i) => {
            const now = v[k];
            const d = readLvDisk(now ?? pend[k]);
            return (
              <Row
                key={k}
                title={liveT('srv.hardDiskK', { k: d.target || k })}
                value={now === undefined ? liveT('srv.new') : lvDiskValue(now, currentLocale())}
                muted={now === undefined}
                next={next(k, (x) => lvDiskValue(x, currentLocale()))}
                later={LIBVIRT_LATER}
                sub={[
                  lvDiskWords(now ?? pend[k], currentLocale()),
                  bootsFromDisk && i === 0 ? liveT('srv.startsFromIt') : '',
                ]
                  .filter(Boolean)
                  .join(' · ')}
                locked={lock(k)}
                action={
                  now === undefined
                    ? undefined
                    : act(
                        <MoreBtn
                          label={k}
                          items={[
                            {
                              label: t('hardware.grow'),
                              onSelect: () => setOpen({ kind: 'resize', key: k }),
                            },
                            {
                              label: t('lv.detach'),
                              danger: true,
                              description: t('lv.fileStays'),
                              onSelect: () => setOpen({ kind: 'detach', key: k }),
                            },
                          ]}
                        />,
                      )
                }
              />
            );
          })}
          {cds.map((k) => {
            const now = v[k];
            const src = lvCdromSource(now ?? pend[k]);
            const target = readLvDisk(now ?? pend[k]).target;
            return (
              <Row
                key={k}
                title={liveT('srv.cdDVDDriveK', { k: target || k })}
                value={now === undefined ? liveT('srv.new') : lvCdromWords(now)}
                muted={now === undefined || !src}
                next={next(k, lvCdromWords)}
                later={LIBVIRT_LATER}
                sub={src ? lvSourcePlace(src) : liveT('srv.empty')}
                locked={lock(k)}
                action={
                  now === undefined
                    ? undefined
                    : act(
                        <>
                          <EditBtn
                            label={k}
                            text={src ? liveT('srv.change') : liveT('srv.insert')}
                            onClick={() => setOpen({ kind: 'cd', key: k })}
                          />
                          <MoreBtn
                            label={k}
                            items={[
                              ...(src
                                ? [
                                    {
                                      label: t('lv.takeDiscOut'),
                                      onSelect: () => setOpen({ kind: 'eject', key: k }),
                                    },
                                  ]
                                : []),
                              {
                                label: liveT('srv.remove'),
                                danger: true,
                                onSelect: () => setOpen({ kind: 'remove', key: k }),
                              },
                            ]}
                          />
                        </>,
                      )
                }
              />
            );
          })}
          {!disks.length && !cds.length ? <Row title={t('hardware.noDisks')} value="" /> : null}
        </div>
      </Card>
      <Card title={liveT('srv.network')}>
        <div className={styles.rows}>
          {nics.map((k) => {
            const now = v[k];
            const up = readLvNic(now).up;
            return (
              <Row
                key={k}
                title={liveT('srv.networkDeviceK', { k })}
                value={now === undefined ? liveT('srv.new') : lvNicWords(now)}
                muted={now === undefined}
                next={next(k, lvNicWords)}
                later={LIBVIRT_LATER}
                sub={lvNicDetails(now ?? pend[k]) || undefined}
                locked={lock(k)}
                action={
                  now === undefined
                    ? undefined
                    : act(
                        <>
                          <EditBtn label={k} onClick={() => setOpen({ kind: 'nic', key: k })} />
                          <MoreBtn
                            label={k}
                            items={[
                              {
                                label: up ? liveT('srv.unplugTheCable') : liveT('srv.plugTheCableIn'),
                                onSelect: () => setOpen({ kind: 'link', key: k }),
                              },
                              {
                                label: liveT('srv.remove'),
                                danger: true,
                                onSelect: () => setOpen({ kind: 'remove', key: k }),
                              },
                            ]}
                          />
                        </>,
                      )
                }
              />
            );
          })}
          {!nics.length ? <Row title={t('hardware.noNetworkDevice')} value="" /> : null}
        </div>
      </Card>
      <Card title={t('hardware.bootOrder')}>
        <div className={styles.rows}>
          <Row
            title={t('hardware.startsFrom')}
            value={lvBootWords(v.boot)}
            next={next('boot', lvBootWords)}
            later={LIBVIRT_LATER}
            locked={lock('boot')}
            action={act(<EditBtn label={liveT('srv.bootOrder')} onClick={() => setOpen({ kind: 'boot' })} />)}
          />
        </div>
      </Card>
      {hostdevs.length ? (
        <Card title={t('lv.passedThrough')} meta={t('lv.passedThroughMeta')}>
          <div className={styles.rows}>
            {hostdevs.map((k) => (
              <Row key={k} title={k} value={hostdevWords(v[k])} locked={lockPlace} />
            ))}
          </div>
        </Card>
      ) : null}
      {others.length ? (
        <Card title={t('hardware.otherSettings')} meta={t('hardware.shownAsTheyAre')}>
          <div className={styles.rows}>
            {others.map((k) => (
              <div key={k} className={styles.row}>
                <span className={styles.mono} style={{ width: 150, flex: 'none', fontSize: 13 }}>
                  {k}
                </span>
                <div className={styles.rowMain}>
                  <span className={wa.waRaw}>{v[k] ?? pend[k] ?? ''}</span>
                </div>
                <LockNote platform={lockPlace} />
              </div>
            ))}
          </div>
        </Card>
      ) : null}
      {dialog}
    </>
  );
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
