/**
 * Decisions for the person across every project (Whombat docs/decisions/projects-place.md), at the top of All projects:
 * one row per project where something waits, opened one at a time. Opening a row reads that project's page and shows its
 * own Needs you, answered right here as on the project's page: the same rules hold, so a plan or a permission still
 * only opens in T3 Code and the person's own threads are still answered there. Each question says what it holds up and
 * what happens if it is left; the oldest is where to start.
 */
import { useCodeProject, useCodeProjectChat, useHandThread } from '@whombat/client/react';
import type { CodeProjectSummary, CodeThreadCard } from '@whombat/core';
import { codeProjectHref } from '@whombat/core';
import { useId, useState } from 'react';
import { useNavigateHref } from '../../app/routing/navigation';
import { Button } from '../../components/Button';
import { ErrorNote, SkeletonRows } from '../../components/ListState';
import { useToast } from '../../components/Toast';
import { AppLink } from '../files/AppLink';
import { draftKey, writeDraft } from '../messaging/drafts';
import { useNow } from '../messaging/useRoom';
import s from './Board.module.css';
import { whenOf } from './model';
import { NeedsYouSection } from './NeedsYouSection';
import place from './Place.module.css';
import { type PlaceWords, ProjectTile, pressFailed, SectionHead } from './parts';

export function Decisions({
  burrow,
  projects,
  words,
}: {
  burrow: string;
  projects: readonly CodeProjectSummary[];
  words: PlaceWords;
}) {
  const { t } = words;
  const waiting = projects.filter((p) => p.needsYou > 0);
  if (!waiting.length) return null;
  const n = waiting.reduce((sum, p) => sum + p.needsYou, 0);
  return (
    <section aria-labelledby="cp-decisions" data-decisions="">
      <SectionHead id="cp-decisions">{t('cp.decide.title', { n })}</SectionHead>
      <p className={s.intro}>{t('cp.decide.intro')}</p>
      <div className={s.decisions}>
        {waiting.map((p) => (
          <DecisionRow key={p.project.id} burrow={burrow} summary={p} words={words} />
        ))}
      </div>
    </section>
  );
}

function DecisionRow({
  burrow,
  summary,
  words,
}: {
  burrow: string;
  summary: CodeProjectSummary;
  words: PlaceWords;
}) {
  const { t, tp } = words;
  const [open, setOpen] = useState(false);
  const body = useId();
  const { project } = summary;
  return (
    <div className={s.decision} data-decision={project.id}>
      <div className={s.decisionHead}>
        <ProjectTile name={project.name} />
        <div className={s.decisionName}>
          {project.name}
          <span className={s.decisionCount}>
            {tp('cp.decide.count', summary.needsYou, { n: summary.needsYou })}
          </span>
        </div>
        <Button
          size="sm"
          aria-expanded={open}
          aria-controls={body}
          aria-label={
            open
              ? t('cp.decide.hideSpoken', { name: project.name })
              : t('cp.decide.showSpoken', { name: project.name })
          }
          onClick={() => setOpen(!open)}
        >
          {open ? t('cp.decide.hide') : t('cp.decide.show')}
        </Button>
      </div>
      {open ? (
        <div className={s.decisionBody} id={body}>
          <ProjectDecisions burrow={burrow} codeProjectId={project.id} name={project.name} words={words} />
        </div>
      ) : null}
    </div>
  );
}

/** One project's Needs you, read only once its row is open. */
function ProjectDecisions({
  burrow,
  codeProjectId,
  name,
  words,
}: {
  burrow: string;
  codeProjectId: string;
  name: string;
  words: PlaceWords;
}) {
  const { t, locale } = words;
  const toast = useToast();
  const now = useNow(60_000);
  const navigateHref = useNavigateHref();
  const page = useCodeProject(burrow, codeProjectId);
  const hand = useHandThread(burrow, codeProjectId);
  const makeChat = useCodeProjectChat(burrow, codeProjectId);
  const [handing, setHanding] = useState<string | null>(null);
  const href = codeProjectHref(codeProjectId);

  if (!page.data) {
    return page.error ? (
      <ErrorNote
        message={t('cp.loadFailed')}
        onRetry={() => void page.refetch()}
        retryLabel={t('cp.tryAgain')}
      />
    ) : (
      <SkeletonRows count={2} />
    );
  }
  const data = page.data;
  const { inbox, asks } = data.needsYou;

  const onHand = async (card: Pick<CodeThreadCard, 'threadId' | 'title'>, handed: boolean) => {
    setHanding(card.threadId);
    try {
      await hand.mutateAsync({ threadId: card.threadId, handed });
      toast.show(handed ? t('cp.work.handed') : t('cp.work.takenBack'));
    } catch (err) {
      toast.show(pressFailed(err, t('cp.failed')));
    } finally {
      setHanding(null);
    }
  };

  // Talk about it happens in the project's own chat: the words wait in its box there.
  const onTalk = async (text: string) => {
    try {
      const id = data.chat.conversationId ?? (await makeChat.mutateAsync()).conversationId;
      writeDraft(draftKey(burrow, id), text);
      navigateHref(href);
    } catch (err) {
      toast.show(pressFailed(err, t('cp.chat.failed')));
    }
  };

  const oldest = [...asks].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
  return (
    <>
      {inbox.length + asks.length === 0 ? (
        <p className={s.intro}>{t('cp.decide.none')}</p>
      ) : oldest && asks.length + inbox.length > 1 ? (
        <p className={s.advice}>
          {t('cp.decide.oldest', {
            work: oldest.threadTitle,
            time: whenOf(oldest.at, data.today.timeZone, locale, now),
          })}
        </p>
      ) : null}
      <NeedsYouSection
        burrow={burrow}
        codeProjectId={codeProjectId}
        inbox={inbox}
        asks={asks}
        words={words}
        onTalk={(text) => void onTalk(text)}
        onHand={onHand}
        handing={handing}
        head={false}
        explain
      />
      <p className={s.openLink}>
        <AppLink href={href} className={place.link}>
          {t('cp.decide.openProject', { name })}
        </AppLink>
      </p>
    </>
  );
}
