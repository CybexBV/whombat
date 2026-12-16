/**
 * What needs the person on a project (Whombat docs/decisions/projects-place.md): the Inbox's own rows for the
 * assistant's work and the project chat (answered as in Inbox), then what threads wait on. A handed thread's question is
 * answered here with one tap (or the person's words), or talked about in the chat; the person's own thread's question
 * only shows, with Answer in T3 Code and Hand to the assistant. A plan or a permission is always the person's, in T3
 * Code: the assistant never approves one for them.
 */
import { needsYouListRow } from '@whombat/client';
import { useAnswerThread, useRefreshCodeProjects } from '@whombat/client/react';
import type { CodeProjectAsk, CodeThreadCard, NeedsYouItem } from '@whombat/core';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Button, ButtonLink } from '../../components/Button';
import { cx } from '../../components/cx';
import { useToast } from '../../components/Toast';
import { useBurrowContext, useNow } from '../messaging/useRoom';
import { NeedsYouRow, useNeedsYouListActions } from '../needsYou/NeedsYouScreen';
import { Dot } from './Dot';
import styles from './NeedsYouSection.module.css';
import { type PlaceWords, pressFailed, SectionHead } from './parts';

export interface NeedsYouSectionProps {
  burrow: string;
  codeProjectId: string;
  inbox: readonly NeedsYouItem[];
  asks: readonly CodeProjectAsk[];
  words: PlaceWords;
  /** Talk about it: words about the thread in the chat's box. */
  onTalk: (text: string) => void;
  onHand: (thread: Pick<CodeThreadCard, 'threadId' | 'title'>, handed: boolean) => Promise<void>;
  handing: string | null;
  /** Its own section head (“Needs you · 2”); off where a list around it already names it. */
  head?: boolean;
  /** Say what each question holds up and what happens if it is left (the decisions on All projects). */
  explain?: boolean;
}

export function NeedsYouSection({
  burrow,
  codeProjectId,
  inbox,
  asks,
  words,
  onTalk,
  onHand,
  handing,
  head = true,
  explain = false,
}: NeedsYouSectionProps) {
  const n = inbox.length + asks.length;
  if (n === 0) return null;
  return (
    <section
      aria-labelledby={head ? 'cp-needs-you' : undefined}
      aria-label={head ? undefined : words.t('cp.needs.title', { n })}
    >
      {head ? <SectionHead id="cp-needs-you">{words.t('cp.needs.title', { n })}</SectionHead> : null}
      {explain && inbox.length ? <p className={styles.why}>{words.t('cp.decide.why.inbox')}</p> : null}
      {inbox.length ? <InboxRows burrow={burrow} items={inbox} words={words} /> : null}
      {asks.map((ask) => (
        <AskCard
          key={ask.id}
          burrow={burrow}
          codeProjectId={codeProjectId}
          ask={ask}
          words={words}
          onTalk={onTalk}
          onHand={onHand}
          handing={handing === ask.threadId}
          explain={explain}
        />
      ))}
    </section>
  );
}

/** The Inbox's rows, pressed as in Inbox; the page reads itself again once a press is done. */
function InboxRows({
  burrow,
  items,
  words,
}: {
  burrow: string;
  items: readonly NeedsYouItem[];
  words: PlaceWords;
}) {
  const { timeZone } = useBurrowContext(burrow);
  const now = useNow(60_000);
  const agent = {
    name: words.assistant,
    Name: words.assistant.charAt(0).toUpperCase() + words.assistant.slice(1),
  };
  const act = useNeedsYouListActions(burrow, timeZone, agent);
  const refresh = useRefreshCodeProjects();
  const rows = useMemo(
    () =>
      items.map((item) =>
        needsYouListRow(item, { now, timeZone, assistant: words.assistant, locale: words.tag }),
      ),
    [items, now, timeZone, words.assistant, words.tag],
  );
  // A press is done when its row stops being busy: the project's lists change with it.
  const was = useRef<string | null>(null);
  useEffect(() => {
    if (was.current && !act.busy) refresh();
    was.current = act.busy;
  }, [act.busy, refresh]);
  return (
    <div className={styles.inbox}>
      {rows.map((row) => (
        <NeedsYouRow
          key={row.id}
          row={row}
          burrow={burrow}
          timeZone={timeZone}
          name={words.assistant}
          focused={false}
          busy={act.busy === row.id}
          onPress={(b) => act.press(row, b)}
          onReply={(text) => act.replyAhead(row, text)}
        />
      ))}
    </div>
  );
}

