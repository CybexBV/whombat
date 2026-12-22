import { Link } from '@tanstack/react-router';
import { homeBoxWords, type Overview } from '@whombat/client/home-box';
import {
  type DashAllOffView,
  type DashLightSummary,
  type DashRoomGroup,
  dashLightSummary,
  dashLightsOffNote,
  dashOffAction,
  homeDashboardWords,
} from '@whombat/client/home-box-app';
import { useHomeDashboardAct } from '@whombat/client/home-box-app/react';
import { ChevronRight, Lightbulb, LightbulbOff, Moon, Power } from 'lucide-react';
import { Fragment, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalDescription, ModalTitle } from '../../components/Modal';
import { useHomeBase, useHomeBoxHere } from '../homeBoxApp/context';
import { DashboardGroup, RoomDisplay, useRoomDisplay } from './DashboardRooms';
import d from './DashboardRooms.module.css';
import type { DashCtx } from './dashboardSections';
import { readsAhead } from './dashParts';
import s from './HomeDashboards.module.css';

type Action = Pick<DashCtx, 'o' | 'act' | 'press' | 'w'>;

/** Confirm a whole place, never just the lights that happen to be visible on a page. */
export function AllOff({
  off,
  ctx,
  summary,
}: {
  off: DashAllOffView;
  ctx: Action;
  summary?: DashLightSummary;
}) {
  const [asking, setAsking] = useState(false);
  const press = ctx.press?.key === off.off.press ? ctx.press : null;
  const busy = press?.state === 'sending';
  const failed =
    press?.state === 'done' && press.lightsOff ? dashLightsOffNote(press.lightsOff, ctx.o) : null;
  const ask = off.off.ask;
  const label = summary ? ctx.w.overview.turnOff : off.label;
  return (
    <>
      <button
        type="button"
        className={cx(s.btn, s.btnSm, summary && d.power)}
        aria-label={summary ? `${label} · ${summary.title}` : off.spoken}
        aria-haspopup="dialog"
        aria-busy={busy || undefined}
        disabled={busy}
        onClick={() => setAsking(true)}
        data-dash-lights-off={off.off.press}
      >
        <Icon icon={summary ? Power : LightbulbOff} size={16} />
        {label}
      </button>
      {failed ? (
        <span className={s.offline} role="status">
          {failed}
        </span>
      ) : null}
      <Modal open={asking} onOpenChange={setAsking} padded={false} className={s.askBox}>
        <div className={s.ask} data-dash-lights-off-ask={off.off.press}>
          <ModalTitle>{ask.title}</ModalTitle>
          <ModalDescription>{ask.text}</ModalDescription>
          {summary?.rooms.length ? (
            <p>{[...summary.rooms.map((r) => r.name), summary.suffix].filter(Boolean).join(' · ')}</p>
          ) : null}
          <div className={s.askActs}>
            <button type="button" className={cx(s.btn, s.btnLg)} onClick={() => setAsking(false)}>
              {ask.no}
            </button>
            <button
              type="button"
              className={cx(s.btn, s.btnLg, s.btnYes)}
              disabled={busy}
              onClick={() => {
                setAsking(false);
                ctx.act(off.off.press, { kind: 'lightsOff', where: off.off.where });
              }}
              data-dash-lights-off-yes=""
            >
              {ask.yes}
            </button>
          </div>
        </div>
      </Modal>
    </>
  );
}

/** The window lights are decorative. The count, shortcuts and confirmation all use the same overview. */
export function DashboardLights({
  summary,
  canSwitch,
  ctx,
  page,
}: {
  summary: DashLightSummary;
  canSwitch: boolean;
  ctx: Action;
  page: string | null;
}) {
  const { display, nav } = useRoomDisplay();
  const base = useHomeBase();
  const to = page && nav ? nav.link(page) : !nav ? { to: `${base}/rooms`, search: {} } : null;
  const { on, of, title, rooms, suffix } = summary;
  const detail = ctx.w.allLights.sub.replace('{on}', String(on)).replace('{all}', String(of));
  const off = on && canSwitch ? dashOffAction({ home: true }, on, null, ctx.w) : null;
  const first = (
    <>
      <Icon icon={on ? Lightbulb : Moon} size={28} />
      {title}
    </>
  );
  return (
    <section
      className={cx(d.scene, display.illustration && d.art)}
      data-dashboard-lights={Math.min(2, on)}
      aria-label={detail}
    >
      <h2 className={d.total} title={detail}>
        {to ? (
          <Link
            to={to.to as never}
            search={to.search as never}
            {...(page ? readsAhead(nav?.prefetch, page) : {})}
          >
            {first}
            <Icon icon={ChevronRight} size={18} />
          </Link>
        ) : (
          first
        )}
      </h2>
      <div className={d.locations}>
        {rooms.map((r, i) => (
          <Fragment key={r.room}>
            {i > 0 ? <span aria-hidden="true">·</span> : null}
            <Link to={`${base}/rooms/${encodeURIComponent(r.room)}` as never} title={r.name}>
              {r.name}
            </Link>
          </Fragment>
        ))}
        {suffix && to && rooms.length ? (
          <Link to={to.to as never} search={to.search as never}>
            {suffix}
          </Link>
        ) : (
          suffix
        )}
      </div>
      {off ? (
        <div className={d.action}>
          <AllOff ctx={ctx} off={off} summary={summary} />
        </div>
      ) : null}
    </section>
  );
}

export function canSwitchLights(overview: Overview, live: boolean) {
  return live && overview.mode === 'switching' && !overview.pause?.paused;
}

/** Built-in start for people without a saved start. Never write a generated page back to a Home box. */
export function HomeOverviewRooms({
  overview,
  groups,
  o,
  active,
}: {
  overview: Overview;
  groups: DashRoomGroup[];
  o: DashCtx['o'];
  active: boolean;
}) {
  const here = useHomeBoxHere();
  const { act, press } = useHomeDashboardAct(here?.app ?? null);
  const w = homeDashboardWords(o.locale);
  const summary = dashLightSummary(overview, o);
  const canSwitch = canSwitchLights(overview, active && !!here?.role);
  return (
    <RoomDisplay groups={groups} o={o} active={canSwitch} taps={{ act, press }}>
      <div className={d.stack}>
        {summary ? (
          <DashboardLights ctx={{ act, press, o, w }} summary={summary} page={null} canSwitch={canSwitch} />
        ) : null}
        {press?.state === 'not_confirmed' ? (
          <p className={s.offline} role="status">
            {homeBoxWords(o.locale).control.notConfirmedNote.other}
          </p>
        ) : press?.state === 'paused' || press?.state === 'failed' ? (
          <p className={s.offline} role="status">
            {press.state === 'paused' ? w.page.paused : w.page.failedAct}
          </p>
        ) : null}
        {groups.map((g) => (
          <DashboardGroup key={g.key} group={g} />
        ))}
      </div>
    </RoomDisplay>
  );
}
