/**
 * Settings → This Whombat → Whombat Home on a Whombat that speaks Home API 2 (docs/decisions/home.md): the Home boxes
 * this Whombat carries for its owner. Each shows its name, its key, whether the link is up, the owner's role there and
 * what the Home box lets this Whombat do, with Open, the backups it keeps (each with Delete) and Remove, which says
 * first that the person stays on the Home box. A join still waiting says it waits for the Home box owner's yes. Add a
 * Whombat Home joins another through this Whombat. Only the Whombat's owner sees what it carries: everyone links their
 * own Whombat.
 */
import { useMutation, useQuery } from '@tanstack/react-query';
import { homeBackupsView, homeSetupWords, homeSince } from '@whombat/client/home-box';
import type { WhombatHomeApi } from '@whombat/client/home-box/v2';
import {
  fillWords,
  homeAppErrorText,
  homeBoxAppWords,
  jobsLine,
  type LinkedBox,
} from '@whombat/client/home-box-app';
import { Archive, House } from 'lucide-react';
import { type ReactNode, useId, useMemo, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { StatusDot } from '../../components/StatusDot';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import { useLocaleWords } from '../../i18n/words';
import hb from '../homeBox/HomeBox.module.css';
import { AddBoxDialog } from './AddBoxDialog';
import { useHomeBoxEntries, useHomeHub, useOpenHomeBox } from './context';
import type { HomeBoxHub } from './hub';

type Words = ReturnType<typeof homeBoxAppWords>;

/** `NHZRP 4ZBFM 2NR2L`: the part of a key's fingerprint people compare. */
function shortKey(fingerprint: string): string {
  return fingerprint.split('-').slice(0, 3).join(' ');
}

const boxesKey = (device: string) => ['whombatHome', device, 'boxes'] as const;
const backupsKey = (device: string, box: string) => ['whombatHome', device, 'backups', box] as const;

export function WhombatHomeLinks({ device }: { device: string }) {
  const hub = useHomeHub();
  // The Whombat's list changes with the hub (its session coming back, an update).
  useHomeBoxEntries(hub);
  const { tag } = useWebI18n();
  const words = useMemo(() => homeBoxAppWords(tag), [tag]);
  const w = words.whombat;
  const whombat = hub?.whombats().find((x) => x.device === device) ?? null;
  const name = hub?.whombatName(device) ?? whombat?.name ?? '';
  const owner = whombat?.owner ?? false;
  const speaks = whombat?.speaksHome ?? false;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new client only when who may ask changes
  const api = useMemo(() => hub?.whombatApi(device) ?? null, [hub, device, owner, speaks]);
  const boxes = useQuery({
    queryKey: boxesKey(device),
    queryFn: () => (api as WhombatHomeApi).call('boxes', {}),
    enabled: api !== null,
    retry: false,
  });
  const [adding, setAdding] = useState(false);

  let body: ReactNode = null;
  if (whombat && !speaks) {
    body = <Quiet line={fillWords(w.update, { whombat: name })} />;
  } else if (!api || !hub) {
    body = <Quiet line={fillWords(w.ownersOnly, { whombat: name })} />;
  } else if (boxes.isError) {
    body = (
      <div className={hb.card} data-whombat-home="error">
        <div className={hb.quietRow}>
          <span className={hb.quietText} role="alert">
            {w.loadError}
          </span>
          <Button size="sm" onClick={() => void boxes.refetch()}>
            {w.retry}
          </Button>
        </div>
      </div>
    );
  } else if (boxes.data && boxes.data.boxes.length === 0) {
    body = <Quiet line={fillWords(w.none, { whombat: name })} />;
  } else if (boxes.data) {
    body = boxes.data.boxes.map((box) => (
      <LinkCard
        key={box.box}
        box={box}
        api={api}
        hub={hub}
        device={device}
        whombat={name}
        w={words}
        onUnlinked={() => void boxes.refetch()}
      />
    ));
  }

  return (
    <div className={hb.page} data-whombat-home-links="">
      {api ? <p className={hb.owners}>{fillWords(w.lead, { whombat: name })}</p> : null}
      {body}
      {api ? (
        <div>
          <Button variant="primary" onClick={() => setAdding(true)} data-whombat-home-add="">
            {w.add}
          </Button>
        </div>
      ) : null}
      <AddBoxDialog
        open={adding}
        start="home"
        device={device}
        onClose={() => {
          setAdding(false);
          void boxes.refetch();
        }}
      />
    </div>
  );
}

function Quiet({ line }: { line: string }) {
  return (
    <div className={hb.card} data-whombat-home="quiet">
      <div className={hb.unpairedRow}>
        <span className={hb.tile} aria-hidden="true">
          <Icon icon={House} size={18} />
        </span>
        <span className={hb.unpairedText}>
          <span className={hb.unpairedLine}>{line}</span>
        </span>
      </div>
    </div>
  );
}

/** One Home box this Whombat carries (or a join of the owner's that waits for the Home box owner's yes). */
function LinkCard({
  box,
  api,
  hub,
  device,
  whombat,
  w,
  onUnlinked,
}: {
  box: LinkedBox;
  api: WhombatHomeApi;
  hub: HomeBoxHub;
  device: string;
  whombat: string;
  w: Words;
  onUnlinked: () => void;
}) {
  const { tag } = useWebI18n();
  const o = { locale: tag };
  const openHomeBox = useOpenHomeBox();
  const titleId = useId();
  const [unlinking, setUnlinking] = useState(false);
  const linked = box.state === 'linked' ? box : null;
  const home = linked?.name ?? shortKey(box.fingerprint);
  const up = linked?.link.state === 'connected';

  return (
    <section
      className={hb.card}
      aria-labelledby={titleId}
      data-whombat-home-box={box.box}
      data-whombat-home-state={box.state}
    >
      <div className={hb.head}>
        <span className={hb.tile} aria-hidden="true">
          <Icon icon={House} size={18} />
        </span>
        <span className={hb.headText}>
          <h2 id={titleId} className={hb.headTitle}>
            {home}
          </h2>
          <small className={hb.headMeta}>
            {linked
              ? [
                  shortKey(box.fingerprint),
                  fillWords(w.settings.you, { role: w.roles.asWord[linked.you.role] }),
                ].join(' · ')
              : box.state === 'waiting_approval'
                ? fillWords(w.whombat.waiting, { time: homeSince(box.until, o) })
                : null}
          </small>
        </span>
        {linked ? (
          <span
            className={cx(hb.chip, up ? hb.ok : hb.warn)}
            role="status"
            data-whombat-home-link={linked.link.state}
          >
            <StatusDot tone={up ? 'ok' : 'warn'} size={7} label={null} />
            {up
              ? w.whombat.connected
              : fillWords(w.whombat.unreachable, { when: homeSince(linked.link.since, o) })}
          </span>
        ) : null}
      </div>
      {linked ? (
        <dl className={hb.rows}>
          <div className={hb.row} data-whombat-home-row="jobs">
            <dt className={hb.rowLabel}>{w.people.jobs}</dt>
            <dd className={hb.rowText}>
              {fillWords(w.whombat.does, { jobs: jobsLine(linked.jobs, tag) ?? w.jobs.noneYours })}
            </dd>
          </div>
          <KeptBackups api={api} device={device} box={box.box} />
        </dl>
      ) : null}
      <div className={hb.actionBar}>
        {linked ? (
          <Button variant="primary" onClick={() => openHomeBox(box.box)} data-whombat-home-open="">
            {w.whombat.open}
          </Button>
        ) : (
          <span />
        )}
        <Button className={hb.danger} onClick={() => setUnlinking(true)} data-whombat-home-unlink="">
          {fillWords(w.whombat.unlink, { whombat })}
        </Button>
      </div>
      <UnlinkDialog
        open={unlinking}
        box={box.box}
        home={home}
        whombat={whombat}
        api={api}
        w={w}
        onClose={() => setUnlinking(false)}
        onDone={() => {
          setUnlinking(false);
          hub.refresh();
          onUnlinked();
        }}
      />
    </section>
  );
}

/** The Home box's sealed backups this Whombat keeps, newest first, each with Delete; nothing when it keeps none. */
function KeptBackups({ api, device, box }: { api: WhombatHomeApi; device: string; box: string }) {
  const { tag } = useWebI18n();
  const t = useLocaleWords(homeSetupWords).backups;
  const backups = useQuery({
    queryKey: backupsKey(device, box),
    queryFn: () => api.call('backups', { box }),
    retry: false,
  });
  const [deleting, setDeleting] = useState<{ name: string; when: string } | null>(null);
  if (!backups.data || backups.data.backups.length === 0) return null;
  const view = homeBackupsView(backups.data, { locale: tag });
  return (
    <div className={hb.row} data-whombat-home-row="backups">
      <dt className={hb.rowLabel}>{t.title}</dt>
      <dd className={hb.rowText}>
        <small className={hb.rowSmall}>{view.summary}</small>
        <ul className={hb.backupList} aria-label={t.title}>
          {view.rows.map((r) => (
            <li key={r.name} className={hb.backupRow}>
              <span className={hb.backupWhen}>
                <Icon icon={Archive} size={14} />
                {fillWords(t.row, { when: r.when, size: r.size })}
                {r.newest ? <span className={hb.newest}>{t.newest}</span> : null}
              </span>
              <button
                type="button"
                className={cx(hb.rowAction, hb.rowActionSmall)}
                aria-label={fillWords(t.deleteLabel, { when: r.when })}
                onClick={() => setDeleting({ name: r.name, when: r.when })}
              >
                {t.delete}
              </button>
            </li>
          ))}
        </ul>
        <DeleteBackupDialog
          api={api}
          box={box}
          backup={deleting}
          onClose={() => setDeleting(null)}
          onDone={() => {
            setDeleting(null);
            void backups.refetch();
          }}
        />
      </dd>
    </div>
  );
}

function DeleteBackupDialog({
  api,
  box,
  backup,
  onClose,
  onDone,
}: {
  api: WhombatHomeApi;
  box: string;
  backup: { name: string; when: string } | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const { tag } = useWebI18n();
  const t = useLocaleWords(homeSetupWords).backups;
  const toast = useToast();
  const remove = useMutation({ mutationFn: (name: string) => api.call('backups.delete', { box, name }) });
  const close = () => {
    if (remove.isPending) return;
    remove.reset();
    onClose();
  };
  return (
    <Modal
      open={backup !== null}
      onOpenChange={(next) => (next ? undefined : close())}
      padded={false}
      className={hb.dialog}
    >
      <div data-whombat-home-delete-dialog="">
        <ModalTitle className={hb.dialogTitle}>{t.deleteTitle}</ModalTitle>
        <p className={hb.dialogText}>{fillWords(t.deleteText, { when: backup?.when ?? '' })}</p>
        {remove.isError ? (
          <p className={hb.problem} role="alert">
            {homeAppErrorText(remove.error, { locale: tag })}
          </p>
        ) : null}
        <div className={hb.dialogButtons}>
          <Button size="lg" onClick={close}>
            {t.cancel}
          </Button>
          <Button
            size="lg"
            variant="primary"
            className={hb.dangerFill}
            disabled={remove.isPending || !backup}
            onClick={() =>
              backup &&
              remove.mutate(backup.name, {
                onSuccess: () => {
                  toast.show(t.deleted);
                  remove.reset();
                  onDone();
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

/** Remove this Home box from this Whombat?: the person stays on it, and so does everyone else; its backups stay. */
function UnlinkDialog({
  open,
  box,
  home,
  whombat,
  api,
  w,
  onClose,
  onDone,
}: {
  open: boolean;
  box: string;
  home: string;
  whombat: string;
  api: WhombatHomeApi;
  w: Words;
  onClose: () => void;
  onDone: () => void;
}) {
  const { tag } = useWebI18n();
  const unlink = useMutation({ mutationFn: () => api.call('unlink', { box }) });
  const close = () => {
    if (unlink.isPending) return;
    unlink.reset();
    onClose();
  };
  return (
    <Modal
      open={open}
      onOpenChange={(next) => (next ? undefined : close())}
      padded={false}
      className={hb.dialog}
    >
      <div data-whombat-home-unlink-dialog="">
        <ModalTitle className={hb.dialogTitle}>
          {fillWords(w.whombat.unlinkTitle, { home, whombat })}
        </ModalTitle>
        <p className={hb.dialogText}>{fillWords(w.whombat.unlinkLine, { home, whombat })}</p>
        {unlink.isError ? (
          <p className={hb.problem} role="alert">
            {homeAppErrorText(unlink.error, { locale: tag })}
          </p>
        ) : null}
        <div className={hb.dialogButtons}>
          <Button size="lg" onClick={close}>
            {w.whombat.cancel}
          </Button>
          <Button
            size="lg"
            variant="primary"
            className={hb.dangerFill}
            disabled={unlink.isPending}
            onClick={() => unlink.mutate(undefined, { onSuccess: onDone })}
            data-whombat-home-unlink-confirm=""
          >
            {w.whombat.unlinkConfirm}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
