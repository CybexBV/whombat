/**
 * A dashboard's household widgets on the web: the household's Calendar, the shared Groceries and Tasks lists and
 * Timers (the Household page of the dashboard mockups, Home API 2.39). They are kept on the Home box for this
 * dashboard and written by hand; nothing comes from a personal calendar. What each shows comes from
 * `@whombat/client/home-box-app` (`dashHousehold.ts`); every change is sent once and the Home box's answer replaces
 * the card. Controls stay greyed while control is paused or the Home box can't be reached.
 */
import {
  type DashHouseholdDate,
  type DashHouseholdList,
  type DashHouseholdPerson,
  type DashHouseholdTone,
  type DashTimerIcon,
  type DashTimerRow,
  type DashWidgetSection,
  dashCalendarView,
  dashHouseholdNow,
  dashHouseholdWords,
  dashListView,
  dashTimerSeconds,
  dashTimersView,
} from '@whombat/client/home-box-app';
import { type DashHouseholdPlace, useDashHousehold, useDashTick } from '@whombat/client/home-box-app/react';
import {
  Baby,
  Bath,
  CalendarDays,
  Check,
  ChefHat,
  CookingPot,
  Dog,
  Ellipsis,
  House,
  ListChecks,
  type LucideIcon,
  Pause,
  Play,
  RotateCcw,
  Timer,
  WashingMachine,
} from 'lucide-react';
import {
  type CSSProperties,
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Input } from '../../components/Input';
import { Modal, ModalTitle } from '../../components/Modal';
import { useHomeAlarmPlace } from '../homeBox/HomeAlarm';
import type { DashCtx } from './dashboardSections';
import s from './HouseholdWidgets.module.css';

type HouseholdKind = 'calendar' | 'list' | 'timers';
type Household = ReturnType<typeof useDashHousehold>;

const KIND_ICON: Record<HouseholdKind, LucideIcon> = {
  calendar: CalendarDays,
  list: ListChecks,
  timers: Timer,
};

const TIMER_ICON: Record<DashTimerIcon, LucideIcon> = {
  timer: Timer,
  'cooking-pot': CookingPot,
  'washing-machine': WashingMachine,
  oven: ChefHat,
  bath: Bath,
  baby: Baby,
  dog: Dog,
};

/** The Calendar, Shared lists and Timers widgets; any other kind draws nothing here. */
export function HouseholdWidgets({ widget, ctx }: { widget: DashWidgetSection; ctx: DashCtx }) {
  switch (widget.kind) {
    case 'calendar':
    case 'list':
    case 'timers':
      return <HouseholdCard kind={widget.kind} title={widget.title?.trim() || null} ctx={ctx} />;
    default:
      return null;
  }
}

const tone = (t: DashHouseholdTone) => ({ '--tone': `var(--${t})` }) as CSSProperties;

/* The card ------------------------------------------------------------------------------------------------------- */

function Card({
  kind,
  title,
  side,
  children,
}: {
  kind: HouseholdKind;
  title: string;
  side?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className={s.card} data-dash-widget={kind} aria-label={title}>
      <div className={s.head}>
        <Icon icon={KIND_ICON[kind]} size={21} />
        <h2>{title}</h2>
        {side ? <div className={s.side}>{side}</div> : null}
      </div>
      {children}
    </section>
  );
}

function Foot({ children }: { children: ReactNode }) {
  return (
    <div className={s.bottom}>
      <div className={s.foot}>
        <Icon icon={House} size={16} />
        <span>{children}</span>
      </div>
    </div>
  );
}

/** A form's field: its label, then the control it names. */
function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className={s.field}>
      <label htmlFor={id}>{label}</label>
      {children(id)}
    </div>
  );
}

function Who({ person }: { person: DashHouseholdPerson }) {
  return (
    <span className={s.person} style={tone(person.tone)} aria-hidden="true">
      {person.initial}
    </span>
  );
}

function HouseholdCard({ kind, title, ctx }: { kind: HouseholdKind; title: string | null; ctx: DashCtx }) {
  const place = useHomeAlarmPlace();
  const w = dashHouseholdWords(ctx.o.locale);
  if (!place)
    return (
      <Card kind={kind} title={title ?? w[kind].title}>
        <p className={s.quiet}>{w[kind].older}</p>
      </Card>
    );
  return <HouseholdLive kind={kind} title={title} place={place} ctx={ctx} />;
}

