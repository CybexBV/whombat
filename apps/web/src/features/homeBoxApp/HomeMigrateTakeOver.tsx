/**
 * Step 3 of Migrate from Home Assistant: Take over, one button. Control first, then each room's routines, then the
 * energy manager, each row saying how it went; a row that needs a look doesn't undo the others, and the button becomes
 * Take over the rest. Once Home runs the home, each room has Hand back, Take over the rest takes back what isn't Home's
 * now, and Hand back everything asks once. An admin reads that control is the owner's, in place of every Take over.
 */

import {
  type HomeMoveTakeRow,
  homeMoveHandBackView,
  homeMoveHead,
  homeMoveRunsRest,
  homeMoveRunsView,
  homeMoveShowsRuns,
  homeMoveTakeButton,
  homeMoveTakeOverView,
  homeMoveTakeRows,
} from '@whombat/client/home-box-app';
import { useHomeMoveReach, useHomeMoveTakeOver, useHomeRules } from '@whombat/client/home-box-app/react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Home as HomeIcon,
  RefreshCw,
  TriangleAlert,
  Undo2,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import m from './HomeMigrate.module.css';
import {
  Card,
  Dialog,
  Foot,
  HaMark,
  Head,
  type MoveCtx,
  OwnerOnly,
  Primary,
  Row,
  Spin,
} from './HomeMigrateBits';
import d from './HomeMigrateDialog.module.css';

export function TakeOverScreen({ ctx }: { ctx: MoveCtx }) {
  const take = useHomeMoveTakeOver(ctx.here.app);
  const rules = useHomeRules(ctx.here.app).data?.rules ?? [];
  // While a run goes, or a row of it needs a look, Take over's own rows show it; else the Home box's word decides.
  if (homeMoveShowsRuns(ctx.m, take.marks, take.running)) return <Runs ctx={ctx} take={take} rules={rules} />;
  return <Take ctx={ctx} take={take} rules={rules} />;
}

type TakeOver = ReturnType<typeof useHomeMoveTakeOver>;
type Rules = NonNullable<ReturnType<typeof useHomeRules>['data']>['rules'];

function Take({ ctx, take, rules }: { ctx: MoveCtx; take: TakeOver; rules: Rules }) {
  const { home, o, w, m: mig } = ctx;
  const [open, setOpen] = useState<string | null>(null);
  const view = homeMoveTakeOverView(mig, home, ctx.role, ctx.owner, o);
  const rows = homeMoveTakeRows(mig, rules, take.marks, 'take', o);
  const button = homeMoveTakeButton(rows, take.running, o);
  const primary = view.onlyOwner ? (
    <OwnerOnly text={view.onlyOwner} />
  ) : (
    <Primary busy={button.busy} onClick={() => void take.run()} testid="take-over">
      {button.label}
    </Primary>
  );
  return (
    <div data-home-migrate-step="take_over">
      <Head head={homeMoveHead(3, o)} kick={w.kick} title={view.title} sub={view.sub} lead={view.lead} />
      <div className={m.body}>
        <Card
          icon={<Icon icon={HomeIcon} size={18} />}
          title={view.what}
          sub={view.whatSub}
          end={false}
          testid="take-over"
        >
          {rows.map((r, i) => (
            <TakeRow
              key={r.key}
              row={r}
              first={i === 0}
              ctx={ctx}
              open={open === r.key}
              onOpen={() => setOpen((k) => (k === r.key ? null : r.key))}
              act={
                r.show === 'look' && r.retry && !take.running && !view.onlyOwner ? (
                  <button
                    type="button"
                    className={cx(m.btn, m.sm)}
                    onClick={() => void take.retry(r.key)}
                    data-home-migrate-retry={r.key}
                  >
                    <Icon icon={RefreshCw} size={15} />
                    {w.tryAgain}
                  </button>
                ) : null
              }
            />
          ))}
        </Card>
        {view.stays ? (
          <Card icon={<HaMark size={18} />} title={view.stays.title} testid="stays">
            <Row first title={view.stays.row} line={view.stays.line} />
          </Card>
        ) : null}
      </div>
      {take.running ? (
        <Foot ctx={ctx} later={false} note={button.stayOpen} primary={primary} />
      ) : (
        <Foot ctx={ctx} back={() => ctx.go({ step: 'brought_in' })} note={button.note} primary={primary} />
      )}
    </div>
  );
}

