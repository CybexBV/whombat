/**
 * Managing dashboards (decisions 21–23): every dashboard this person may see with whose it is, Make it my start, Open
 * and, for who may change it, Rename, Edit, Share or Only me and Delete (which asks first); and Bring in a dashboard
 * from Home Assistant, a page of the move with its kicker, whose result lists what wasn't copied and why and leads to
 * the AI move for the rest.
 */
import { Link, useNavigate } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import type { DashboardsBringInOutput, HaDashboard } from '@whombat/client/home-box-app';
import {
  dashDraftNew,
  dashDraftSave,
  dashFullText,
  dashManageRows,
  type HomeDashboardWords,
  homeAppError,
  homeDashboardWords,
} from '@whombat/client/home-box-app';
import {
  useHomeDashboardBringIn,
  useHomeDashboardChange,
  useHomeDashboardDelete,
  useHomeDashboardSave,
  useHomeDashboardStart,
  useHomeDashboards,
  useHomeHaDashboards,
  useHomePeople,
} from '@whombat/client/home-box-app/react';
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  Check,
  ChevronLeft,
  Copy,
  Ellipsis,
  Info,
  LayoutDashboard,
  Plus,
  Sparkles,
  Star,
  Users,
} from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { useRowMenu } from '../../app/shell/ContextMenu';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import type { HomeBoxHere } from '../homeBoxApp/context';
import { HaMark } from '../homeBoxApp/HomeMigrateBits';
import { MoveAsk } from '../homeBoxApp/MoveQuestion';
import { Aic } from './dashParts';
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
  const change = useHomeDashboardChange(here.app);
  const resave = (id: string, c: { name?: string; shared?: boolean }) => change.mutateAsync({ id, ...c });
  const menu = useRowMenu();
  const toast = useToast();
  const navigate = useNavigate();
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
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
            {admin ? (
              <Link to={`${here.base}/dashboards/bring-in` as never} className={s.btn} data-dash-bring-in="">
                <Icon icon={Copy} size={16} />
                {m.bringIn}
              </Link>
            ) : null}
            <button type="button" className={cx(s.btn, s.btnPri)} onClick={create} disabled={save.isPending}>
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
              <Aic icon={LayoutDashboard} size="sm" off />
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
                                    void resave(r.id, { shared: !r.shared }).catch(failedAs(!r.shared)),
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
        <p className={s.quiet}>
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

/* Bring in a dashboard -------------------------------------------------------------------------------------------- */

const shortDay = (at: string, o: HomeViewOptions) =>
  new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    day: 'numeric',
    month: 'long',
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  }).format(new Date(at));

