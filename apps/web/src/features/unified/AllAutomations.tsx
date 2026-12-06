/**
 * Compact All Automations across All Whombats (`/all/automations`): mounted only while this page is open so it adds
 * zero background traffic elsewhere. Each automation and schedule renders inside its own Whombat's `BoxProviders`,
 * tagged with its coloured `WhombatTag`, and opens or toggles directly on that Whombat.
 */

import { type AutomationListRow, automationListRows, scheduleText } from '@whombat/client';
import { useAgentSchedules, useScheduleAction, useTheAgent } from '@whombat/client/react';
import { unifiedWords } from '@whombat/client/unified';
import { type AgentScheduleView, scheduleCopy } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { BoxProviders } from '../../app/providers';
import { cx } from '../../components/cx';
import { SkeletonRows } from '../../components/ListState';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import { useLocaleWords } from '../../i18n/words';
import { AutomationRow, ScheduleRow } from '../automations/AutomationRow';
import styles from '../automations/Automations.module.css';
import { listedSchedules } from '../automations/automationModel';
import { useAutomationNames, useAutomations } from '../automations/hooks';
import { useBurrowViewer } from '../runs/useBurrowViewer';
import { BOX_ATTR, isReady, type ReadyBox, useAllWhombats } from './allContext';
import unifiedStyles from './unified.module.css';
import { WhombatTag } from './WhombatMark';

interface BoxAutomationsRead {
  device: string;
  timeZone: string;
  agentName: string;
  rows: readonly AutomationListRow[];
  schedules: readonly AgentScheduleView[];
  pending: boolean;
  failed: boolean;
}

/** Reads automations and schedules for one reachable Whombat while `/all/automations` is mounted. */
function BoxAutomationsReader({
  box,
  now,
  onRead,
}: {
  box: ReadyBox;
  now: Date;
  onRead: (next: BoxAutomationsRead) => void;
}) {
  const { tag: uiLocale } = useWebI18n();
  const { data, error, isPending } = useAutomations({
    params: { burrow: box.burrow },
    query: { view: 'summary' },
  });
  const scheduleRead = useAgentSchedules({ params: { burrow: box.burrow } }, { retry: false });
  const viewer = useBurrowViewer(box.burrow);
  const names = useAutomationNames(box.burrow);
  const { words } = useTheAgent(box.burrow);

  const rows = useMemo(
    () => (data ? automationListRows(data.automations, now, viewer.timeZone, names, uiLocale) : []),
    [data, now, viewer.timeZone, names, uiLocale],
  );
  const schedules = useMemo(
    () => listedSchedules(scheduleRead.data?.schedules),
    [scheduleRead.data?.schedules],
  );
  const failed = Boolean(error && !data);

  useEffect(() => {
    onRead({
      device: box.device,
      timeZone: viewer.timeZone,
      agentName: words.name,
      rows,
      schedules,
      pending: isPending && !data,
      failed,
    });
  }, [box.device, viewer.timeZone, words.name, rows, schedules, isPending, data, failed, onRead]);

  return null;
}

const TONE_PRIORITY: Record<AutomationListRow['state']['tone'], number> = {
  waiting: 0,
  on: 1,
  off: 2,
  draft: 3,
};

function AllScheduleItem({
  box,
  schedule,
  timeZone,
  agentName,
  now,
}: {
  box: ReadyBox;
  schedule: AgentScheduleView;
  timeZone: string;
  agentName: string;
  now: Date;
}) {
  const all = useAllWhombats();
  const SCHEDULE_TEXT = useLocaleWords(scheduleText);
  const toast = useToast();
  const pause = useScheduleAction(api.schedules.pause);
  const resume = useScheduleAction(api.schedules.resume);
  const remove = useScheduleAction(api.schedules.remove);
  const [busy, setBusy] = useState(false);
  const copy = scheduleCopy(agentName);

  const onSwitch = (on: boolean) => {
    setBusy(true);
    const mutation = on ? resume : pause;
    mutation.mutate(
      { params: { burrow: box.burrow, scheduleId: schedule.id } },
      {
        onSuccess: () => toast.show(on ? SCHEDULE_TEXT.resumed : SCHEDULE_TEXT.paused),
        onError: () => toast.show(SCHEDULE_TEXT.failed),
        onSettled: () => setBusy(false),
      },
    );
  };

  const onRemove = () => {
    if (!window.confirm(copy.removeConfirm)) return;
    setBusy(true);
    remove.mutate(
      { params: { burrow: box.burrow, scheduleId: schedule.id } },
      {
        onSuccess: () => toast.show(SCHEDULE_TEXT.gone),
        onError: () => toast.show(SCHEDULE_TEXT.failed),
        onSettled: () => setBusy(false),
      },
    );
  };

  const threadId = schedule.threadRootId;
  return (
    <div className={unifiedStyles.boxRow} {...{ [BOX_ATTR]: box.device }}>
      <ScheduleRow
        schedule={schedule}
        timeZone={timeZone}
        now={now}
        busy={busy}
        onSwitch={onSwitch}
        onRemove={onRemove}
        {...(threadId && {
          onTalk: () => all.unified.open(box.device, `/chat?thread=${encodeURIComponent(threadId)}`),
        })}
        whombat={<WhombatTag name={box.name} accent={box.accent} />}
      />
    </div>
  );
}