function AskCard({
  burrow,
  codeProjectId,
  ask,
  words,
  onTalk,
  onHand,
  handing,
  explain,
}: {
  burrow: string;
  codeProjectId: string;
  ask: CodeProjectAsk;
  words: PlaceWords;
  onTalk: (text: string) => void;
  onHand: (thread: Pick<CodeThreadCard, 'threadId' | 'title'>, handed: boolean) => Promise<void>;
  handing: boolean;
  explain: boolean;
}) {
  const { t } = words;
  const toast = useToast();
  const answer = useAnswerThread(burrow, codeProjectId);
  const [text, setText] = useState('');
  const mine = ask.state === 'handed' || ask.origin === 'whombat';
  const approval = ask.kind !== 'question';
  const talk = () => onTalk(t('cp.talk.draft', { work: ask.threadTitle }));

  const send = (body: { option: string } | { words: string }) =>
    answer.mutateAsync({ threadId: ask.threadId, ...body }).then(
      () => {
        setText('');
        toast.show(t('cp.ask.sent', { work: ask.threadTitle }));
      },
      (err: unknown) => toast.show(pressFailed(err, t('cp.failed'))),
    );

  let acts: ReactNode;
  let note: string | null = null;
  if (approval) {
    note = t('cp.ask.approveNote');
    acts = (
      <>
        {ask.url ? (
          <ButtonLink size="sm" variant="primary" href={ask.url} target="_blank" rel="noreferrer">
            {t('cp.ask.approveInT3')}
          </ButtonLink>
        ) : null}
        {mine ? (
          <Button size="sm" onClick={talk}>
            {t('cp.ask.talk')}
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={handing}
            onClick={() => void onHand({ threadId: ask.threadId, title: ask.threadTitle }, true)}
          >
            {t('cp.ask.hand')}
          </Button>
        )}
      </>
    );
  } else if (mine) {
    acts = ask.options.length ? (
      <>
        {ask.options.map((o, i) => (
          <Button
            key={o.label}
            size="sm"
            variant={i === 0 ? 'primary' : 'secondary'}
            title={o.description ?? undefined}
            disabled={answer.isPending}
            onClick={() => void send({ option: o.label })}
          >
            {o.label}
          </Button>
        ))}
        <Button size="sm" onClick={talk}>
          {t('cp.ask.talk')}
        </Button>
      </>
    ) : (
      <form
        className={styles.words}
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) void send({ words: text.trim() });
        }}
      >
        <input
          className={styles.input}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t('cp.ask.wordsPlaceholder')}
          aria-label={t('cp.ask.words')}
        />
        <Button size="sm" variant="primary" type="submit" disabled={!text.trim() || answer.isPending}>
          {t('cp.ask.send')}
        </Button>
        <Button size="sm" onClick={talk}>
          {t('cp.ask.talk')}
        </Button>
      </form>
    );
  } else {
    note = t('cp.ask.ownNote');
    acts = (
      <>
        {ask.url ? (
          <ButtonLink size="sm" variant="primary" href={ask.url} target="_blank" rel="noreferrer">
            {t('cp.ask.answerInT3')}
          </ButtonLink>
        ) : null}
        <Button
          size="sm"
          disabled={handing}
          onClick={() => void onHand({ threadId: ask.threadId, title: ask.threadTitle }, true)}
        >
          {t('cp.ask.hand')}
        </Button>
      </>
    );
  }
  return (
    <div className={cx(styles.ask, !mine && styles.own)} data-ask={ask.id}>
      <Dot dot="wait" className={styles.dot} />
      <div className={styles.body}>
        <div className={styles.from}>
          {mine
            ? t('cp.ask.fromHanded', { work: ask.threadTitle })
            : t('cp.ask.fromOwn', { work: ask.threadTitle })}
        </div>
        <div className={styles.q}>{ask.text}</div>
        {explain ? <div className={styles.s}>{askStakes(ask, mine, words)}</div> : null}
        {note ? <div className={styles.s}>{note}</div> : null}
        <div className={styles.acts}>{acts}</div>
      </div>
    </div>
  );
}

/** What an answer unblocks and what leaving it means, from what it is and whose thread asks. */
export function askStakes(ask: CodeProjectAsk, mine: boolean, { t }: PlaceWords): string {
  if (ask.kind !== 'question') return t('cp.decide.why.approval', { work: ask.threadTitle });
  return mine ? t('cp.decide.why.handed', { work: ask.threadTitle }) : t('cp.decide.why.own');
}