export function HomeDashboardsBringIn({ here, o }: { here: HomeBoxHere; o: HomeViewOptions }) {
  const w = homeDashboardWords(o.locale);
  const b = w.bringIn;
  const ha = useHomeHaDashboards(here.app);
  const bring = useHomeDashboardBringIn(here.app);
  const nameId = useId();
  const [picked, setPicked] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [shared, setShared] = useState(true);
  const [done, setDone] = useState<{ out: DashboardsBringInOutput; from: HaDashboard } | null>(null);
  const list = ha.data?.dashboards ?? [];
  const chosen = list.find((d) => d.path === picked) ?? list.find((d) => !d.broughtIn) ?? list[0] ?? null;
  const shownName = name ?? chosen?.title ?? '';

  if (done) return <BringInDone here={here} w={w} done={done} />;
  return (
    <div className={s.root}>
      <div className={cx(ms.page, ms.wz)}>
        <p className={ms.kick}>
          <HaMark size={14} />
          {b.kicker}
        </p>
        <div className={ms.ptop}>
          <h1>{b.title}</h1>
        </div>
        <p className={ms.lead}>{b.lead}</p>
        <div className={ms.body}>
          <div className={s.card}>
            <div className={s.ch}>
              <h3>{b.which}</h3>
            </div>
            {ha.isError ? (
              <p className={cx(s.pad, ms.error)}>{b.readFailed}</p>
            ) : list.length === 0 && ha.data ? (
              <p className={cx(s.pad, s.quiet)}>{b.none}</p>
            ) : (
              <div role="radiogroup" aria-label={b.which}>
                {list.map((d) => {
                  const on = chosen?.path === d.path;
                  return (
                    // biome-ignore lint/a11y/useSemanticElements: a whole card to tap, with its radio drawn like the mock's
                    <button
                      key={d.path}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      className={ms.pick}
                      onClick={() => {
                        setPicked(d.path);
                        setName(null);
                      }}
                    >
                      <span className={cx(ms.radio, on && ms.radioOn)} aria-hidden="true" />
                      <span className={s.tx}>
                        <b>{d.title}</b>
                        <small>
                          {b.views(d.views, { c: d.cards })}
                          {d.customCards > 0 ? ` · ${b.custom(d.customCards)}` : ''} ·{' '}
                          <span className={ms.mono}>
                            {d.path}
                            {d.path === 'lovelace' ? ` · ${b.default}` : ''}
                          </span>
                        </small>
                        {d.broughtIn ? (
                          <small>{fill(b.already, { day: shortDay(d.broughtIn, o) })}</small>
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          <div className={s.card}>
            <div className={ms.formrow}>
              <label htmlFor={nameId}>{b.name}</label>
              <input
                id={nameId}
                className={ms.field}
                value={shownName}
                maxLength={80}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className={ms.formrow}>
              <b>{b.whoSees}</b>
              <span>
                {/* biome-ignore lint/a11y/useSemanticElements: two toggle buttons, not a fieldset of inputs */}
                <span className={ms.segc} role="group" aria-label={b.whoSees}>
                  <button type="button" aria-pressed={shared} onClick={() => setShared(true)}>
                    <Icon icon={Users} size={15} />
                    {b.everyone}
                  </button>
                  <button type="button" aria-pressed={!shared} onClick={() => setShared(false)}>
                    {b.onlyMe}
                  </button>
                </span>
              </span>
            </div>
          </div>
        </div>
        <div className={ms.foot}>
          <span className={ms.note2}>{b.note}</span>
          <Link to={`${here.base}/dashboards` as never} className={cx(s.btn, ms.btnLg)}>
            {b.cancel}
          </Link>
          <button
            type="button"
            className={cx(s.btn, s.btnPri, ms.btnLg)}
            disabled={!chosen || bring.isPending || !shownName.trim()}
            onClick={() =>
              chosen &&
              bring.mutate(
                { dashboard: chosen.path, name: shownName.trim(), shared },
                { onSuccess: (out) => setDone({ out, from: chosen }) },
              )
            }
          >
            {bring.isPending ? b.going : b.go}
          </button>
        </div>
        {bring.isError ? (
          <p className={ms.error}>
            {homeAppError(bring.error)?.code === 'full'
              ? dashFullText(shared, here.state.phase === 'open' ? here.state.api : here.version, o)
              : w.manage.failed}
          </p>
        ) : null}
      </div>
    </div>
  );
}

function BringInDone({
  here,
  w,
  done,
}: {
  here: HomeBoxHere;
  w: HomeDashboardWords;
  done: { out: DashboardsBringInOutput; from: HaDashboard };
}) {
  const b = w.bringIn;
  const m = w.manage;
  const { out, from } = done;
  const copied = Math.max(0, from.cards - out.notCopied.length);
  // Offered, never done for them: a start is each person's own choice, and nobody else's Home changes.
  const list = useHomeDashboards(here.app);
  const start = useHomeDashboardStart(here.app);
  const toast = useToast();
  const isStart = list.data?.start === out.dashboard.id;
  return (
    <div className={s.root}>
      <div className={cx(ms.page, ms.wz)}>
        <p className={ms.kick}>
          <HaMark size={14} />
          {b.kicker}
        </p>
        <div className={ms.ptop}>
          <h1>{b.title}</h1>
        </div>
        <div className={ms.body}>
          <div className={ms.okbanner} role="status">
            <span className={ms.tick}>
              <Icon icon={Check} size={18} />
            </span>
            <div>
              <b>{fill(b.doneTitle, { name: out.dashboard.name })}</b>
              <p>{b.doneText(out.dashboard.pages.length, { copied, cards: from.cards })}</p>
            </div>
          </div>
          {out.notCopied.length > 0 ? (
            <div className={s.card}>
              <div className={s.ch}>
                <div>
                  <h3>{fill(b.notCopied, { n: out.notCopied.length })}</h3>
                  <small>{b.notCopiedSub}</small>
                </div>
              </div>
              {out.notCopied.map((n, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: one card may be left out twice for different reasons
                <div key={`${n.what}-${i}`} className={ms.nc} data-dash-not-copied="">
                  <span className={ms.mono}>{n.what}</span>
                  <span className={ms.why}>{b.why[n.why]}</span>
                </div>
              ))}
            </div>
          ) : null}
          {out.notCopied.length > 0 ? (
            <div className={cx(s.card, ms.aicard)}>
              <Aic icon={Sparkles} size="sm" />
              <div>
                <b>{b.aiTitle}</b>
                <p>{b.aiText}</p>
                <Link
                  to={`${here.base}/migrate` as never}
                  search={{ sort: true } as never}
                  className={s.btn}
                  data-dash-ai-move=""
                >
                  {b.aiGo}
                </Link>
              </div>
            </div>
          ) : null}
        </div>
        <div className={ms.foot}>
          <Link to={`${here.base}/dashboards` as never} className={s.btn}>
            {w.manage.title}
          </Link>
          <span className={s.spacer} />
          {/* 2.22, the owner and admins with a Chat: help making the copy more like the old one. */}
          <MoveAsk
            start={{ kind: 'dashboard' }}
            layout={{ pages: out.dashboard.pages, madeBy: out.dashboard.madeBy, notCopied: out.notCopied }}
          />
          {isStart ? (
            <span className={ms.chipOk} data-dash-brought-start="">
              <Icon icon={Star} size={13} />
              {m.yourStart}
            </span>
          ) : list.data ? (
            <button
              type="button"
              className={s.btn}
              disabled={start.isPending}
              onClick={() => start.mutate(out.dashboard.id, { onError: () => toast.show(m.failed) })}
              data-dash-make-start={out.dashboard.id}
            >
              {m.makeStart}
            </button>
          ) : null}
          <Link to={`${here.base}/dashboards/${out.dashboard.id}` as never} className={cx(s.btn, s.btnPri)}>
            {b.open}
          </Link>
        </div>
      </div>
    </div>
  );
}
