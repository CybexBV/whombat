/**
 * All Whombats' Inbox (unified-app.md): every Whombat's Inbox as one, group by group, drawn by the same groups, rows and
 * buttons as one Whombat's Inbox. Each row's line starts with its Whombat, and its buttons act there. The person's homes
 * add their problems among them while it shows (multi-box.md), each row opening the home's page for it, and Your homes
 * at the end shows each as it is now with the ways into its pages (`HomesNow`). Homes the browser isn't on show in the
 * At home card after it, when the person turned it on and checks them (`HomeIssues`).
 */

import {
  lookFixOutcomeText,
  type NeedsYouListRow,
  type NeedsYouListView,
  needsYouListView,
  threadToOpen,
} from '@whombat/client';
import { useFixLook, useHomeOverview, useTheAgent } from '@whombat/client/react';
import { homeStandIn, type MergedInboxEntry, mergeInboxViews, unifiedWords } from '@whombat/client/unified';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { BoxProviders } from '../../app/providers';
import { cx } from '../../components/cx';
import { SkeletonRows } from '../../components/ListState';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import { useNeedsYouWords } from '../../i18n/words';
import home from '../home/Home.module.css';
import { useBurrowContext, useNow } from '../messaging/useRoom';
import {
  NeedsYouDayOff,
  NeedsYouGroup,
  NeedsYouRow,
  NeedsYouSettledBar,
  useNeedsYouListActions,
} from '../needsYou/NeedsYouScreen';
import styles from '../needsYou/NeedsYouScreen.module.css';
import { BOX_ATTR, isReady, type ReadyBox, useAllWhombats } from './allContext';
import { HomeInboxRowView, useAllHomeRowBoxes, useAllHomeRows } from './allHomes';
import { HomeIssues } from './allHomesIssues';
import { HomesNow } from './homesNow';
import { rowWhombat } from './rowWhombat';
import unifiedStyles from './unified.module.css';

/** One Whombat's Inbox as read for All Whombats. */
interface BoxInbox {
  device: string;
  assistant: string;
  words: { name: string; Name: string };
  timeZone: string;
  view: NeedsYouListView | null;
  failed: boolean;
}

/** Reads one Whombat's Inbox (inside its `BoxProviders`) as its own Inbox does, and hands it up. Draws nothing. */
function BoxInboxRead({
  box,
  now,
  onRead,
}: {
  box: ReadyBox;
  now: number;
  onRead: (read: BoxInbox) => void;
}) {
  const { tag: uiLocale } = useWebI18n();
  const { timeZone } = useBurrowContext(box.burrow);
  const { words } = useTheAgent(box.burrow);
  const { data, error } = useHomeOverview({ params: { burrow: box.burrow } });
  const view = useMemo(
    () => (data ? needsYouListView(data, { now, timeZone, assistant: words.name, locale: uiLocale }) : null),
    [data, now, timeZone, words.name, uiLocale],
  );
  const failed = !!error && !data;
  useEffect(
    () => onRead({ device: box.device, assistant: words.name, words, timeZone, view, failed }),
    [box.device, words, timeZone, view, failed, onRead],
  );
  return null;
}

