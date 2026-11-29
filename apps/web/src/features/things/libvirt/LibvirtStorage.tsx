/**
 * A QEMU/KVM server's Storage (Whombat incus-unraid.md IU-13; AP-1656, AP-1657): libvirt's storage pools with how full
 * they are, a pool's volumes (New volume…, Grow…, Delete… for one no VM uses, which VMs use the others) and the ISO
 * images of every pool (Download from a link…, Delete… for one no VM has in its drive) — then the server's filesystems
 * and disks as every server shows them. `LvImagesCard` also serves an Unraid server's ISO folder (no pools there).
 * Creating pools and networks stays in virt-manager (IU-10).
 */
import {
  DASH,
  diskUsedLevel,
  downloadUrlError,
  filenameFromUrl,
  formatBytesBinary,
  hostTone,
  isIsoName,
  isoNameError,
  isoTargets,
  type LibvirtVolume,
  libvirtVolumes,
  poolRows,
  storageWord,
  volumeNameError,
} from '@whombat/client/hosts';
import { useHostManageRead } from '@whombat/client/hosts/react';
import type { HostGuest, HostServerDetail } from '@whombat/core/domain';
import { Download, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../../components/Button';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { SegmentedControl } from '../../../components/SegmentedControl';
import { liveT, liveTranslator } from '../../../i18n/live';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import { FormDialog, SelectField, TextField } from '../manage/fields';
import { Card, Empty, ErrorLine, StateCell } from '../parts';
import { useThingSearch } from '../search';
import styles from '../Things.module.css';
import { StorageTab } from '../tabs/StorageTab';
import wq from './Libvirt.module.css';
import { libvirtGuests } from './LibvirtBackups';
import { useLibvirtAccess, useLibvirtManage } from './useLibvirt';

export function UseBar({ pct }: { pct: number | null }) {
  const tone = hostTone(diskUsedLevel(pct));
  return (
    <div
      className={cx(styles.bar, tone === 'warn' && styles.barWarn, tone === 'bad' && styles.barBad)}
      aria-hidden="true"
    >
      <i style={{ width: `${Math.max(0, Math.min(100, pct ?? 0))}%` }} />
    </div>
  );
}

export function LibvirtStorage({ burrow, detail }: { burrow: string; detail: HostServerDetail }) {
  const { t, tp } = useWebI18n();
  const access = useLibvirtAccess(burrow, detail);
  const manage = detail.server.remoteControl.manage === true;
  const rows = poolRows(detail.libvirt);
  return (
    <>
      <Card
        title={t('lv.storagePools')}
        meta={rows.length ? tp('lv.poolCount', rows.length, { n: rows.length }) : undefined}
      >
        {rows.length ? (
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col">{liveT('srv.pool')}</th>
                <th scope="col">{liveT('srv.state')}</th>
                <th scope="col">{liveT('srv.where')}</th>
                <th scope="col">{liveT('srv.used')}</th>
                <th scope="col">{liveT('srv.volumes')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.pool.name}>
                  <td>
                    <span className={styles.mono}>{r.pool.name}</span>{' '}
                    <span className={styles.kind}>{r.pool.type}</span>
                  </td>
                  <td>
                    <StateCell tone={r.state} text={r.stateText} />
                  </td>
                  <td className={`${styles.mono} ${styles.muted}`} style={{ fontSize: 12.5 }}>
                    {r.pool.path ?? DASH}
                  </td>
                  <td style={{ minWidth: 180 }}>
                    <span className={styles.num}>{r.usedText}</span>
                    <UseBar pct={r.usedPct} />
                  </td>
                  <td className={styles.num}>{r.pool.volumes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty>{liveT('srv.libvirtHasNoStoragePoolsOn')}</Empty>
        )}
        <div className={styles.cardNote}>{t('lv.poolsByVirsh')}</div>
      </Card>
      {rows.length && manage ? <VolumesCard burrow={burrow} detail={detail} canChange={access.can} /> : null}
      {manage ? <LvImagesCard burrow={burrow} detail={detail} canChange={access.can} /> : null}
      <StorageTab burrow={burrow} detail={detail} />
    </>
  );
}

const usedByWords = (ids: readonly string[], guests: readonly HostGuest[]) =>
  ids.map((id) => guests.find((g) => g.id === id)?.name ?? id.replace(/^libvirt:/, ''));

type VolDialog = { kind: 'new' } | { kind: 'grow' | 'delete'; vol: LibvirtVolume } | null;

function VolumesCard({
  burrow,
  detail,
  canChange,
}: {
  burrow: string;
  detail: HostServerDetail;
  canChange: boolean;
}) {
  const { t } = useWebI18n();
  const [, set] = useThingSearch();
  const pools = (detail.libvirt?.pools ?? []).filter((p) => p.active);
  const [picked, setPicked] = useState('');
  const pool = picked || pools[0]?.name || '';
  const [dialog, setDialog] = useState<VolDialog>(null);
  const list = useHostManageRead(
    pool
      ? {
          params: { burrow, serverId: detail.server.id },
          query: { op: 'content.list', platform: 'libvirt', storage: pool },
        }
      : null,
  );
  const vols = libvirtVolumes(list.data).filter((v) => !isIsoName(v.name));
  const guests = libvirtGuests(detail);
  return (
    <Card
      title={liveT('srv.volumes')}
      meta={list.data ? liveTranslator().tp('srv.volumesOnPool', vols.length, { pool }) : undefined}
      link={
        canChange ? (
          <Button
            size="sm"
            style={{ marginLeft: 'auto' }}
            iconStart={<Icon icon={Plus} size={14} />}
            onClick={() => setDialog({ kind: 'new' })}
          >
            {t('incus.newVolume')}
          </Button>
        ) : undefined
      }
    >
      {pools.length > 1 ? (
        <div className={styles.toolbar}>
          <SegmentedControl
            options={pools.map((p) => ({ value: p.name, label: p.name }))}
            value={pool}
            onChange={setPicked}
            label={liveT('srv.pool')}
            variant="soft"
          />
        </div>
      ) : null}
      {list.error ? (
        <ErrorLine error={list.error} onRetry={() => void list.refetch()} />
      ) : vols.length ? (
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col">{t('lv.volume')}</th>
              <th scope="col">{t('incus.size')}</th>
              <th scope="col">{t('lv.onDisk')}</th>
              <th scope="col">{t('incus.usedBy')}</th>
              <th scope="col">
                <span className={styles.srOnly}>{t('replication.actions')}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {vols.map((v) => {
              const users = usedByWords(v.usedBy, guests);
              return (
                <tr key={v.volid}>
                  <td>
                    <span className={styles.mono}>{v.name}</span>{' '}
                    <span className={styles.kind}>{v.format}</span>
                  </td>
                  <td className={styles.num}>{formatBytesBinary(v.sizeBytes)}</td>
                  <td className={styles.num}>{formatBytesBinary(v.usedBytes)}</td>
                  <td>
                    {v.usedBy.length ? (
                      v.usedBy.map((id, i) => {
                        const g = guests.find((x) => x.id === id);
                        return (
                          <span key={id}>
                            {i ? ', ' : ''}
                            {g ? (
                              <button
                                type="button"
                                className={styles.name}
                                onClick={() => set({ guest: g.id, gtab: 'hardware' })}
                              >
                                {g.name}
                              </button>
                            ) : (
                              <span className={styles.mono}>{users[i]}</span>
                            )}
                          </span>
                        );
                      })
                    ) : (
                      <span className={styles.muted}>{liveT('srv.nothing')}</span>
                    )}
                  </td>
                  <td>
                    {canChange ? (
                      <span className={wq.wqTools}>
                        <button
                          type="button"
                          className={styles.cardLink}
                          onClick={() => setDialog({ kind: 'grow', vol: v })}
                        >
                          {liveT('srv.grow')}
                          <span className={styles.srOnly}> {v.name}</span>
                        </button>
                        <button
                          type="button"
                          className={`${styles.iconBtn} ${wq.wqOff}`}
                          aria-label={liveT('srv.deleteName2', { name: v.name })}
                          title={
                            v.usedBy.length
                              ? liveT('srv.usedByNames', { names: users.join(', ') })
                              : liveT('srv.delete2')
                          }
                          disabled={v.usedBy.length > 0}
                          onClick={() => setDialog({ kind: 'delete', vol: v })}
                        >
                          <Icon icon={Trash2} size={14} />
                        </button>
                      </span>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <Empty>{list.isLoading ? liveT('srv.looking') : liveT('srv.noVolumesOnPoolYet', { pool })}</Empty>
      )}
      {dialog?.kind === 'new' ? (
        <NewVolumeDialog
          burrow={burrow}
          serverId={detail.server.id}
          pool={pool}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'grow' ? (
        <GrowVolumeDialog
          burrow={burrow}
          serverId={detail.server.id}
          pool={pool}
          vol={dialog.vol}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'delete' ? (
        <DeleteVolumeDialog
          burrow={burrow}
          serverId={detail.server.id}
          pool={pool}
          vol={dialog.vol}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </Card>
  );
}

function NewVolumeDialog({
  burrow,
  serverId,
  pool,
  onClose,
}: {
  burrow: string;
  serverId: string;
  pool: string;
  onClose: () => void;
}) {
  const { t } = useWebI18n();
  const [name, setName] = useState('');
  const [size, setSize] = useState('20');
  const [format, setFormat] = useState('qcow2');
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const { send, busy } = useLibvirtManage(burrow, serverId);
  const full =
    name.trim() && !/\.(qcow2|img|raw)$/i.test(name.trim())
      ? `${name.trim()}.${format === 'raw' ? 'img' : 'qcow2'}`
      : name.trim();
  const bad = name ? volumeNameError(full, currentLocale()) : undefined;
  const sizeBad = /^\d+$/.test(size.trim()) && Number(size) >= 1 ? undefined : liveT('srv.wholeGiBAtLeast1');
  return (
    <FormDialog
      title={liveT('srv.newVolumeOnPool', { pool })}
      description={t('lv.newVolumeBody')}
      action={busy ? liveT('srv.making') : liveT('srv.makeIt')}
      busy={busy}
      disabled={!name.trim() || !!bad || !!sizeBad}
      error={error}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          setFields({});
          const out = await send({
            op: 'volume.create',
            params: { pool, name: full, size: `${size.trim()}GiB`, format },
            name: full,
            done: liveT('srv.madeFullOnPool', { name: full, pool }),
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
        placeholder="web-data"
        error={bad ?? fields.name}
        hint={full && full !== name.trim() ? liveT('srv.savedAsFull', { full }) : undefined}
        onChange={(e) => setName(e.target.value)}
      />
      <div className={styles.formRow}>
        <TextField
          label={liveT('srv.sizeGiB')}
          inputMode="numeric"
          value={size}
          error={sizeBad ?? fields.size}
          onChange={(e) => setSize(e.target.value)}
        />
        <SelectField
          label={liveT('srv.format')}
          options={[
            { value: 'qcow2', label: liveT('srv.qcow2SnapshotsGrowsAsItFills') },
            { value: 'raw', label: liveT('srv.rawTakesItsWholeSizeNow') },
          ]}
          value={format}
          onChange={(e) => setFormat(e.target.value)}
        />
      </div>
    </FormDialog>
  );
}

function GrowVolumeDialog({
  burrow,
  serverId,
  pool,
  vol,
  onClose,
}: {
  burrow: string;
  serverId: string;
  pool: string;
  vol: LibvirtVolume;
  onClose: () => void;
}) {
  const now = Math.ceil((vol.sizeBytes ?? 0) / 1024 ** 3);
  const [size, setSize] = useState(String(now + 10));
  const [error, setError] = useState<string | null>(null);
  const { send, busy } = useLibvirtManage(burrow, serverId);
  const n = Number(size);
  const bad = !/^\d+$/.test(size.trim())
    ? liveT('srv.wholeGiB')
    : n <= now
      ? liveT('srv.moreThanNowGiBVolumesOnly', { now })
      : undefined;
  return (
    <FormDialog
      title={liveT('srv.growName', { name: vol.name })}
      description={liveT('srv.itsSizeNowTheVMUsing', { size: formatBytesBinary(vol.sizeBytes) })}
      action={busy ? liveT('srv.growing') : liveT('srv.grow2')}
      busy={busy}
      disabled={!!bad}
      error={error}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          const out = await send({
            op: 'volume.resize',
            params: { pool, volume: vol.name, size: `${size.trim()}GiB` },
            name: vol.name,
            done: liveT('srv.volIsSizeNow', { name: vol.name, size: size.trim() }),
          });
          if (out.ok) onClose();
          else setError(out.fields.size ?? out.message);
        })()
      }
    >
      <TextField
        label={liveT('srv.newSizeGiB')}
        inputMode="numeric"
        value={size}
        autoFocus
        error={bad}
        onChange={(e) => setSize(e.target.value)}
      />
    </FormDialog>
  );
}

function DeleteVolumeDialog({
  burrow,
  serverId,
  pool,
  vol,
  onClose,
}: {
  burrow: string;
  serverId: string;
  pool: string;
  vol: LibvirtVolume;
  onClose: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const { send, busy } = useLibvirtManage(burrow, serverId);
  return (
    <FormDialog
      title={liveT('srv.deleteName', { name: vol.name })}
      description={liveT('srv.itsRemovedFromPoolWithEverything', { pool })}
      action={busy ? liveT('srv.deleting') : liveT('srv.deleteVolume')}
      serious
      busy={busy}
      error={error}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          const out = await send({
            op: 'volume.delete',
            params: { pool, volume: vol.name },
            confirm: true,
            name: vol.name,
            done: liveT('srv.deletedName', { name: vol.name }),
          });
          if (out.ok) onClose();
          else setError(out.message);
        })()
      }
    />
  );
}

/* ISO images ------------------------------------------------------------------------------------------ */

/** The ISO images of every pool and of Unraid's ISO folder, with Download from a link… and Delete…. */
export function LvImagesCard({
  burrow,
  detail,
  canChange,
}: {
  burrow: string;
  detail: HostServerDetail;
  canChange: boolean;
}) {
  const { t } = useWebI18n();
  const [, set] = useThingSearch();
  const lv = detail.libvirt;
  const places = isoTargets(lv, currentLocale());
  const [download, setDownload] = useState(false);
  const [remove, setRemove] = useState<LibvirtVolume | null>(null);
  const guests = libvirtGuests(detail);
  return (
    <Card
      title={t('lv.isoImages')}
      meta={t('lv.isoImagesMeta')}
      link={
        canChange && places.length ? (
          <Button
            size="sm"
            style={{ marginLeft: 'auto' }}
            iconStart={<Icon icon={Download} size={14} />}
            onClick={() => setDownload(true)}
          >
            {t('lv.downloadFromLink')}
          </Button>
        ) : undefined
      }
    >
      <ImagesTable
        burrow={burrow}
        serverId={detail.server.id}
        places={places.map((p) => p.value)}
        guests={guests}
        canChange={canChange}
        onOpen={(id) => set({ guest: id, gtab: 'hardware' })}
        onDelete={setRemove}
      />
      {download ? (
        <IsoDownloadDialog
          burrow={burrow}
          serverId={detail.server.id}
          detail={detail}
          onClose={() => setDownload(false)}
        />
      ) : null}
      {remove ? (
        <DeleteIsoDialog
          burrow={burrow}
          serverId={detail.server.id}
          iso={remove}
          onClose={() => setRemove(null)}
        />
      ) : null}
    </Card>
  );
}

/** One `content.list` per pool (and the ISO folder): each place's images in one table. */
function ImagesTable({
  burrow,
  serverId,
  places,
  guests,
  canChange,
  onOpen,
  onDelete,
}: {
  burrow: string;
  serverId: string;
  places: string[];
  guests: readonly HostGuest[];
  canChange: boolean;
  onOpen: (guestId: string) => void;
  onDelete: (v: LibvirtVolume) => void;
}) {
  const { t } = useWebI18n();
  if (!places.length) return <Empty>{liveT('srv.libvirtHasNowhereToKeepISO')}</Empty>;
  return (
    <table className={styles.table}>
      <thead>
        <tr>
          <th scope="col" className={styles.cellMain}>
            {liveT('srv.image')}
          </th>
          <th scope="col" className={styles.dropM}>
            {liveT('srv.where')}
          </th>
          <th scope="col" className={styles.dropS}>
            {liveT('srv.size')}
          </th>
          <th scope="col" className={styles.dropXs}>
            {t('lv.inDriveOf')}
          </th>
          <th scope="col">
            <span className={styles.srOnly}>{liveT('srv.actions')}</span>
          </th>
        </tr>
      </thead>
      {places.map((p) => (
        <ImageRows
          key={p}
          burrow={burrow}
          serverId={serverId}
          place={p}
          guests={guests}
          canChange={canChange}
          onOpen={onOpen}
          onDelete={onDelete}
        />
      ))}
    </table>
  );
}

function ImageRows({
  burrow,
  serverId,
  place,
  guests,
  canChange,
  onOpen,
  onDelete,
}: {
  burrow: string;
  serverId: string;
  place: string;
  guests: readonly HostGuest[];
  canChange: boolean;
  onOpen: (guestId: string) => void;
  onDelete: (v: LibvirtVolume) => void;
}) {
  const { t } = useWebI18n();
  const list = useHostManageRead({
    params: { burrow, serverId },
    query: { op: 'content.list', platform: 'libvirt', storage: place, content: 'iso' },
  });
  const isos = libvirtVolumes(list.data).filter((v) => place.startsWith('folder:') || isIsoName(v.name));
  return (
    <tbody>
      {list.error ? (
        <tr>
          <td colSpan={5}>
            <ErrorLine error={list.error} onRetry={() => void list.refetch()} />
          </td>
        </tr>
      ) : !list.data ? (
        <tr>
          <td colSpan={5} className={styles.muted}>
            {liveT('srv.lookingOnPlace', { place: storageWord(place, currentLocale()) })}
          </td>
        </tr>
      ) : !isos.length ? (
        <tr>
          <td colSpan={5} className={styles.muted}>
            {liveT('srv.noIsoImagesOnYet', { place: storageWord(place, currentLocale()) })}
          </td>
        </tr>
      ) : (
        isos.map((v) => (
          <tr key={v.volid}>
            <td className={styles.cellMain}>
              <span className={styles.mono} title={v.name}>
                {v.name}
              </span>
            </td>
            <td className={cx(styles.kind, styles.dropM)}>{storageWord(place, currentLocale())}</td>
            <td className={cx(styles.num, styles.dropS)}>{formatBytesBinary(v.sizeBytes)}</td>
            <td className={styles.dropXs}>
              {v.usedBy.length ? (
                v.usedBy.map((id, i) => {
                  const g = guests.find((x) => x.id === id);
                  return (
                    <span key={id}>
                      {i ? ', ' : ''}
                      {g ? (
                        <button type="button" className={styles.name} onClick={() => onOpen(g.id)}>
                          {g.name}
                        </button>
                      ) : (
                        <span className={styles.mono}>{id.replace(/^libvirt:/, '')}</span>
                      )}
                    </span>
                  );
                })
              ) : (
                <span className={styles.muted}>{t('lv.noVm')}</span>
              )}
            </td>
            <td>
              {canChange ? (
                <button
                  type="button"
                  className={`${styles.iconBtn} ${wq.wqOff}`}
                  aria-label={liveT('srv.deleteName2', { name: v.name })}
                  title={v.usedBy.length ? liveT('srv.takeItOutOfTheDrive') : liveT('srv.delete2')}
                  disabled={v.usedBy.length > 0}
                  onClick={() => onDelete(v)}
                >
                  <Icon icon={Trash2} size={14} />
                </button>
              ) : null}
            </td>
          </tr>
        ))
      )}
    </tbody>
  );
}

/** Download an ISO image from a link into a pool or Unraid's ISO folder (the server fetches it; a task). */
export function IsoDownloadDialog({
  burrow,
  serverId,
  detail,
  onClose,
}: {
  burrow: string;
  serverId: string;
  detail: Pick<HostServerDetail, 'libvirt'>;
  onClose: () => void;
}) {
  const { t } = useWebI18n();
  const places = isoTargets(detail.libvirt, currentLocale());
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [named, setNamed] = useState(false);
  const [storage, setStorage] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const { send, busy } = useLibvirtManage(burrow, serverId);
  const filename = named ? name : filenameFromUrl(url);
  const target = storage || places[0]?.value || '';
  const urlBad = url ? downloadUrlError(url, currentLocale()) : undefined;
  const nameBad = filename
    ? isoNameError(filename, currentLocale())
    : url
      ? liveT('srv.giveTheFileAName')
      : undefined;
  return (
    <FormDialog
      title={t('lv.downloadIso')}
      description={t('lv.fetchesItself', { server: serverId })}
      action={busy ? t('incus.starting') : t('incus.download')}
      busy={busy}
      disabled={!url.trim() || !!urlBad || !!nameBad || !target}
      error={error}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          setFields({});
          const out = await send({
            op: 'content.download',
            params: { url: url.trim(), filename: filename.trim(), storage: target },
            name: filename.trim(),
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
        label={liveT('srv.link')}
        mono
        value={url}
        autoFocus
        placeholder="https://cdimage.debian.org/…/debian-13.1.0-amd64-netinst.iso"
        error={urlBad ?? fields.url}
        onChange={(e) => setUrl(e.target.value)}
      />
      <div className={styles.formRow}>
        <TextField
          label={t('lv.saveAs')}
          mono
          value={filename}
          error={(filename || url ? nameBad : undefined) ?? fields.filename}
          onChange={(e) => {
            setNamed(true);
            setName(e.target.value);
          }}
        />
        <SelectField
          label={t('lv.on')}
          options={places.length ? places : [{ value: '', label: t('lv.nowhereToSave') }]}
          value={target}
          error={fields.storage}
          onChange={(e) => setStorage(e.target.value)}
        />
      </div>
    </FormDialog>
  );
}

function DeleteIsoDialog({
  burrow,
  serverId,
  iso,
  onClose,
}: {
  burrow: string;
  serverId: string;
  iso: LibvirtVolume;
  onClose: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const { send, busy } = useLibvirtManage(burrow, serverId);
  return (
    <FormDialog
      title={liveT('srv.deleteName', { name: iso.name })}
      description={liveT('srv.theImageIsRemovedFromThe')}
      action={busy ? liveT('srv.deleting') : liveT('srv.delete2')}
      serious
      busy={busy}
      error={error}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          const out = await send({
            op: 'content.delete',
            params: { volume: iso.volid },
            confirm: true,
            name: iso.name,
          });
          if (out.ok) onClose();
          else setError(out.message);
        })()
      }
    />
  );
}