export function AllAutomationsScreen() {
  const all = useAllWhombats();
  const { tag: uiLocale } = useWebI18n();
  const w = unifiedWords(uiLocale).switcher;
  const [now] = useState(() => new Date());
  const ready = useMemo(() => all.boxes.filter(isReady), [all.boxes]);
  const [reads, setReads] = useState<ReadonlyMap<string, BoxAutomationsRead>>(new Map());
  const onRead = useCallback((next: BoxAutomationsRead) => {
    setReads((prev) => {
      if (prev.get(next.device) === next) return prev;
      const copy = new Map(prev);
      copy.set(next.device, next);
      return copy;
    });
  }, []);

  const mergedRows = useMemo(() => {
    const list: { box: ReadyBox; row: AutomationListRow }[] = [];
    for (const box of ready) {
      const read = reads.get(box.device);
      if (!read) continue;
      for (const row of read.rows) list.push({ box, row });
    }
    list.sort(
      (a, b) =>
        TONE_PRIORITY[a.row.state.tone] - TONE_PRIORITY[b.row.state.tone] ||
        a.row.name.localeCompare(b.row.name),
    );
    return list;
  }, [ready, reads]);

  const mergedSchedules = useMemo(() => {
    const list: { box: ReadyBox; schedule: AgentScheduleView; timeZone: string; agentName: string }[] = [];
    for (const box of ready) {
      const read = reads.get(box.device);
      if (!read) continue;
      for (const schedule of read.schedules) {
        list.push({ box, schedule, timeZone: read.timeZone, agentName: read.agentName });
      }
    }
    return list;
  }, [ready, reads]);

  const unreachable = ready
    .filter((b) => reads.get(b.device)?.failed)
    .map((b) => b.name)
    .concat(all.boxes.filter((b) => !isReady(b) && b.status !== 'connecting').map((b) => b.name));
  const note = w.unreachable(unreachable);
  const loading =
    ready.length > 0 &&
    mergedRows.length === 0 &&
    mergedSchedules.length === 0 &&
    ready.some((b) => !reads.has(b.device) || reads.get(b.device)?.pending);

  return (
    <div className={styles.scroll} data-screen="all-automations" data-all-whombats="">
      {ready.map((b) => (
        <BoxProviders key={b.device} services={b.services} look={b.look} pipe={false}>
          <BoxAutomationsReader box={b} now={now} onRead={onRead} />
        </BoxProviders>
      ))}
      <div className={cx(styles.page, styles.listPage)}>
        <div className={styles.listTop}>
          <h1 className={styles.listTitle}>{w.allAutomationsTitle}</h1>
          <p className={styles.listSubtitle}>{w.allAutomationsIntro}</p>
        </div>
        {note ? (
          <p className={unifiedStyles.allNote} role="status">
            {note}
          </p>
        ) : null}
        {loading ? (
          <section className={styles.section} aria-busy="true">
            <SkeletonRows count={6} lines={2} />
          </section>
        ) : mergedRows.length === 0 && mergedSchedules.length === 0 ? (
          <div className={unifiedStyles.emptyState}>{w.allAutomationsEmpty}</div>
        ) : (
          <>
            {mergedRows.length > 0 ? (
              <section className={styles.section} aria-label={w.allAutomationsTitle}>
                <div className={styles.card}>
                  {mergedRows.map(({ box, row }) => (
                    <BoxProviders
                      key={`${box.device}:${row.id}`}
                      services={box.services}
                      look={box.look}
                      pipe={false}
                    >
                      <div className={unifiedStyles.boxRow} {...{ [BOX_ATTR]: box.device }}>
                        <AutomationRow
                          burrow={box.burrow}
                          row={row}
                          whombat={<WhombatTag name={box.name} accent={box.accent} />}
                          onOpen={(href) => all.unified.open(box.device, href)}
                        />
                      </div>
                    </BoxProviders>
                  ))}
                </div>
              </section>
            ) : null}
            {mergedSchedules.length > 0 ? (
              <section className={styles.section} aria-label={w.allAutomationsOnlyTells}>
                <h2 className={styles.groupTitle}>{w.allAutomationsOnlyTells}</h2>
                <div className={styles.card}>
                  {mergedSchedules.map(({ box, schedule, timeZone, agentName }) => (
                    <BoxProviders
                      key={`${box.device}:${schedule.id}`}
                      services={box.services}
                      look={box.look}
                      pipe={false}
                    >
                      <AllScheduleItem
                        box={box}
                        schedule={schedule}
                        timeZone={timeZone}
                        agentName={agentName}
                        now={now}
                      />
                    </BoxProviders>
                  ))}
                </div>
              </section>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
