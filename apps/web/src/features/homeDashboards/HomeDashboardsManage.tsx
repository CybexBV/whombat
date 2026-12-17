/**
 * Managing dashboards (decisions 21–23, HOM-287): every dashboard this person may see with whose it is, Make it my
 * start, Open and, for who may change it, Rename, Edit, Share or Only me and Delete (which asks first). A dashboard
 * from Home Assistant isn't copied here: the move brings in each person's favourites instead.
 */
import { Link, useNavigate } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  dashDraftNew,
  dashDraftSave,
  dashFullText,
  dashLayoutWords,
  dashManageRows,
  type HomeDashboardWords,
  homeAppError,
  homeDashboardLayoutSpoken,
  homeDashboardWidgetsSpoken,
  homeDashboardWords,
} from '@whombat/client/home-box-app';
import {
  useDashboardLayout,
  useHomeDashboardChange,
  useHomeDashboardDelete,
  useHomeDashboardSave,
  useHomeDashboardStart,
  useHomeDashboards,
  useHomePeople,
} from '@whombat/client/home-box-app/react';
import { ChevronLeft, Ellipsis, Info, Plus, Star } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { useRowMenu } from '../../app/shell/ContextMenu';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import type { HomeBoxHere } from '../homeBoxApp/context';
import s from './HomeDashboards.module.css';
import ms from './HomeDashboardsManage.module.css';

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

