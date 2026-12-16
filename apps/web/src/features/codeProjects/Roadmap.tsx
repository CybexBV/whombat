/**
 * A project's roadmap (Whombat docs/decisions/projects-place.md): Now (what is at work, one line each), Next, Later and
 * what was put aside, with the queue that starts approved ideas by itself. Each idea keeps Talk about it and Go; a
 * drafted one can be approved for the queue, which puts it under Next. Moving it out of Next withdraws that approval.
 * Every change names the board's revision, so a press made on an old board is refused and the page reads it again.
 */
import { useManageProject } from '@whombat/client/react';
import type {
  CodeProjectIdea,
  CodeProjectWork,
  ManageProjectBody,
  ProjectBoard,
  ProjectQueue,
} from '@whombat/core';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { SegmentedControl } from '../../components/SegmentedControl';
import { useToast } from '../../components/Toast';
import { ToggleRow } from '../../components/Toggle';
import { useNow } from '../messaging/useRoom';
import s from './Board.module.css';
import {
  endIndex,
  hourLabel,
  isConflict,
  type Lane,
  queueWindow,
  type RoadmapIdea,
  reorderIndex,
  roadmapLanes,
} from './boardModel';
import { Dot } from './Dot';
import { countWord, whenOf } from './model';
import place from './Place.module.css';
import { type PlaceWords, pressFailed, SectionHead } from './parts';
import { canStart, useStartIdea } from './useStartIdea';

/** At most this many lines of work show in Now; the rest are under At work. */
const NOW_LINES = 4;

export interface RoadmapProps {
  burrow: string;
  codeProjectId: string;
  board: ProjectBoard;
  ideas: readonly CodeProjectIdea[];
  work: CodeProjectWork;
  words: PlaceWords;
  timeZone: string;
  onTalk: (idea: CodeProjectIdea) => void;
  onStarted: () => void;
}