function HouseholdLive({
  kind,
  title,
  place,
  ctx,
}: {
  kind: HouseholdKind;
  title: string | null;
  place: DashHouseholdPlace;
  ctx: DashCtx;
}) {
  const w = dashHouseholdWords(ctx.o.locale);
  const h = useDashHousehold(place, ctx.view.dashboard.id, ctx.o);
  if (h.state !== 'shown' || !h.read) {
    const text = h.state === 'older' ? w[kind].older : h.state === 'failed' ? w.failed : w.loading;
    return (
      <Card kind={kind} title={title ?? w[kind].title}>
        <p className={s.quiet} data-dash-household={h.state}>
          {text}
        </p>
        {h.state === 'failed' ? (
          <div className={s.bottom}>
            <button type="button" className={s.btn} onClick={h.readAgain}>
              {w.readAgain}
            </button>
          </div>
        ) : null}
      </Card>
    );
  }
  const can = h.live && ctx.canSwitch !== false && !h.sending;
  const notes = (
    <>
      {!place.connected ? (
        <p className={s.notice} role="status">
          {w.offline}
        </p>
      ) : null}
      {h.notice ? (
        <p className={s.notice} role={h.notice.alert ? 'alert' : 'status'}>
          <span>{h.notice.text}</span>
          <button type="button" className={s.link} onClick={h.dismiss}>
            {w.hide}
          </button>
        </p>
      ) : null}
    </>
  );
  if (kind === 'calendar') return <CalendarCard title={title} h={h} can={can} ctx={ctx} notes={notes} />;
  if (kind === 'list')
    return <ListCard title={title} h={h} can={can} you={place.person} ctx={ctx} notes={notes} />;
  return <TimersCard title={title} h={h} can={can} ctx={ctx} notes={notes} />;
}

interface PartProps {
  title: string | null;
  h: Household;
  can: boolean;
  ctx: DashCtx;
  notes: ReactNode;
}

/* Calendar ------------------------------------------------------------------------------------------------------- */