export function HomeDashboardsManage({ here, o }: { here: HomeBoxHere; o: HomeViewOptions }) {
  const w = homeDashboardWords(o.locale);
  const m = w.manage;
  const list = useHomeDashboards(here.app);
  const people = useHomePeople(here.app);
  const start = useHomeDashboardStart(here.app);
  const del = useHomeDashboardDelete(here.app);
  const save = useHomeDashboardSave(here.app);
  const layout = useDashboardLayout(here, o.locale);
  const change = useHomeDashboardChange(here.app);
  const resave = (id: string, c: { name?: string; shared?: boolean }) => change.mutateAsync({ id, ...c });
  const menu = useRowMenu();
  const toast = useToast();
  const navigate = useNavigate();
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [sharing, setSharing] = useState<{ id: string; shared: boolean } | null>(null);
  const [deleting, setDeleting] = useState<{ id: string; name: string } | null>(null);
  const role = here.role;
  const admin = role === 'owner' || role === 'admin';
  const names = new Map((people.data?.people ?? []).map((p) => [p.person, p.name] as const));
  const rows = list.data ? dashManageRows(list.data, names, role, o) : [];
  const api = here.state.phase === 'open' ? here.state.api : here.version;
  // `full` says which limit a new or re-shared dashboard reached: the shared ones, or the person's own.
  const failedAs = (shared: boolean) => (e: unknown) =>
    toast.show(homeAppError(e)?.code === 'full' ? dashFullText(shared, api, o) : m.failed);
  const failed = failedAs(false);
  const edit = (id: string) => void navigate({ to: `${here.base}/dashboards/${id}/edit` as never });

  const createLayout = (style?: 'everyday') =>
    layout.mutate(style, {
      onSuccess: (d) => void navigate({ to: `${here.base}/dashboards/${d.id}` as never }),
      onError: failed,
    });
  const create = () => {
    const draft = dashDraftNew(m.newName, w.edit.firstPage, false, api);
    save.mutate(dashDraftSave(draft), { onSuccess: (d) => edit(d.id), onError: failed });
  };

  return (
    <div className={s.root}>
      <div className={ms.page}>
        <Link to={here.base as never} className={s.back}>
          <Icon icon={ChevronLeft} size={16} />
          {w.top.home}
        </Link>
        <div className={ms.ptop}>
          <h1>{m.title}</h1>
          <div className={ms.acts}>
            {homeDashboardLayoutSpoken(api) ? (
              <button
                type="button"
                className={s.btn}
                onClick={() => createLayout('everyday')}
                disabled={save.isPending || layout.isPending}
                data-dash-everyday
              >
                {dashLayoutWords(o.locale).everydayCreate}
              </button>
            ) : null}
            {homeDashboardWidgetsSpoken(api) ? (
              <button
                type="button"
                className={s.btn}
                onClick={() => createLayout()}
                disabled={save.isPending || layout.isPending}
                data-dash-layout
              >
                {dashLayoutWords(o.locale).create}
              </button>
            ) : null}
            <button
              type="button"
              className={cx(s.btn, s.btnPri)}
              onClick={create}
              disabled={save.isPending || layout.isPending}
            >
              <Icon icon={Plus} size={16} />
              {m.new}
            </button>
          </div>
        </div>
        <p className={ms.sub}>{m.sub}</p>
        <div className={s.card} style={{ marginTop: 20 }}>
          {rows.length === 0 && list.data ? <p className={cx(ms.dlRow, s.quiet)}>{m.empty}</p> : null}
          {rows.map((r) => (
            <div key={r.id} className={ms.dlRow} data-dash-row={r.id}>
              <span className={s.tx}>
                <b>
                  {r.name}
                  {r.start ? (
                    <span className={ms.chipOk}>
                      <Icon icon={Star} size={13} />
                      {m.yourStart}
                    </span>
                  ) : null}
                </b>
                <small>{r.meta}</small>
              </span>
              <span className={ms.dlActs}>
                {r.start ? null : (
                  <button
                    type="button"
                    className={cx(s.btn, s.btnSm)}
                    disabled={start.isPending}
                    onClick={() => start.mutate(r.id, { onError: failed })}
                  >
                    {m.makeStart}
                  </button>
                )}
                <Link
                  to={(r.start ? here.base : `${here.base}/dashboards/${r.id}`) as never}
                  className={cx(s.btn, s.btnSm)}
                >
                  {m.open}
                </Link>
                {r.mayChange ? (
                  <button
                    type="button"
                    className={cx(s.btn, s.btnSm, s.btnIcon)}
                    aria-haspopup="menu"
                    aria-label={fill(m.moreLabel, { name: r.name })}
                    onClick={(e) =>
                      menu.openFrom(
                        e.currentTarget,
                        r.id,
                        fill(m.moreLabel, { name: r.name }),
                        [
                          { label: m.rename, onSelect: () => setRenaming({ id: r.id, name: r.name }) },
                          { label: m.edit, onSelect: () => edit(r.id) },
                          ...(admin || r.shared
                            ? [
                                {
                                  label: r.shared ? m.makePersonal : m.makeShared,
                                  onSelect: () =>
                                    homeDashboardLayoutSpoken(api)
                                      ? setSharing({ id: r.id, shared: !r.shared })
                                      : void resave(r.id, { shared: !r.shared }).catch(failedAs(!r.shared)),
                                },
                              ]
                            : []),
                          {
                            label: m.delete,
                            danger: true,
                            separated: true,
                            onSelect: () => setDeleting({ id: r.id, name: r.name }),
                          },
                        ],
                        'end',
                      )
                    }
                  >
                    <Icon icon={Ellipsis} size={16} />
                  </button>
                ) : null}
              </span>
            </div>
          ))}
        </div>
        <p className={cx(s.quiet, ms.after)}>
          <Icon icon={Info} size={16} />
          <span>
            {m.none}
            {admin ? '' : ` ${m.memberNote}`}
          </span>
        </p>
        {list.data?.start ? (
          <button
            type="button"
            className={cx(s.btn, s.btnGhost)}
            style={{ marginTop: 8 }}
            onClick={() => start.mutate(null, { onError: failed })}
          >
            {m.noStart}
          </button>
        ) : null}
        {menu.element}
      </div>
      <RenameDialog
        w={w}
        open={renaming}
        onClose={() => setRenaming(null)}
        onSave={async (name) => {
          if (!renaming) return;
          await resave(renaming.id, { name }).catch(failed);
          setRenaming(null);
        }}
      />
      <Modal open={!!sharing} onOpenChange={(open) => !open && setSharing(null)}>
        <div className={cx(s.root, ms.dialog)}>
          <ModalTitle>{sharing?.shared ? m.makeShared : m.makePersonal}</ModalTitle>
          <p>{dashLayoutWords(o.locale).changeAudience}</p>
          <div className={ms.dialogActs}>
            <button type="button" className={s.btn} onClick={() => setSharing(null)}>
              {w.edit.cancel}
            </button>
            <button
              type="button"
              className={cx(s.btn, s.btnPri)}
              disabled={change.isPending}
              onClick={() => {
                if (sharing)
                  change.mutate(sharing, {
                    onSuccess: () => setSharing(null),
                    onError: failedAs(sharing.shared),
                  });
              }}
            >
              {sharing?.shared ? m.makeShared : m.makePersonal}
            </button>
          </div>
        </div>
      </Modal>
      <Modal open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <div className={cx(s.root, ms.dialog)}>
          <ModalTitle>{fill(m.deleteTitle, { name: deleting?.name ?? '' })}</ModalTitle>
          <p>{m.deleteText}</p>
          <div className={ms.dialogActs}>
            <button type="button" className={s.btn} onClick={() => setDeleting(null)}>
              {m.deleteKeep}
            </button>
            <button
              type="button"
              className={cx(s.btn, s.btnBad)}
              disabled={del.isPending}
              onClick={() =>
                deleting && del.mutate(deleting.id, { onSuccess: () => setDeleting(null), onError: failed })
              }
            >
              {m.deleteYes}
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

function RenameDialog({
  w,
  open,
  onClose,
  onSave,
}: {
  w: HomeDashboardWords;
  open: { id: string; name: string } | null;
  onClose: () => void;
  onSave: (name: string) => Promise<void>;
}) {
  const m = w.manage;
  const id = useId();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const shown = useRef<string | null>(null);
  if (open && shown.current !== open.id) {
    shown.current = open.id;
    setName(open.name);
  }
  if (!open && shown.current) shown.current = null;
  const ok = name.trim().length > 0 && name.trim().length <= 80;
  return (
    <Modal open={open !== null} onOpenChange={(o) => !o && onClose()}>
      <form
        className={cx(s.root, ms.dialog)}
        onSubmit={async (e) => {
          e.preventDefault();
          if (!ok) return;
          setBusy(true);
          await onSave(name.trim());
          setBusy(false);
        }}
      >
        <ModalTitle>{fill(m.renameTitle, { name: open?.name ?? '' })}</ModalTitle>
        <label htmlFor={id} className={s.label}>
          {m.name}
        </label>
        <input
          id={id}
          className={ms.field}
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
        />
        <div className={ms.dialogActs}>
          <button type="button" className={s.btn} onClick={onClose}>
            {m.cancel}
          </button>
          <button type="submit" className={cx(s.btn, s.btnPri)} disabled={!ok || busy}>
            {m.save}
          </button>
        </div>
      </form>
    </Modal>
  );
}