/** One step of Take over: its circle, its name and line, and what stands at its right. */
function TakeRow({
  row: r,
  first,
  ctx,
  open = false,
  onOpen,
  act,
}: {
  row: HomeMoveTakeRow;
  first: boolean;
  ctx: MoveCtx;
  open?: boolean;
  onOpen?: () => void;
  act: ReactNode;
}) {
  const { w } = ctx;
  const warn = r.show === 'look' || r.show === 'not_back';
  const wait = r.show === 'waiting' || r.show === 'energy_waits';
  const nb =
    r.show === 'handed' ? (
      <span className={m.nb}>
        <Icon icon={Undo2} size={14} />
      </span>
    ) : warn ? (
      <span className={cx(m.nb, m.look)}>
        <Icon icon={TriangleAlert} size={14} />
      </span>
    ) : r.show === 'done' || r.show === 'runs' || r.show === 'handing' ? (
      <span className={cx(m.nb, m.done)}>
        <Icon icon={Check} size={14} />
      </span>
    ) : r.show === 'switching' ? (
      <span className={m.nb}>
        <Spin />
      </span>
    ) : (
      <span className={m.nb}>{r.n}</span>
    );
  const right =
    act ??
    (r.show === 'ready' && r.pairs.length && onOpen ? (
      <button
        type="button"
        className={m.disc}
        aria-expanded={open}
        aria-label={`${w.takeOver.show}: ${r.name}`}
        onClick={onOpen}
        data-home-migrate-show={r.key}
      >
        <Icon icon={ChevronDown} size={18} />
      </button>
    ) : r.show === 'done' ? (
      <span className={cx(m.sw, m.ok)}>
        <Icon icon={Check} size={14} />
        {w.takeOver.done}
      </span>
    ) : r.show === 'switching' ? (
      <span className={m.sw}>{w.takeOver.switching}</span>
    ) : wait ? (
      <span className={m.sw}>{w.takeOver.waiting}</span>
    ) : r.show === 'handing' ? (
      <span className={m.sw}>
        <Spin />
        {w.takeOver.handing}
      </span>
    ) : null);
  return (
    <div
      className={cx(m.trw, first && m.first, warn && m.look, wait && m.wait, open && m.open)}
      data-home-migrate-take={r.key}
      data-home-migrate-take-show={r.show}
    >
      {nb}
      <div className={m.tn}>
        <b>{r.name}</b>
        <small className={cx(warn && m.warn)}>{r.line}</small>
      </div>
      <div className={m.ta}>{right}</div>
      {open && r.pairs.length ? (
        <div className={m.pairs}>
          {r.pairs.map((p) => (
            <div key={p.key} className={m.pair}>
              <div>
                <b>{p.ha}</b>
                <small className={m.mono}>{p.entity}</small>
                <small>{w.takeOver.goesOff}</small>
              </div>
              <span className={m.ar}>
                <Icon icon={ArrowRight} size={16} />
              </span>
              <div className={m.hm}>
                <b>{p.name}</b>
                <span>{p.says}</span>
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Home runs the home: each room with Hand back, what still needs Home Assistant, and Hand back everything. */
function Runs({ ctx, take, rules }: { ctx: MoveCtx; take: TakeOver; rules: Rules }) {
  const { here, home, o, w, m: mig } = ctx;
  const [asking, setAsking] = useState(false);
  const reach = useHomeMoveReach(here.app).data;
  const view = homeMoveRunsView(mig, home, (reach?.devices ?? 0) + (reach?.cloud ?? 0), o);
  const rows = homeMoveTakeRows(mig, rules, take.marks, 'runs', o);
  const rest = homeMoveRunsRest(rows, ctx.role, ctx.owner, o);
  return (
    <div data-home-migrate-step="runs">
      <Head kick={w.kick} title={view.title} sub={view.sub} />
      <div className={m.body}>
        <Card
          icon={<Icon icon={Check} size={18} />}
          tone="ok"
          title={view.runs}
          sub={view.runsSub}
          end={false}
          testid="runs"
        >
          {rows.map((r, i) => (
            <TakeRow
              key={r.key}
              row={r}
              first={i === 0}
              ctx={ctx}
              act={
                r.show === 'runs' && r.stage.stage !== 'control' ? (
                  <button
                    type="button"
                    className={cx(m.btn, m.sm)}
                    disabled={take.handBack.isPending}
                    onClick={() => take.handBack.mutate(r.key, { onError: ctx.fail })}
                    data-home-migrate-hand-back={r.key}
                  >
                    <Icon icon={Undo2} size={15} />
                    {w.takeOver.handBack}
                  </button>
                ) : null
              }
            />
          ))}
        </Card>
        {rest ? (
          <section className={cx(m.card, m.endrow)} data-home-migrate-card="rest">
            <div className={m.tx}>
              <p>{rest.line}</p>
            </div>
            {rest.take ? (
              <button
                type="button"
                className={cx(m.btn, m.pri)}
                onClick={() => void take.run()}
                data-home-migrate-take-rest=""
              >
                {rest.take}
              </button>
            ) : rest.onlyOwner ? (
              <OwnerOnly text={rest.onlyOwner} />
            ) : null}
          </section>
        ) : null}
        <section className={cx(m.card, m.endrow)} data-home-migrate-card="still">
          <span className={m.ic}>
            <HaMark size={20} />
          </span>
          <div className={m.tx}>
            <b>{view.still.title}</b>
            <p>{view.still.line}</p>
          </div>
          <button
            type="button"
            className={m.btn}
            onClick={() => ctx.go({ status: true })}
            data-home-migrate-still=""
          >
            {w.open}
            <Icon icon={ChevronRight} size={16} />
          </button>
        </section>
        <section className={cx(m.card, m.endrow)} data-home-migrate-card="everything">
          <div className={m.tx}>
            <p>{view.everything.line}</p>
          </div>
          <button
            type="button"
            className={m.btn}
            onClick={() => setAsking(true)}
            data-home-migrate-everything=""
          >
            <Icon icon={Undo2} size={16} />
            {view.everything.label}
          </button>
        </section>
      </div>
      {asking ? <HandBackAll ctx={ctx} take={take} onClose={() => setAsking(false)} /> : null}
    </div>
  );
}

/** Hand back everything, asked once: the rooms, the energy manager and control, each with where it goes. */
function HandBackAll({ ctx, take, onClose }: { ctx: MoveCtx; take: TakeOver; onClose: () => void }) {
  const view = homeMoveHandBackView(ctx.m, ctx.o);
  const busy = take.handBackAll.isPending;
  return (
    <Dialog title={view.title} onClose={busy ? () => {} : onClose} testid="hand-back">
      <p>{view.text}</p>
      <div className={d.dl}>
        {view.rows.map((r, i) => (
          <div key={r.key} className={cx(m.lr, i === 0 && m.first)}>
            <div className={m.tx}>
              <b>{r.title}</b>
            </div>
            <span className={m.val}>{r.to}</span>
          </div>
        ))}
      </div>
      <div className={m.dacts}>
        <button type="button" className={cx(m.btn, m.lg)} onClick={onClose} disabled={busy}>
          {view.cancel}
        </button>
        <button
          type="button"
          className={cx(m.btn, m.lg, m.pri, busy && m.busy)}
          disabled={busy}
          aria-busy={busy || undefined}
          onClick={() => take.handBackAll.mutate(undefined, { onSuccess: onClose, onError: ctx.fail })}
          data-home-migrate-everything-confirm=""
        >
          {busy ? <Spin /> : null}
          {view.submit}
        </button>
      </div>
    </Dialog>
  );
}