function ConfirmRemoval({
  ctx,
  title,
  detail,
  close,
  remove,
  can,
}: {
  ctx: DashCtx;
  title: string;
  detail: string;
  close: () => void;
  remove: () => void;
  can: boolean;
}) {
  const w = dashHouseholdWords(ctx.o.locale);
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <div className={s.form}>
        <ModalTitle className={s.formTitle}>{title}</ModalTitle>
        <p>{detail}</p>
        <div className={s.actions}>
          <Button type="button" variant="ghost" size="xl" onClick={close}>
            {w.cancel}
          </Button>
          <Button
            type="button"
            variant="primary"
            size="xl"
            disabled={!can}
            onClick={() => {
              close();
              remove();
            }}
          >
            {w.remove}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function CalendarCard({ title, h, can, ctx, notes }: PartProps) {
  const w = dashHouseholdWords(ctx.o.locale);
  const board = h.read?.board;
  const [removing, setRemoving] = useState<string | null>(null);
  const [chosen, setChosen] = useState<DashHouseholdDate | null>(null);
  const [adding, setAdding] = useState(false);
  const v = useMemo(() => (board ? dashCalendarView(board, chosen, ctx.o) : null), [board, chosen, ctx.o]);
  if (!board || !v)
    return (
      <Card kind="calendar" title={title ?? w.calendar.title}>
        <p className={s.quiet}>{w.calendar.older}</p>
      </Card>
    );
  const event = v.events.find((e) => e.key === removing && e.removable);
  const add = (
    <button
      type="button"
      className={s.link}
      disabled={!can}
      aria-label={v.addSpoken}
      onClick={() => setAdding(true)}
    >
      {w.calendar.add}
    </button>
  );
  return (
    <Card kind="calendar" title={title ?? v.month} side={add}>
      <div className={s.week}>
        {v.days.map((d) => (
          <button
            key={d.date}
            type="button"
            aria-pressed={d.date === v.chosen}
            aria-label={d.spoken}
            data-dash-day={d.date}
            onClick={() => setChosen(d.date)}
          >
            <small>{d.weekday}</small>
            <b>{d.day}</b>
            <span className={s.dot} style={{ opacity: d.planned ? 1 : 0 }} />
          </button>
        ))}
      </div>
      <div className={s.caps}>{v.caption}</div>
      {v.events.length ? (
        v.events.map((e) => (
          <button
            type="button"
            key={e.key}
            className={s.event}
            style={tone(e.who.tone)}
            disabled={!e.removable || !can}
            onClick={() => setRemoving(e.key)}
            aria-label={e.spoken}
          >
            <time>{e.time}</time>
            <div className={s.grow}>
              <b>{e.title}</b>
              <small className={s.small}>{e.who.name}</small>
            </div>
            <Who person={e.who} />
          </button>
        ))
      ) : (
        <div className={s.empty}>{w.calendar.empty}</div>
      )}
      {notes}
      {event ? (
        <ConfirmRemoval
          ctx={ctx}
          title={w.removeEvent}
          detail={event.spoken}
          can={can}
          close={() => setRemoving(null)}
          remove={() => void h.send({ op: 'event.remove', event: event.key })}
        />
      ) : null}
      <EventForm
        open={adding}
        title={v.formTitle}
        people={board.people}
        ctx={ctx}
        busy={!can}
        onClose={() => setAdding(false)}
        onSave={async (input) => {
          if (await h.send({ op: 'event.add', date: v.chosen, ...input })) setAdding(false);
        }}
      />
    </Card>
  );
}

function EventForm({
  open,
  title,
  people,
  ctx,
  busy,
  onClose,
  onSave,
}: {
  open: boolean;
  title: string;
  people: readonly { id: string; name: string }[];
  ctx: DashCtx;
  busy: boolean;
  onClose: () => void;
  onSave: (input: { title: string; time?: string; for?: string }) => void;
}) {
  const w = dashHouseholdWords(ctx.o.locale);
  const f = w.calendar.form;
  const [name, setName] = useState('');
  const [time, setTime] = useState('18:00');
  const [who, setWho] = useState('');
  useEffect(() => {
    if (!open) return;
    setName('');
    setTime('18:00');
    setWho('');
  }, [open]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = name.trim();
    if (!text || busy) return;
    onSave({ title: text, ...(time ? { time } : {}), ...(who ? { for: who } : {}) });
  };
  return (
    <Modal open={open} onOpenChange={(next) => (next ? null : onClose())}>
      <form className={s.form} onSubmit={submit}>
        <ModalTitle className={s.formTitle}>{title}</ModalTitle>
        <Field label={f.name}>
          {(id) => <Input id={id} value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field label={f.time}>
          {(id) => <Input id={id} type="time" value={time} onChange={(e) => setTime(e.target.value)} />}
        </Field>
        <label>
          <span>{f.for}</span>
          <select className={s.select} value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">{w.everyone}</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <div className={s.actions}>
          <Button type="button" variant="ghost" size="xl" onClick={onClose}>
            {w.cancel}
          </Button>
          <Button type="submit" variant="primary" size="xl" disabled={busy || !name.trim()}>
            {f.save}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* Shared lists --------------------------------------------------------------------------------------------------- */

function ListCard({ title, h, can, you, ctx, notes }: PartProps & { you: string | null }) {
  const w = dashHouseholdWords(ctx.o.locale);
  const board = h.read?.board;
  const [clear, setClear] = useState(false);
  const [list, setList] = useState<DashHouseholdList>('groceries');
  const [adding, setAdding] = useState(false);
  const v = useMemo(() => (board ? dashListView(board, list, you, ctx.o) : null), [board, list, you, ctx.o]);
  if (!board || !v)
    return (
      <Card kind="list" title={title ?? w.list.title}>
        <p className={s.quiet}>{w.list.older}</p>
      </Card>
    );
  const add = (
    <button type="button" className={s.link} disabled={!can} onClick={() => setAdding(true)}>
      {w.list.add}
    </button>
  );
  return (
    <Card kind="list" title={title ?? w.list.title} side={add}>
      <div className={s.seg}>
        <fieldset className={s.segments} aria-label={w.list.which}>
          {(['groceries', 'tasks'] as const).map((l) => (
            <button key={l} type="button" aria-pressed={l === list} onClick={() => setList(l)}>
              {w.list[l]}
            </button>
          ))}
        </fieldset>
        <small className={s.small}>{v.left}</small>
      </div>
      {v.rows.length ? (
        v.rows.map((r) => (
          <button
            key={r.key}
            type="button"
            className={cx(s.task, r.done && s.checked)}
            aria-pressed={r.done}
            aria-label={r.spoken}
            disabled={!can}
            data-dash-item={r.key}
            onClick={() => void h.send({ op: 'item.done', item: r.key, done: !r.done })}
          >
            <span className={s.check}>{r.done ? <Icon icon={Check} size={15} /> : null}</span>
            <span className={cx(s.grow, s.text)}>{r.text}</span>
            {r.assignee ? <Who person={r.assignee} /> : null}
          </button>
        ))
      ) : (
        <div className={s.empty}>{w.list.empty}</div>
      )}
      {notes}
      <Foot>{v.foot}</Foot>
      {v.clear ? (
        <button className={s.link} type="button" disabled={!can} onClick={() => setClear(true)}>
          {v.clear}
        </button>
      ) : null}
      {clear ? (
        <ConfirmRemoval
          ctx={ctx}
          title={w.clearAsk}
          detail={w.list[list]}
          can={can}
          close={() => setClear(false)}
          remove={() => void h.send({ op: 'list.clearDone', list })}
        />
      ) : null}
      <ItemForm
        open={adding}
        title={v.formTitle}
        people={board.people}
        ctx={ctx}
        busy={!can}
        onClose={() => setAdding(false)}
        onSave={async (input) => {
          if (await h.send({ op: 'item.add', list, ...input })) setAdding(false);
        }}
      />
    </Card>
  );
}

function ItemForm({
  open,
  title,
  people,
  ctx,
  busy,
  onClose,
  onSave,
}: {
  open: boolean;
  title: string;
  people: readonly { id: string; name: string }[];
  ctx: DashCtx;
  busy: boolean;
  onClose: () => void;
  onSave: (input: { text: string; assignee?: string }) => void;
}) {
  const w = dashHouseholdWords(ctx.o.locale);
  const f = w.list.form;
  const firstPerson = people[0]?.id ?? '';
  const [text, setText] = useState('');
  const [who, setWho] = useState('');
  useEffect(() => {
    if (!open) return;
    setText('');
    setWho(firstPerson);
  }, [open, firstPerson]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const t = text.trim();
    if (!t || busy) return;
    onSave({ text: t, ...(who ? { assignee: who } : {}) });
  };
  return (
    <Modal open={open} onOpenChange={(next) => (next ? null : onClose())}>
      <form className={s.form} onSubmit={submit}>
        <ModalTitle className={s.formTitle}>{title}</ModalTitle>
        <Field label={f.item}>
          {(id) => <Input id={id} value={text} maxLength={40} onChange={(e) => setText(e.target.value)} />}
        </Field>
        <label>
          <span>{f.assigned}</span>
          <select className={s.select} value={who} onChange={(e) => setWho(e.target.value)}>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
            <option value="">{f.nobody}</option>
          </select>
        </label>
        <div className={s.actions}>
          <Button type="button" variant="ghost" size="xl" onClick={onClose}>
            {w.cancel}
          </Button>
          <Button type="submit" variant="primary" size="xl" disabled={busy || !text.trim()}>
            {f.save}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* Timers --------------------------------------------------------------------------------------------------------- */

const PLAY_ICON = { pause: Pause, play: Play, restart: RotateCcw } as const;

function Dial({ row }: { row: DashTimerRow }) {
  return (
    <div className={s.dial}>
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="42" pathLength={100} className={s.track} />
        <circle
          cx="50"
          cy="50"
          r="42"
          pathLength={100}
          className={s.arc}
          strokeDasharray={`${row.share * 100} ${100 - row.share * 100}`}
        />
      </svg>
      <Icon icon={TIMER_ICON[row.icon]} size={21} />
    </div>
  );
}

function TimersCard({ title, h, can, ctx, notes }: PartProps) {
  const w = dashHouseholdWords(ctx.o.locale);
  const read = h.read;
  const [adding, setAdding] = useState(false);
  const [options, setOptions] = useState<string | null>(null);
  const running = !!read?.board.timers?.some((t) => t.state === 'running');
  const tick = useDashTick(running ? 1000 : null);
  const rows = useMemo(
    () => (read ? dashTimersView(read.board, dashHouseholdNow(read, tick), ctx.o) : null),
    [read, tick, ctx.o],
  );
  // A timer that ends while the card shows says so once.
  const seen = useRef(new Map<string, string>());
  const { tell } = h;
  useEffect(() => {
    for (const r of rows ?? []) {
      if (seen.current.get(r.key) === 'running' && r.state === 'finished')
        tell(w.timers.finishedOf.replace('{name}', r.name));
      seen.current.set(r.key, r.state);
    }
  }, [rows, tell, w]);
  if (!rows)
    return (
      <Card kind="timers" title={title ?? w.timers.title}>
        <p className={s.quiet}>{w.timers.older}</p>
      </Card>
    );
  const open = rows.find((r) => r.key === options) ?? null;
  const add = (
    <button type="button" className={s.link} disabled={!can} onClick={() => setAdding(true)}>
      {w.timers.add}
    </button>
  );
  return (
    <Card kind="timers" title={title ?? w.timers.title} side={add}>
      {rows.length ? (
        rows.map((r) => (
          <div key={r.key} className={s.timer} style={tone(r.tone)} data-dash-timer={r.state}>
            <Dial row={r} />
            <div className={s.grow}>
              <b>{r.name}</b>
              <div className={s.num} role="timer" aria-label={r.spoken}>
                {r.digits}
              </div>
            </div>
            <small className={cx(s.small, s.optional)}>{r.status}</small>
            <button
              type="button"
              className={s.play}
              aria-label={r.play.spoken}
              disabled={!can}
              onClick={() => void h.send({ op: r.play.op, timer: r.key })}
            >
              <Icon icon={PLAY_ICON[r.play.icon]} size={18} />
            </button>
            <button
              type="button"
              className={s.tap}
              aria-label={r.optionsSpoken}
              title={w.timers.options}
              disabled={!can}
              onClick={() => setOptions(r.key)}
            >
              <Icon icon={Ellipsis} size={18} />
            </button>
          </div>
        ))
      ) : (
        <div className={s.empty}>{w.timers.empty}</div>
      )}
      {notes}
      <TimerForm
        open={adding}
        ctx={ctx}
        busy={!can}
        onClose={() => setAdding(false)}
        onSave={async (input) => {
          if (await h.send({ op: 'timer.add', ...input })) setAdding(false);
        }}
      />
      <Modal open={open !== null} onOpenChange={(next) => (next ? null : setOptions(null))}>
        {open ? (
          <div className={s.form}>
            <ModalTitle className={s.formTitle}>{open.name}</ModalTitle>
            {(
              [
                ['timer.extend', w.timers.extend],
                ['timer.restart', w.timers.restartTimer],
                ['timer.remove', w.timers.remove],
              ] as const
            ).map(([op, label]) => (
              <Button
                key={op}
                type="button"
                size="xl"
                block
                className={op === 'timer.remove' ? s.bad : undefined}
                disabled={!can}
                onClick={async () => {
                  if (await h.send({ op, timer: open.key })) setOptions(null);
                }}
              >
                {label}
              </Button>
            ))}
          </div>
        ) : null}
      </Modal>
    </Card>
  );
}

function TimerForm({
  open,
  ctx,
  busy,
  onClose,
  onSave,
}: {
  open: boolean;
  ctx: DashCtx;
  busy: boolean;
  onClose: () => void;
  onSave: (input: { name: string; seconds: number }) => void;
}) {
  const w = dashHouseholdWords(ctx.o.locale);
  const f = w.timers.form;
  const [name, setName] = useState('');
  const [minutes, setMinutes] = useState('5');
  useEffect(() => {
    if (!open) return;
    setName('');
    setMinutes('5');
  }, [open]);
  const seconds = dashTimerSeconds(minutes);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n || seconds === null || busy) return;
    onSave({ name: n, seconds });
  };
  return (
    <Modal open={open} onOpenChange={(next) => (next ? null : onClose())}>
      <form className={s.form} onSubmit={submit}>
        <ModalTitle className={s.formTitle}>{f.title}</ModalTitle>
        <Field label={f.name}>
          {(id) => <Input id={id} value={name} maxLength={25} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field label={f.minutes}>
          {(id) => (
            <Input
              id={id}
              type="number"
              min={1}
              max={99}
              value={minutes}
              invalid={seconds === null}
              onChange={(e) => setMinutes(e.target.value)}
            />
          )}
        </Field>
        <div className={s.actions}>
          <Button type="button" variant="ghost" size="xl" onClick={onClose}>
            {w.cancel}
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="xl"
            disabled={busy || !name.trim() || seconds === null}
          >
            {f.save}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