export function Roadmap({
  burrow,
  codeProjectId,
  board,
  ideas,
  work,
  words,
  timeZone,
  onTalk,
  onStarted,
}: RoadmapProps) {
  const { t, tp } = words;
  const toast = useToast();
  const manage = useManageProject(burrow, codeProjectId);
  const start = useStartIdea(burrow, words, onStarted);
  const [busy, setBusy] = useState<string | null>(null);
  const [asideOpen, setAsideOpen] = useState(false);
  const lanes = roadmapLanes(board, ideas);

  /** One change to the board; a refusal because it changed meanwhile says so (the page reads it again). */
  const press = async (key: string, body: ManageProjectBody, done: string | null): Promise<boolean> => {
    setBusy(key);
    try {
      await manage.mutateAsync(body);
      if (done) toast.show(done);
      return true;
    } catch (err) {
      toast.show(isConflict(err) ? t('cp.road.conflict') : pressFailed(err, t('cp.failed')));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const move = (row: RoadmapIdea, lane: Lane, index: number) => {
    const revoked = row.queued && row.lane === 'next' && lane !== 'next';
    // Within its lane a move only reorders: the list shows it, no word needed.
    const moved = lane === row.lane || lane === 'now' ? null : t(`cp.road.moved.${lane}`);
    return press(
      `${row.idea.projectId}:move`,
      { revision: board.revision, action: 'move', projectId: row.idea.projectId, lane, index },
      moved ? (revoked ? `${moved} ${t('cp.road.revoked')}` : moved) : null,
    );
  };

  const rowProps = {
    words,
    timeZone,
    board,
    busy,
    going: start.going,
    onTalk,
    onGo: (idea: CodeProjectIdea) => void start.go(idea),
    onMove: (row: RoadmapIdea, lane: Lane, index: number) => void move(row, lane, index),
    onApprove: (idea: CodeProjectIdea) => {
      if (!idea.planId || !idea.stepId) return;
      void press(
        `${idea.projectId}:queue`,
        {
          revision: board.revision,
          action: 'enqueue',
          projectId: idea.projectId,
          planId: idea.planId,
          stepId: idea.stepId,
          expectedAt: idea.at,
        },
        board.queue.enabled ? t('cp.road.approved') : t('cp.road.approvedOff'),
      );
    },
    onUnqueue: (idea: CodeProjectIdea) =>
      void press(
        `${idea.projectId}:queue`,
        { revision: board.revision, action: 'remove', projectId: idea.projectId },
        t('cp.road.unqueued'),
      ),
  };

  const atWork = nowWork(work, words);
  const nowCount = atWork.length + lanes.now.length;
  const laneHead = (lane: Lane, n: number) => t('cp.road.laneHead', { lane: t(`cp.road.lane.${lane}`), n });

  return (
    <section aria-labelledby="cp-roadmap" data-roadmap="">
      <SectionHead id="cp-roadmap">{t('cp.road.title')}</SectionHead>
      <QueueLine
        queue={board.queue}
        words={words}
        timeZone={timeZone}
        saving={busy === 'queue'}
        onSave={(queue) =>
          press('queue', { revision: board.revision, action: 'queue', queue }, t('cp.queue.saved'))
        }
      />
      <div className={s.lane} data-lane="now">
        <h3 className={s.laneHead}>{laneHead('now', nowCount)}</h3>
        {atWork.length ? (
          <ul className={s.work}>
            {atWork.slice(0, NOW_LINES).map((w) => (
              <li key={w.key}>
                <Dot dot={w.needsYou ? 'wait' : 'work'} />
                <span className={s.workTitle}>{w.title}</span>
                {w.word ? <span className={s.workWord}>{w.word}</span> : null}
              </li>
            ))}
          </ul>
        ) : null}
        {atWork.length > NOW_LINES ? (
          <p className={s.calm}>
            {tp('cp.road.nowMore', atWork.length - NOW_LINES, {
              countWord: countWord(t('cp.numbers'), atWork.length - NOW_LINES),
            })}
          </p>
        ) : null}
        <IdeaRows rows={lanes.now} {...rowProps} />
        {nowCount === 0 ? <p className={s.calm}>{t('cp.road.nowEmpty')}</p> : null}
      </div>
      <div className={s.lane} data-lane="next">
        <h3 className={s.laneHead}>{laneHead('next', lanes.next.length)}</h3>
        {lanes.next.length ? (
          <IdeaRows rows={lanes.next} {...rowProps} />
        ) : (
          <p className={s.calm}>{t('cp.road.nextEmpty')}</p>
        )}
      </div>
      <div className={s.lane} data-lane="later">
        <h3 className={s.laneHead}>{laneHead('later', lanes.later.length)}</h3>
        {lanes.later.length ? (
          <IdeaRows rows={lanes.later} {...rowProps} />
        ) : (
          <p className={s.calm}>{t('cp.road.laterEmpty')}</p>
        )}
      </div>
      {lanes.aside.length ? (
        <div className={s.lane} data-lane="aside">
          <p className={place.note}>
            {tp('cp.road.asideCount', lanes.aside.length, {
              countWord: countWord(t('cp.numbers'), lanes.aside.length),
            })}{' '}
            <button
              type="button"
              className={cx(place.link, place.linkButton)}
              aria-expanded={asideOpen}
              onClick={() => setAsideOpen(!asideOpen)}
            >
              {asideOpen ? t('cp.road.hide') : t('cp.road.show')}
            </button>
          </p>
          {asideOpen ? (
            <>
              <h3 className={cx(s.laneHead, s.asideHead)}>{laneHead('aside', lanes.aside.length)}</h3>
              <IdeaRows rows={lanes.aside} {...rowProps} />
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

interface WorkLine {
  key: string;
  title: string;
  word: string;
  needsYou: boolean;
}

/** What is at work, one line each: the assistant's projects, threads handed over, jobs from Chat, the person's own. */
function nowWork(work: CodeProjectWork, { t }: PlaceWords): WorkLine[] {
  return [
    ...work.dusty.map((w) => ({
      key: `dusty:${w.id}`,
      title: w.title,
      word: w.needsYou ? t('cp.card.peekNeedsYou') : (w.label ?? w.status ?? ''),
      needsYou: w.needsYou,
    })),
    ...work.handed.map((c) => ({
      key: `handed:${c.threadId}`,
      title: c.title,
      word: t(`cp.status.${c.status}`),
      needsYou: false,
    })),
    ...work.chat.map((c, i) => ({
      key: `chat:${c.rootId ?? i}:${c.title}`,
      title: c.title,
      word: c.needsYou ? t('cp.card.peekNeedsYou') : (c.label ?? (c.stage ? t(`cp.way.${c.stage}`) : '')),
      needsYou: c.needsYou,
    })),
    ...work.own
      .filter((c) => !c.parentThreadId)
      .map((c) => ({
        key: `own:${c.threadId}`,
        title: c.title,
        word: `${t('cp.origin.own')} · ${t(`cp.status.${c.status}`)}`,
        needsYou: false,
      })),
  ];
}

interface IdeaRowsProps {
  rows: readonly RoadmapIdea[];
  words: PlaceWords;
  timeZone: string;
  board: ProjectBoard;
  busy: string | null;
  going: string | null;
  onTalk: (idea: CodeProjectIdea) => void;
  onGo: (idea: CodeProjectIdea) => void;
  onMove: (row: RoadmapIdea, lane: Lane, index: number) => void;
  onApprove: (idea: CodeProjectIdea) => void;
  onUnqueue: (idea: CodeProjectIdea) => void;
}

function IdeaRows({ rows, ...rest }: IdeaRowsProps) {
  if (!rows.length) return null;
  return (
    <ul className={s.items}>
      {rows.map((row) => (
        <IdeaRow key={row.idea.projectId} row={row} laneRows={rows} {...rest} />
      ))}
    </ul>
  );
}

function IdeaRow({
  row,
  laneRows,
  words,
  timeZone,
  board,
  busy,
  going,
  onTalk,
  onGo,
  onMove,
  onApprove,
  onUnqueue,
}: Omit<IdeaRowsProps, 'rows'> & { row: RoadmapIdea; laneRows: readonly RoadmapIdea[] }) {
  const { t, locale } = words;
  const now = useNow(60_000);
  const [open, setOpen] = useState(false);
  const moreId = useId();
  const { idea, lane, queued } = row;
  const id = idea.projectId;
  const pressing = busy?.startsWith(`${id}:`) === true;
  const up = reorderIndex(row, laneRows, 'up');
  const down = reorderIndex(row, laneRows, 'down');
  const approvable = idea.drafted && !!idea.planId && !!idea.stepId && lane !== 'aside';
  const to = (dest: Lane) => onMove(row, dest, endIndex(board, dest, id));

  const meta = [
    idea.drafted ? t('cp.idea.ready', { when: whenOf(idea.at, timeZone, locale, now) }) : t('cp.idea.new'),
    queued ? (board.queue.enabled ? t('cp.road.queued') : t('cp.road.queuedOff')) : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <li className={cx(s.item, queued && s.queued)} data-idea={id} data-queued={queued ? '' : undefined}>
      <div className={s.row}>
        <span className={cx(s.bulb, queued && s.bulbQueued)} aria-hidden="true" />
        <div className={s.text}>
          <div className={s.title}>{idea.title}</div>
          <div className={s.meta}>{meta}</div>
        </div>
        <div className={s.acts}>
          <Button size="sm" onClick={() => onTalk(idea)}>
            {t('cp.idea.talk')}
          </Button>
          {queued ? (
            <Button size="sm" disabled={pressing} onClick={() => onUnqueue(idea)}>
              {t('cp.road.unqueue')}
            </Button>
          ) : approvable ? (
            <Button size="sm" disabled={pressing} onClick={() => onApprove(idea)}>
              {t('cp.road.approve')}
            </Button>
          ) : null}
          {canStart(idea) && lane !== 'aside' ? (
            <Button size="sm" variant="primary" disabled={going === id} onClick={() => onGo(idea)}>
              {t('cp.idea.go')}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={open}
            aria-controls={moreId}
            aria-label={t('cp.road.moreSpoken', { title: idea.title })}
            onClick={() => setOpen(!open)}
          >
            {t('cp.road.more')}
          </Button>
        </div>
      </div>
      {open ? (
        <div className={s.more} id={moreId}>
          {queued && lane === 'next' ? <p className={s.moreNote}>{t('cp.road.revokeNote')}</p> : null}
          {up !== null ? (
            <Button size="sm" disabled={pressing} onClick={() => onMove(row, lane, up)}>
              {t('cp.road.up')}
            </Button>
          ) : null}
          {down !== null ? (
            <Button size="sm" disabled={pressing} onClick={() => onMove(row, lane, down)}>
              {t('cp.road.down')}
            </Button>
          ) : null}
          {lane === 'later' ? (
            <Button size="sm" disabled={pressing} onClick={() => to('next')}>
              {t('cp.road.toNext')}
            </Button>
          ) : null}
          {lane === 'next' || lane === 'now' ? (
            <Button size="sm" disabled={pressing} onClick={() => to('later')}>
              {t('cp.road.toLater')}
            </Button>
          ) : null}
          {lane === 'aside' ? (
            <Button size="sm" disabled={pressing} onClick={() => to('later')}>
              {t('cp.road.back')}
            </Button>
          ) : (
            <Button size="sm" disabled={pressing} onClick={() => to('aside')}>
              {t('cp.road.aside')}
            </Button>
          )}
        </div>
      ) : null}
    </li>
  );
}

/* The queue ---------------------------------------------------------------------------------------------------------- */

/** The queue in one sentence: off, or how many at once and when. */
function queueSentence(queue: ProjectQueue, { t, tp }: PlaceWords): string {
  if (!queue.enabled) return t('cp.queue.off');
  const start = hourLabel(queue.startHour);
  const end = hourLabel(queue.endHour);
  const when = queueWindow(queue);
  const window =
    when === 'allDay'
      ? t('cp.queue.allDay')
      : when === 'sameDay'
        ? t('cp.queue.sameDay', { start, end })
        : t('cp.queue.overnight', { start, end });
  const line = tp('cp.queue.on', queue.limit, { n: queue.limit, window });
  return queue.stopOnDecision ? `${line} ${t('cp.queue.holds')}` : line;
}

function QueueLine({
  queue,
  words,
  timeZone,
  saving,
  onSave,
}: {
  queue: ProjectQueue;
  words: PlaceWords;
  timeZone: string;
  saving: boolean;
  onSave: (queue: ProjectQueue) => Promise<boolean>;
}) {
  const { t, locale } = words;
  const now = useNow(60_000);
  const [editing, setEditing] = useState(false);
  const ends = queue.expiresAt;
  return (
    <>
      <p className={s.queueLine} data-queue={queue.enabled ? 'on' : 'off'}>
        {queueSentence(queue, words)}
        {ends ? ` ${t('cp.queue.expires', { when: whenOf(ends, timeZone, locale, now) })}` : null}{' '}
        {editing ? null : (
          <button type="button" className={cx(place.link, place.linkButton)} onClick={() => setEditing(true)}>
            {t('cp.queue.change')}
          </button>
        )}
      </p>
      {editing ? (
        <QueueForm
          queue={queue}
          oneOff={!!ends}
          words={words}
          timeZone={timeZone}
          saving={saving}
          onCancel={() => setEditing(false)}
          onSave={async (next) => {
            if (await onSave(next)) setEditing(false);
          }}
        />
      ) : null}
    </>
  );
}

const HOURS = Array.from({ length: 24 }, (_, h) => h);

function QueueForm({
  queue,
  oneOff,
  words,
  timeZone,
  saving,
  onCancel,
  onSave,
}: {
  queue: ProjectQueue;
  oneOff: boolean;
  words: PlaceWords;
  timeZone: string;
  saving: boolean;
  onCancel: () => void;
  onSave: (queue: ProjectQueue) => void;
}) {
  const { t } = words;
  const ids = useId();
  // A refresh can bring another device’s schedule or the end of a one-off while the form is open.
  const [original] = useState(queue);
  const changed =
    (Object.keys(original) as (keyof ProjectQueue)[]).some((key) => original[key] !== queue[key]) ||
    original.expiresAt !== queue.expiresAt;
  // Only the queue's own five settings go back: a one-off's end is the server's to drop.
  const [draft, setDraft] = useState<ProjectQueue>({
    enabled: queue.enabled,
    limit: queue.limit,
    startHour: queue.startHour,
    endHour: queue.endHour,
    stopOnDecision: queue.stopOnDecision,
  });
  const set = (patch: Partial<ProjectQueue>) => setDraft((d) => ({ ...d, ...patch }));
  const hourSelect = (label: string, value: number, onChange: (h: number) => void, id: string) => (
    <label htmlFor={id} className={s.hours}>
      <span>{label}</span>
      <select
        id={id}
        className={s.select}
        value={value}
        disabled={!draft.enabled}
        onChange={(e) => onChange(Number(e.target.value))}
      >
        {HOURS.map((h) => (
          <option key={h} value={h}>
            {hourLabel(h)}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <form
      className={s.form}
      data-queue-form=""
      onSubmit={(e) => {
        e.preventDefault();
        if (!changed) onSave(draft);
      }}
    >
      <fieldset disabled={saving || changed}>
        <legend className={s.legend}>{t('cp.queue.legend')}</legend>
        <ToggleRow
          label={t('cp.queue.enabled')}
          checked={draft.enabled}
          onCheckedChange={(enabled) => set({ enabled })}
        />
        <div className={s.field}>
          <span className={s.fieldLabel} aria-hidden="true">
            {t('cp.queue.limit')}
          </span>
          <SegmentedControl
            size="sm"
            label={t('cp.queue.limit')}
            role="radiogroup"
            options={['1', '2']}
            value={String(draft.limit) as '1' | '2'}
            disabled={!draft.enabled}
            onChange={(v) => set({ limit: v === '2' ? 2 : 1 })}
          />
        </div>
        <div className={s.field}>
          {hourSelect(t('cp.queue.from'), draft.startHour, (startHour) => set({ startHour }), `${ids}-from`)}
          {hourSelect(t('cp.queue.until'), draft.endHour, (endHour) => set({ endHour }), `${ids}-until`)}
          <p className={s.hint}>{t('cp.queue.hoursIn', { timeZone })}</p>
        </div>
        <ToggleRow
          label={t('cp.queue.stopOnDecision')}
          checked={draft.stopOnDecision}
          onCheckedChange={(stopOnDecision) => set({ stopOnDecision })}
        />
      </fieldset>
      <p className={s.preview} aria-live="polite">
        {queueSentence(draft, words)}
      </p>
      {changed ? (
        <p className={s.hint} role="alert">
          {t('cp.queue.changed')}
        </p>
      ) : oneOff && draft.enabled ? (
        <p className={s.hint}>{t('cp.queue.replacesOneOff')}</p>
      ) : null}
      <div className={s.formActs}>
        <Button size="sm" variant="primary" type="submit" disabled={saving || changed}>
          {t('cp.queue.save')}
        </Button>
        <Button size="sm" onClick={onCancel}>
          {t('cp.queue.cancel')}
        </Button>
      </div>
    </form>
  );
}