/** All Whombats' Inbox: Needs you, what the assistants are doing, Heads-ups, Later, and Settled at the bottom. */
export function AllInboxScreen() {
  const all = useAllWhombats();
  const NEEDS_YOU_WORDS = useNeedsYouWords();
  const { tag: uiLocale } = useWebI18n();
  const w = unifiedWords(uiLocale).switcher;
  const now = useNow(60_000);
  const ready = useMemo(() => all.boxes.filter(isReady), [all.boxes]);
  const byDevice = useMemo(() => new Map(ready.map((b) => [b.device, b])), [ready]);
  const [reads, setReads] = useState<ReadonlyMap<string, BoxInbox>>(new Map());
  const onRead = useCallback(
    (read: BoxInbox) =>
      setReads((prev) => {
        if (prev.get(read.device) === read) return prev;
        const next = new Map(prev);
        next.set(read.device, read);
        return next;
      }),
    [],
  );
  const views = useMemo(
    () =>
      ready.flatMap((b) => {
        const read = reads.get(b.device);
        return read?.view ? [{ device: b.device, assistant: read.assistant, view: read.view }] : [];
      }),
    [ready, reads],
  );
  const homes = useAllHomeRows();
  const homesRead = useAllHomeRowBoxes();
  const merged = useMemo(() => mergeInboxViews(views, uiLocale, homes), [views, uiLocale, homes]);
  // A merged row's key is its id here: each Whombat's ids are its own, and a home's row has its own key.
  const rowsByKey = useMemo(() => {
    const map = new Map<string, MergedInboxEntry>();
    for (const g of merged.groups) for (const r of g.entries) map.set(r.key, r);
    return map;
  }, [merged]);
  const asView = (group: (typeof merged.groups)[number]) => ({
    ...group,
    rows: group.entries.map(
      (r): NeedsYouListRow => (r.kind === 'home' ? homeStandIn(r.home) : { ...r.row, id: r.key }),
    ),
  });
  const renderRow = (row: NeedsYouListRow) => {
    const merged = rowsByKey.get(row.id);
    if (merged?.kind === 'home') return <HomeInboxRowView row={merged.home} />;
    const box = merged ? byDevice.get(merged.device) : undefined;
    const read = merged ? reads.get(merged.device) : undefined;
    if (!merged || !box || !read) return null;
    return (
      <BoxProviders services={box.services} look={box.look} pipe={false}>
        <AllInboxRow box={box} row={merged.row} read={read} />
      </BoxProviders>
    );
  };
  const unreachable = ready
    .filter((b) => reads.get(b.device)?.failed)
    .map((b) => b.name)
    .concat(all.boxes.filter((b) => !isReady(b) && b.status !== 'connecting').map((b) => b.name));
  const loading = ready.length > 0 && views.length === 0 && !ready.every((b) => reads.get(b.device)?.failed);
  const youEmpty = !merged.groups.some((g) => g.key === 'you');
  const settled = merged.groups.find((g) => g.key === 'settled') ?? null;
  const listed = merged.groups.filter((g) => g.key !== 'settled');
  const lead = reads.get(all.lead.device);
  const name = lead?.words.name ?? all.lead.assistant;
  const noop = () => {};
  const note = w.unreachable(unreachable);

  return (
    <div className={styles.screen} data-screen="inbox" data-all-whombats="">
      {ready.map((b) => (
        <BoxProviders key={b.device} services={b.services} look={b.look} pipe={false}>
          <BoxInboxRead box={b} now={now} onRead={onRead} />
        </BoxProviders>
      ))}
      <div className={home.scroll}>
        <div className={cx(home.main, styles.page)}>
          <div className={styles.titleText}>
            <h1>{NEEDS_YOU_WORDS.title}</h1>
          </div>
          {note ? (
            <p className={unifiedStyles.allNote} role="status">
              {note}
            </p>
          ) : null}
          {loading ? (
            <section
              className={cx(home.card, styles.readState)}
              role="status"
              aria-label={NEEDS_YOU_WORDS.loading}
            >
              <p className={styles.readBody}>{NEEDS_YOU_WORDS.loading}</p>
              <SkeletonRows count={3} />
            </section>
          ) : (
            <>
              {merged.empty ? (
                <NeedsYouDayOff title={NEEDS_YOU_WORDS.empty} name={name}>
                  <p className={styles.readBody}>{NEEDS_YOU_WORDS.emptyBody}</p>
                </NeedsYouDayOff>
              ) : youEmpty ? (
                <NeedsYouDayOff title={NEEDS_YOU_WORDS.nothing} name={name} />
              ) : null}
              {listed.map((group) => (
                <NeedsYouGroup
                  key={group.key}
                  group={asView(group)}
                  burrow=""
                  timeZone=""
                  name={name}
                  focus={null}
                  busy={null}
                  onPress={noop}
                  renderRow={renderRow}
                />
              ))}
            </>
          )}
          <HomesNow />
          <HomeIssues exclude={homesRead} />
        </div>
      </div>
      {settled ? (
        <NeedsYouSettledBar
          group={asView(settled)}
          burrow=""
          timeZone=""
          name={name}
          focus={null}
          busy={null}
          onPress={noop}
          renderRow={renderRow}
        />
      ) : null}
    </div>
  );
}

/** One Inbox row on its Whombat: its buttons act there, and its line starts with that Whombat. */
function AllInboxRow({ box, row, read }: { box: ReadyBox; row: NeedsYouListRow; read: BoxInbox }) {
  const whombat = rowWhombat(box, useAllWhombats());
  const act = useNeedsYouListActions(box.burrow, read.timeZone, read.words, whombat);
  const toast = useToast();
  // A fix can finish after the person has moved to another Whombat.
  const fix = useFixLook(box.burrow, (outcome, thread) => {
    const text = lookFixOutcomeText(outcome);
    if (text) toast.show(text);
    const path = threadToOpen(thread);
    if (path) whombat.open(path);
  });
  return (
    <div className={unifiedStyles.boxRow} {...{ [BOX_ATTR]: box.device }}>
      <NeedsYouRow
        row={row}
        burrow={box.burrow}
        timeZone={read.timeZone}
        name={read.words.name}
        focused={false}
        busy={act.busy === row.id || fix.isPending}
        onPress={(b) => {
          if (b.kind === 'fix' && row.item.research) fix.mutate(row.item.research);
          else act.press(row, b);
        }}
        onReply={(text) => act.replyAhead(row, text)}
        whombat={whombat}
      />
    </div>
  );
}
