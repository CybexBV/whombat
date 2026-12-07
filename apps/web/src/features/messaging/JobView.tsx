/**
 * A job handed to T3 Code, in the thread it was handed over from: one unified live card aligned with the messages'
 * avatar column (T3 Code mark + header with model pill, ticking clock and Open link; live commentary and context pills;
 * active helpers; plan approval bar; single, multi-select, free-text and multi-question answers; live pre-PR edited
 * files; PR changes and checks; live queued follow-ups with Send now / Edit / Cancel; remote live Activity log; inline
 * Message composer with attachments and steer / queue / restart modes; quiet Stop with confirmation and Switch model
 * via DelegationAiMenu). A permission it waits for stays in T3 Code only: one prominent Open in T3 Code button in the
 * header and never an in-app Approve button.
 */
import {
  currentStep,
  handoffLine,
  handoffMinutes,
  handoffWords,
  type JobHelpersView,
  type JobQuestionItem,
  jobCanMessage,
  jobCanStop,
  jobChanges,
  jobChecks,
  jobFinishLabel,
  jobHelpers,
  jobMaker,
  jobModelShort,
  jobPlan,
  jobPlanWait,
  jobPullRequest,
  jobQuestions,
  jobQueue,
  jobReceipt,
  jobTouchedFiles,
  shortModelLabel,
  T3_CODE_NAME,
} from '@whombat/client';
import { useJobActions } from '@whombat/client/react';
import { type DelegationAiChoice, HANDOFF_COUNCIL_STEP, type Handoff } from '@whombat/core';
import {
  Activity,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FileCode2,
  GitBranch,
  GitPullRequest,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Play,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalClose, ModalDescription, ModalTitle } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import { JOB_WORDS } from '../../i18n/clientWords';
import { currentLocale } from '../../i18n/provider';
import { DelegationAiMenu } from '../cards/DelegationAiMenu';
import { outcomeText, refusalText } from '../conversations/refusal';
import { CouncilFaces } from './CouncilFaces';
import { T3Mark } from './Handoff';
import { ActivityDrawer, MessageComposer, Receipt } from './JobCardParts';
import styles from './JobView.module.css';
import { useTicker } from './useRoom';

/** Strips an agent-name prefix ("Dusty - Fix the empty backup list" → "Fix the empty backup list"). */
function cleanJobTitle(title: string, agentName: string): string {
  const trimmed = title.trim();
  const escaped = agentName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (escaped) {
    const own = new RegExp(`^${escaped}\\s*[-–—:]\\s*`, 'i');
    if (own.test(trimmed)) return trimmed.replace(own, '').trim() || trimmed;
  }
  const generic = /^[A-Za-z0-9_ ]{2,24}\s+[-–—]\s+/;
  return generic.test(trimmed) ? trimmed.replace(generic, '').trim() || trimmed : trimmed;
}

/**
 * The unified live card at a thread's end: T3 Code's mark in the 32px avatar column beside one cohesive card combining
 * live status, commentary, helpers, plan approval, questions, changes, checks, queue, activity log and controls.
 */
export function JobCard({
  burrow,
  conversationId,
  handoff,
  agentName,
}: {
  burrow: string;
  conversationId: string;
  handoff: Handoff;
  agentName: string;
}) {
  const locale = currentLocale();
  const line = handoffLine(handoff, agentName);
  const now = useTicker(line.clockFrom !== null, 30_000);
  const step = currentStep(handoff);
  const doing = handoff.state === 'working' || handoff.state === 'finishing';
  const ended = handoff.state === 'ended';
  const council = doing && !!step && !step.done && step.text.trim().toLowerCase() === HANDOFF_COUNCIL_STEP;
  const canMessage = jobCanMessage(handoff);
  const canStop = jobCanStop(handoff);
  const planWait = jobPlanWait(handoff);
  const receipt = jobReceipt(handoff);
  const modelShort = jobModelShort(handoff);
  const maker = jobMaker(handoff.program);
  const titleText = cleanJobTitle(handoff.title, agentName);

  const [activityOpen, setActivityOpen] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerMode, setComposerMode] = useState<'steer' | 'queue' | 'restart'>('steer');
  const [stopConfirm, setStopConfirm] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [modelAnchor, setModelAnchor] = useState<HTMLElement | null>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);

  const { stop, configure } = useJobActions(burrow, conversationId);
  const toast = useToast();

  // Close the overflow menu on outside click or Escape.
  useEffect(() => {
    if (!moreOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!moreRef.current?.contains(event.target as Node)) setMoreOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMoreOpen(false);
        moreButtonRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [moreOpen]);

  const handleStop = async () => {
    try {
      const r = await stop.mutateAsync({ handoffId: handoff.id });
      if (r.status === 'ok') {
        setStopConfirm(false);
        toast.show(JOB_WORDS.stop.done);
      } else toast.show(outcomeText(r));
    } catch (err) {
      toast.show(refusalText(err, JOB_WORDS.stop.failed));
    }
  };

  const handleConfigure = async (choice: DelegationAiChoice | null) => {
    if (!choice) return;
    try {
      const r = await configure.mutateAsync({ handoffId: handoff.id, ai: choice });
      if (r.status === 'ok')
        toast.show(JOB_WORDS.model.switched(shortModelLabel(choice.model) ?? choice.model));
      else toast.show(outcomeText(r));
    } catch (err) {
      toast.show(refusalText(err, JOB_WORDS.model.failed));
    }
  };

  const openComposer = (mode: 'steer' | 'queue' | 'restart' = 'steer') => {
    setComposerMode(mode);
    setComposerOpen(true);
    setMoreOpen(false);
  };

  const dotTone = ended
    ? handoff.outcome === 'failed'
      ? 'bad'
      : handoff.outcome === 'completed'
        ? 'ok'
        : 'quiet'
    : line.tone === 'warn' || planWait
      ? 'warn'
      : 'live';

  const activityCount = handoff.itemCount ?? handoff.steps.length;
  const showFooter = !ended || handoff.steps.length > 0;

  return (
    <div
      className={styles.cardWrap}
      data-handoffs=""
      data-handoff={handoff.state}
      data-tone={line.tone}
      data-council={council || undefined}
    >
      <div className={styles.cardGrid}>
        <span className={styles.markCell}>
          {ended ? (
            <T3Mark size={18} />
          ) : council ? (
            <CouncilFaces size={20} />
          ) : (
            <T3Mark size={26} live={line.live} warn={line.tone === 'warn' || planWait} />
          )}
        </span>
        <section
          className={styles.card}
          data-tone={planWait ? 'warn' : line.tone}
          data-job-card={handoff.state}
        >
          <header className={styles.cardHead}>
            <div className={styles.headMain} role="status">
              <span className={styles.liveDot} data-tone={dotTone} aria-hidden="true" />
              <span className={styles.headBrand}>
                {council ? (step?.text ?? HANDOFF_COUNCIL_STEP) : T3_CODE_NAME}
              </span>
              {!council && titleText && (
                <>
                  <span className={styles.headSep} aria-hidden="true">
                    ·
                  </span>
                  <span className={styles.headTitle}>{ended && receipt ? receipt.title : titleText}</span>
                </>
              )}
            </div>
            <div className={styles.headMeta}>
              {modelShort &&
                (canMessage ? (
                  <button
                    type="button"
                    className={styles.modelPill}
                    data-maker={maker ?? undefined}
                    aria-label={JOB_WORDS.model.switch}
                    title={handoff.program ?? modelShort}
                    onClick={(e) => setModelAnchor(e.currentTarget)}
                  >
                    {maker && <span className={styles.makerDot} data-maker={maker} aria-hidden="true" />}
                    {modelShort}
                  </button>
                ) : (
                  <span className={styles.modelPillStatic} title={handoff.program ?? modelShort}>
                    {maker && <span className={styles.makerDot} data-maker={maker} aria-hidden="true" />}
                    {modelShort}
                  </span>
                ))}
              {line.clockFrom !== null && (
                <span className={styles.clock}>{handoffMinutes(line.clockFrom, now)}</span>
              )}
              {handoff.url && (
                <a
                  className={cx(styles.openLink, handoff.state === 'needs_ok' && styles.openSolid)}
                  href={handoff.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={handoffWords(locale).openInT3Code}
                  title={handoffWords(locale).openInT3Code}
                  data-handoff-open=""
                >
                  {handoff.state === 'needs_ok' ? handoffWords(locale).openInT3Code : JOB_WORDS.openShort}
                  <Icon icon={ExternalLink} size={12} />
                </a>
              )}
            </div>
          </header>

          <JobDetailsBody
            burrow={burrow}
            conversationId={conversationId}
            handoff={handoff}
            line={line}
            step={step}
            unified
            activityOpen={activityOpen}
            composerOpen={composerOpen}
            composerMode={composerMode}
            onComposerOpen={openComposer}
            onComposerClose={() => setComposerOpen(false)}
            onComposerModeChange={setComposerMode}
          />

          {showFooter && (
            <footer className={styles.cardFoot}>
              <div className={styles.footLeft}>
                <button
                  type="button"
                  className={cx(styles.footBtn, activityOpen && styles.footBtnOn)}
                  aria-expanded={activityOpen}
                  onClick={() => setActivityOpen((o) => !o)}
                  data-job-activity-toggle=""
                >
                  <Icon icon={Activity} size={13} />
                  <span>{JOB_WORDS.activity.show}</span>
                  {activityCount > 0 && <span className={styles.footCount}>{activityCount}</span>}
                  <Icon icon={activityOpen ? ChevronUp : ChevronDown} size={12} />
                </button>
                {canMessage && (
                  <button
                    type="button"
                    className={cx(styles.footBtn, composerOpen && styles.footBtnOn)}
                    aria-label={JOB_WORDS.message.open}
                    aria-expanded={composerOpen}
                    onClick={() => (composerOpen ? setComposerOpen(false) : openComposer('steer'))}
                    data-job-message-open=""
                  >
                    <Icon icon={MessageSquare} size={13} />
                    <span>{JOB_WORDS.message.short}</span>
                  </button>
                )}
              </div>
              {(canStop || canMessage) && (
                <div className={styles.footRight}>
                  {canStop && (
                    <button
                      type="button"
                      className={cx(styles.footBtn, styles.footBtnDanger)}
                      disabled={stop.isPending}
                      onClick={() => setStopConfirm(true)}
                      data-job-stop=""
                    >
                      <Icon icon={Square} size={11} />
                      <span>{JOB_WORDS.stop.button}</span>
                    </button>
                  )}
                  {canMessage && (
                    <div className={styles.moreWrap} ref={moreRef}>
                      <button
                        ref={moreButtonRef}
                        type="button"
                        className={styles.iconBtn}
                        aria-label={JOB_WORDS.more(titleText)}
                        aria-expanded={moreOpen}
                        aria-haspopup="menu"
                        onClick={() => setMoreOpen((o) => !o)}
                        data-job-more=""
                      >
                        <Icon icon={MoreHorizontal} size={15} />
                      </button>
                      {moreOpen && (
                        <div className={styles.moreMenu} role="menu">
                          <button
                            type="button"
                            role="menuitem"
                            className={styles.moreItem}
                            onClick={() => {
                              setMoreOpen(false);
                              setModelAnchor(moreButtonRef.current);
                            }}
                          >
                            <Icon icon={Sparkles} size={14} />
                            <span>{JOB_WORDS.model.switch}</span>
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className={styles.moreItem}
                            onClick={() => openComposer('restart')}
                          >
                            <Icon icon={RotateCcw} size={14} />
                            <span>{JOB_WORDS.restartTurn}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </footer>
          )}
        </section>
      </div>

      {modelAnchor && (
        <DelegationAiMenu
          burrow={burrow}
          current={null}
          title={JOB_WORDS.model.title}
          anchor={modelAnchor}
          onClose={() => setModelAnchor(null)}
          onChosen={() => {}}
          onPick={(choice) => {
            void handleConfigure(choice);
          }}
        />
      )}

      <Modal open={stopConfirm} onOpenChange={setStopConfirm} title={JOB_WORDS.stop.title}>
        <ModalTitle className={styles.modalTitle}>{JOB_WORDS.stop.title}</ModalTitle>
        <ModalDescription className={styles.modalBody}>{JOB_WORDS.stop.body}</ModalDescription>
        <div className={styles.modalActions}>
          <ModalClose asChild>
            <Button type="button" variant="secondary" size="sm">
              {JOB_WORDS.stop.keep}
            </Button>
          </ModalClose>
          <Button
            type="button"
            variant="primary"
            size="sm"
            className={styles.dangerBtn}
            disabled={stop.isPending}
            onClick={() => void handleStop()}
          >
            {JOB_WORDS.stop.confirm}
          </Button>
        </div>
      </Modal>
    </div>
  );
}

/**
 * Standalone job details box used when an ended job stays anchored mid-thread (`m.id === jobAfter`) after the
 * conversation moved on.
 */
export function JobDetails({
  burrow,
  conversationId,
  handoff,
}: {
  burrow: string;
  conversationId: string;
  handoff: Handoff;
}) {
  const [composerOpen, setComposerOpen] = useState(false);
  const [composerMode, setComposerMode] = useState<'steer' | 'queue' | 'restart'>('steer');
  const questions = jobQuestions(handoff);
  const plan = jobPlan(handoff);
  const pullRequest = jobPullRequest(handoff);
  const changes = jobChanges(handoff, 6);
  const checks = jobChecks(handoff);
  const receipt = jobReceipt(handoff);
  const canMessage = jobCanMessage(handoff);
  if (!questions && !plan && !pullRequest && !changes && !checks && !receipt && !canMessage) return null;
  return (
    <section className={styles.job}>
      <JobDetailsBody
        burrow={burrow}
        conversationId={conversationId}
        handoff={handoff}
        line={handoffLine(handoff, 'the agent')}
        step={currentStep(handoff)}
        unified={false}
        activityOpen={false}
        composerOpen={composerOpen}
        composerMode={composerMode}
        onComposerOpen={(m) => {
          setComposerMode(m);
          setComposerOpen(true);
        }}
        onComposerClose={() => setComposerOpen(false)}
        onComposerModeChange={setComposerMode}
      />
    </section>
  );
}

function JobDetailsBody({
  burrow,
  conversationId,
  handoff,
  line,
  step,
  unified,
  activityOpen,
  composerOpen,
  composerMode,
  onComposerOpen,
  onComposerClose,
  onComposerModeChange,
}: {
  burrow: string;
  conversationId: string;
  handoff: Handoff;
  line: ReturnType<typeof handoffLine>;
  step: ReturnType<typeof currentStep>;
  unified: boolean;
  activityOpen: boolean;
  composerOpen: boolean;
  composerMode: 'steer' | 'queue' | 'restart';
  onComposerOpen: (mode: 'steer' | 'queue' | 'restart') => void;
  onComposerClose: () => void;
  onComposerModeChange: (mode: 'steer' | 'queue' | 'restart') => void;
}) {
  const locale = currentLocale();
  const questions = jobQuestions(handoff);
  const plan = jobPlan(handoff);
  const pullRequest = jobPullRequest(handoff, locale);
  const changes = jobChanges(handoff, 6, locale);
  const touched = jobTouchedFiles(handoff, 8, locale);
  const hasWorkingHelpers = (handoff.helpers ?? []).some((h) => h.state === 'working');
  const helperNow = useTicker(hasWorkingHelpers, 30_000);
  const helpers = jobHelpers(handoff, helperNow, locale);
  const queue = jobQueue(handoff);
  const checks = jobChecks(handoff, locale);
  const receipt = jobReceipt(handoff, locale);
  const planWait = jobPlanWait(handoff);
  const finishLabel = jobFinishLabel(handoff, locale);
  const canMessage = jobCanMessage(handoff);
  const [touchedOpen, setTouchedOpen] = useState(false);

  const ended = handoff.state === 'ended';
  const showSummaryBand =
    unified &&
    !ended &&
    (!!handoff.said || !!step || !!handoff.project || !!handoff.branch || !!finishLabel || !!touched);

  const statusLine = handoff.said
    ? handoff.said
    : step
      ? step.text
      : handoff.state === 'checks'
        ? line.title
        : handoff.state === 'asked' || handoff.state === 'needs_ok'
          ? null
          : line.title;

  const activeStepNote =
    handoff.said && step && !step.done && step.text.toLowerCase() !== handoff.said.toLowerCase()
      ? step.text
      : null;

  return (
    <div className={styles.body} data-job-details={handoff.state}>
      {receipt && <Receipt handoff={handoff} />}

      {handoff.state === 'needs_ok' && line.now && (
        <div className={styles.warnBanner} role="status" data-job-approval="">
          <span className={styles.warnLabel}>{line.title}</span>
          <p className={styles.warnText}>{line.now}</p>
        </div>
      )}

      {showSummaryBand && (
        <div className={styles.summaryBand}>
          {statusLine && (
            <p className={styles.liveText} data-said={handoff.said ? '' : undefined}>
              {statusLine}
            </p>
          )}
          {activeStepNote && (
            <p className={styles.liveSubStep}>
              <span className={styles.subStepDot} aria-hidden="true" />
              {activeStepNote}
              {step?.detail && <code className={styles.subStepCode}>{step.detail}</code>}
            </p>
          )}
          {(handoff.project || handoff.branch || finishLabel || touched) && (
            <div className={styles.pills}>
              {handoff.project && <span className={styles.pill}>{handoff.project}</span>}
              {handoff.branch && (
                <span className={cx(styles.pill, styles.pillMono)}>
                  <Icon icon={GitBranch} size={11} />
                  {handoff.branch}
                </span>
              )}
              {finishLabel && <span className={cx(styles.pill, styles.pillAccent)}>{finishLabel}</span>}
              {touched && (
                <button
                  type="button"
                  className={cx(styles.pill, styles.pillButton)}
                  aria-expanded={touchedOpen}
                  onClick={() => setTouchedOpen((o) => !o)}
                  data-job-touched-toggle=""
                >
                  <Icon icon={FileCode2} size={11} />
                  <span>{touched.summary}</span>
                  {touched.additions !== null && <span className={styles.plus}>+{touched.additions}</span>}
                  {touched.deletions !== null && <span className={styles.minus}>−{touched.deletions}</span>}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {touched && (touchedOpen || (!unified && touched.files.length <= 4)) && (
        <div className={styles.part} data-job-touched="">
          <div className={styles.partHead}>
            <span className={styles.partTitle}>{JOB_WORDS.touched.title}</span>
            <span className={styles.partCount}>{touched.summary}</span>
          </div>
          <ul className={styles.files}>
            {touched.files.map((f) => (
              <li key={f.path} className={styles.file}>
                <span className={styles.fileName}>
                  <span className={styles.fileDir}>{f.dir}</span>
                  {f.name}
                </span>
                {f.plus && <span className={styles.plus}>{f.plus}</span>}
                {f.minus && <span className={styles.minus}>{f.minus}</span>}
                {!f.plus && !f.minus && f.edits > 1 && <span className={styles.editTag}>×{f.edits}</span>}
              </li>
            ))}
          </ul>
          {touched.more && <p className={styles.more}>{touched.more}</p>}
        </div>
      )}

      {helpers && !ended && <HelpersList helpers={helpers} />}

      {planWait && !ended && (
        <PlanWaitBar
          burrow={burrow}
          conversationId={conversationId}
          handoffId={handoff.id}
          onRequestChanges={() => onComposerOpen('steer')}
        />
      )}

      {questions && (
        <QuestionSection
          burrow={burrow}
          conversationId={conversationId}
          handoffId={questions.handoffId}
          requestId={questions.requestId}
          questions={questions.items}
        />
      )}

      {plan && <Plan key={`${handoff.id}:${plan.open}`} plan={plan} />}

      {pullRequest && (
        <div className={styles.part} data-job-pull-request={pullRequest.state}>
          <div className={styles.partHead}>
            <span className={styles.partTitle}>{JOB_WORDS.pullRequest.title}</span>
            <a
              className={styles.prLink}
              href={pullRequest.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={pullRequest.spoken}
            >
              <Icon icon={GitPullRequest} size={13} />
              {pullRequest.text}
            </a>
          </div>
        </div>
      )}

      {changes && (
        <div className={styles.part} data-job-changes="">
          <div className={styles.partHead}>
            <span className={styles.partTitle}>{JOB_WORDS.changes.title}</span>
            <span className={styles.partCount}>{changes.summary}</span>
            {changes.url && (
              <a className={styles.partLink} href={changes.url} target="_blank" rel="noopener noreferrer">
                <Icon icon={GitPullRequest} size={13} />
                {JOB_WORDS.changes.open}
              </a>
            )}
          </div>
          {changes.title && <p className={styles.summary}>{changes.title}</p>}
          <ul className={styles.files}>
            {changes.files.map((f) => (
              <li key={f.path} className={styles.file} aria-label={f.spoken}>
                <span className={styles.fileName} aria-hidden="true">
                  <span className={styles.fileDir}>{f.dir}</span>
                  {f.name}
                </span>
                <span className={styles.plus} aria-hidden="true">
                  {f.plus}
                </span>
                <span className={styles.minus} aria-hidden="true">
                  {f.minus}
                </span>
              </li>
            ))}
          </ul>
          {changes.more && <p className={styles.more}>{changes.more}</p>}
        </div>
      )}

      {checks && (
        <div className={styles.part} data-job-checks="">
          <div className={styles.partHead}>
            <span className={styles.partTitle}>{JOB_WORDS.checks.title}</span>
            <span className={styles.partCount}>{checks.count}</span>
          </div>
          {checks.failure && (
            <p className={styles.failure} role="status" data-job-failure="">
              {checks.failure}
            </p>
          )}
          <ul className={styles.checks}>
            {checks.rows.map((c) => (
              <li key={c.name} className={styles.check} data-tone={c.tone}>
                <span className={styles.checkDot} aria-hidden="true" />
                {c.url ? (
                  <a className={styles.checkName} href={c.url} target="_blank" rel="noopener noreferrer">
                    {c.name}
                  </a>
                ) : (
                  <span className={styles.checkName}>{c.name}</span>
                )}
                <span className={styles.checkWord}>{c.word}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {handoff.previews && handoff.previews.length > 0 && (
        <div className={styles.part} data-job-previews="">
          <div className={styles.previewRow}>
            {handoff.previews.map((p) => (
              <img key={p.id} className={styles.previewThumb} src={p.url} alt={p.alt} />
            ))}
          </div>
        </div>
      )}

      {queue && !ended && (
        <QueueStrip burrow={burrow} conversationId={conversationId} handoffId={handoff.id} items={queue} />
      )}

      {activityOpen && <ActivityDrawer burrow={burrow} conversationId={conversationId} handoff={handoff} />}

      {canMessage && composerOpen && (
        <MessageComposer
          burrow={burrow}
          conversationId={conversationId}
          handoffId={handoff.id}
          mode={composerMode}
          onModeChange={onComposerModeChange}
          onClose={onComposerClose}
        />
      )}

      {!unified && canMessage && !composerOpen && (
        <button
          type="button"
          className={styles.messageOpen}
          onClick={() => onComposerOpen('steer')}
          data-job-message-open=""
        >
          <Icon icon={MessageSquare} size={14} />
          {JOB_WORDS.message.open}
        </button>
      )}
    </div>
  );
}

function HelpersList({ helpers }: { helpers: JobHelpersView }) {
  return (
    <div className={styles.part} data-job-helpers="">
      <div className={styles.partHead}>
        <span className={styles.partTitle}>{JOB_WORDS.helpers.title}</span>
        <span className={styles.partCount}>{helpers.summary}</span>
      </div>
      <ul className={styles.helpers}>
        {helpers.rows.map((h) => (
          <li key={h.id} className={styles.helperRow} data-state={h.state}>
            <span className={styles.helperState} data-state={h.state} aria-hidden="true">
              {h.state === 'working' ? (
                <span className={styles.helperPulse} />
              ) : h.state === 'failed' ? (
                <Icon icon={X} size={11} />
              ) : (
                <Icon icon={Check} size={11} />
              )}
            </span>
            <div className={styles.helperText}>
              <span className={styles.helperTitle}>{h.title}</span>
              {h.step && <span className={styles.helperStep}>{h.step}</span>}
            </div>
            <div className={styles.helperMeta}>
              {h.modelLabel && (
                <span className={styles.helperModel}>
                  {h.maker && <span className={styles.makerDot} data-maker={h.maker} aria-hidden="true" />}
                  {h.modelLabel}
                </span>
              )}
              {h.time && <span className={styles.helperClock}>{h.time}</span>}
              {h.url && (
                <a
                  className={styles.helperLink}
                  href={h.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={h.title}
                  title={JOB_WORDS.helpers.open}
                >
                  <Icon icon={ExternalLink} size={12} />
                </a>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

function PlanWaitBar({
  burrow,
  conversationId,
  handoffId,
  onRequestChanges,
}: {
  burrow: string;
  conversationId: string;
  handoffId: string;
  onRequestChanges: () => void;
}) {
  const { send } = useJobActions(burrow, conversationId);
  const toast = useToast();
  const approve = async () => {
    try {
      const r = await send.mutateAsync({
        handoffId,
        text: JOB_WORDS.planWait.approveText,
        mode: 'steer',
      });
      if (r.status === 'ok') toast.show(JOB_WORDS.planWait.approved);
      else toast.show(outcomeText(r));
    } catch (err) {
      toast.show(refusalText(err, JOB_WORDS.message.failed));
    }
  };
  return (
    <div className={styles.planWait} data-job-plan-wait="">
      <div className={styles.planWaitText}>
        <strong className={styles.planWaitTitle}>{JOB_WORDS.planWait.title}</strong>
      </div>
      <div className={styles.planWaitActions}>
        <Button
          type="button"
          variant="primary"
          size="sm"
          disabled={send.isPending}
          onClick={() => void approve()}
        >
          <Icon icon={Play} size={12} />
          {JOB_WORDS.planWait.approve}
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={send.isPending}
          onClick={onRequestChanges}
        >
          {JOB_WORDS.planWait.change}
        </Button>
      </div>
    </div>
  );
}

function Plan({ plan }: { plan: NonNullable<ReturnType<typeof jobPlan>> }) {
  const [open, setOpen] = useState(plan.open);
  const id = useId();
  return (
    <div className={styles.part} data-job-plan="">
      <button
        type="button"
        className={styles.planToggle}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
      >
        <span className={styles.partTitle}>{JOB_WORDS.plan.title}</span>
        <span className={styles.partCount}>{plan.count}</span>
        <span className={styles.toggleWord}>{open ? JOB_WORDS.plan.hide : JOB_WORDS.plan.show}</span>
      </button>
      {open && (
        <ol className={styles.plan} id={id}>
          {plan.rows.map((r) => (
            <li key={r.text} className={styles.planRow} data-state={r.state} aria-label={r.spoken}>
              <span className={styles.planMark} aria-hidden="true">
                {r.state === 'done' && <Icon icon={Check} size={10} />}
              </span>
              <span aria-hidden="true">{r.text}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/**
 * Answers one or more pending T3 Code questions:
 * - One single-select question with options: instant 1-tap buttons (zero friction).
 * - Multi-select, free-text (no options), or multi-question requests: clean form with one Submit button.
 */
function QuestionSection({
  burrow,
  conversationId,
  handoffId,
  requestId,
  questions,
}: {
  burrow: string;
  conversationId: string;
  handoffId: string;
  requestId: string;
  questions: readonly JobQuestionItem[];
}) {
  const first = questions[0];
  const { answer } = useJobActions(burrow, conversationId);
  const toast = useToast();
  const [sent, setSent] = useState<string | null>(null);
  const [picked, setPicked] = useState<Record<string, string | string[]>>({});
  const isOneTap = first && questions.length === 1 && !first.multiSelect && first.options.length > 0;

  if (!first) return null;

  const submitAll = async (answers: Record<string, string | string[]>, summaryLabel: string) => {
    try {
      const r = await answer.mutateAsync({
        handoffId,
        requestId,
        answers,
      });
      if (r.status === 'ok') {
        setSent(summaryLabel);
        toast.show(
          questions.length > 1 ? JOB_WORDS.question.answeredMany : JOB_WORDS.question.answered(summaryLabel),
        );
      } else toast.show(outcomeText(r));
    } catch (err) {
      toast.show(refusalText(err, JOB_WORDS.question.failed));
    }
  };

  if (isOneTap) {
    return (
      <div className={styles.question} data-job-question="">
        <span className={styles.partTitle}>{JOB_WORDS.question.title}</span>
        <p className={styles.questionText}>{first.text}</p>
        <div className={styles.options}>
          {first.options.map((o) => (
            <button
              key={o.label}
              type="button"
              className={cx(styles.option, sent === o.label && styles.optionSent)}
              disabled={answer.isPending || sent !== null}
              onClick={() => void submitAll({ [first.questionId]: o.label }, o.label)}
              title={o.description ?? undefined}
            >
              <span className={styles.optionLabel}>{o.label}</span>
              {o.description && <span className={styles.optionHint}>{o.description}</span>}
            </button>
          ))}
        </div>
      </div>
    );
  }

  const toggleMulti = (qId: string, label: string) => {
    setPicked((prev) => {
      const cur = Array.isArray(prev[qId]) ? (prev[qId] as string[]) : [];
      const next = cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label];
      return { ...prev, [qId]: next };
    });
  };

  const canSubmit = questions.every((q) => {
    const val = picked[q.questionId];
    return Array.isArray(val) ? val.length > 0 : typeof val === 'string' && val.trim().length > 0;
  });

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || answer.isPending) return;
    const out: Record<string, string | string[]> = {};
    for (const q of questions) {
      const val = picked[q.questionId];
      if (Array.isArray(val)) out[q.questionId] = val;
      else if (typeof val === 'string') out[q.questionId] = val.trim();
    }
    const firstVal = out[first.questionId];
    const summary = Array.isArray(firstVal) ? firstVal.join(', ') : (firstVal ?? '');
    void submitAll(out, summary);
  };

  return (
    <form className={styles.question} onSubmit={handleFormSubmit} data-job-question="">
      <span className={styles.partTitle}>{JOB_WORDS.question.title}</span>
      <div className={styles.questionList}>
        {questions.map((q) => {
          const val = picked[q.questionId];
          return (
            <div key={q.questionId} className={styles.questionBlock}>
              <p className={styles.questionText}>{q.text}</p>
              {q.options.length === 0 ? (
                <input
                  type="text"
                  className={styles.questionInput}
                  value={typeof val === 'string' ? val : ''}
                  placeholder={JOB_WORDS.question.placeholder}
                  aria-label={q.text}
                  onChange={(e) => setPicked((p) => ({ ...p, [q.questionId]: e.target.value }))}
                />
              ) : q.multiSelect ? (
                <>
                  <p className={styles.questionHint}>{JOB_WORDS.question.pickMany}</p>
                  <div className={styles.options}>
                    {q.options.map((o) => {
                      const on = Array.isArray(val) && val.includes(o.label);
                      return (
                        <button
                          key={o.label}
                          type="button"
                          className={cx(styles.option, on && styles.optionSelected)}
                          aria-pressed={on}
                          onClick={() => toggleMulti(q.questionId, o.label)}
                          title={o.description ?? undefined}
                        >
                          <span className={styles.optionLabel}>
                            {on && <Icon icon={Check} size={12} />} {o.label}
                          </span>
                          {o.description && <span className={styles.optionHint}>{o.description}</span>}
                        </button>
                      );
                    })}
                  </div>
                </>
              ) : (
                <div className={styles.options}>
                  {q.options.map((o) => {
                    const on = val === o.label;
                    return (
                      <button
                        key={o.label}
                        type="button"
                        className={cx(styles.option, on && styles.optionSelected)}
                        aria-pressed={on}
                        onClick={() => setPicked((p) => ({ ...p, [q.questionId]: o.label }))}
                        title={o.description ?? undefined}
                      >
                        <span className={styles.optionLabel}>{o.label}</span>
                        {o.description && <span className={styles.optionHint}>{o.description}</span>}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className={styles.questionFoot}>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={!canSubmit || answer.isPending || sent !== null}
        >
          {JOB_WORDS.question.submit}
        </Button>
      </div>
    </form>
  );
}

function QueueStrip({
  burrow,
  conversationId,
  handoffId,
  items,
}: {
  burrow: string;
  conversationId: string;
  handoffId: string;
  items: NonNullable<ReturnType<typeof jobQueue>>;
}) {
  const { queue } = useJobActions(burrow, conversationId);
  const toast = useToast();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');

  const run = async (action: 'promote' | 'edit' | 'cancel', queuedRunId: string, text?: string) => {
    try {
      const r = await queue.mutateAsync({
        handoffId,
        action,
        queuedRunId,
        ...(text !== undefined ? { text } : {}),
      });
      if (r.status === 'ok') {
        if (action === 'edit') setEditingId(null);
        toast.show(
          action === 'promote'
            ? JOB_WORDS.queue.promoted
            : action === 'edit'
              ? JOB_WORDS.queue.edited
              : JOB_WORDS.queue.cancelled,
        );
      } else toast.show(outcomeText(r));
    } catch (err) {
      toast.show(refusalText(err, JOB_WORDS.queue.failed));
    }
  };

  return (
    <div className={styles.part} data-job-queue="">
      <div className={styles.partHead}>
        <span className={styles.partTitle}>{JOB_WORDS.queue.title}</span>
        <span className={styles.partCount}>{items.length}</span>
      </div>
      <ul className={styles.queueList}>
        {items.map((item) => {
          const isEditing = editingId === item.id;
          return (
            <li key={item.id} className={styles.queueRow}>
              {isEditing ? (
                <form
                  className={styles.queueEditForm}
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (editDraft.trim()) void run('edit', item.id, editDraft.trim());
                  }}
                >
                  <input
                    type="text"
                    className={styles.queueInput}
                    value={editDraft}
                    // biome-ignore lint/a11y/noAutofocus: user clicked Edit on this queued item
                    autoFocus
                    onChange={(e) => setEditDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') setEditingId(null);
                    }}
                  />
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={!editDraft.trim() || queue.isPending}
                  >
                    {JOB_WORDS.queue.save}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setEditingId(null)}>
                    {JOB_WORDS.message.close}
                  </Button>
                </form>
              ) : (
                <>
                  <span className={styles.queueText}>{item.text}</span>
                  <div className={styles.queueActions}>
                    <button
                      type="button"
                      className={styles.queueBtn}
                      disabled={queue.isPending}
                      onClick={() => void run('promote', item.id)}
                      title={JOB_WORDS.queue.sendNow}
                    >
                      <Icon icon={Send} size={11} />
                      <span>{JOB_WORDS.queue.sendNow}</span>
                    </button>
                    <button
                      type="button"
                      className={styles.queueIconBtn}
                      disabled={queue.isPending}
                      aria-label={JOB_WORDS.queue.edit}
                      title={JOB_WORDS.queue.edit}
                      onClick={() => {
                        setEditingId(item.id);
                        setEditDraft(item.text);
                      }}
                    >
                      <Icon icon={Pencil} size={12} />
                    </button>
                    <button
                      type="button"
                      className={styles.queueIconBtn}
                      disabled={queue.isPending}
                      aria-label={JOB_WORDS.queue.cancel}
                      title={JOB_WORDS.queue.cancel}
                      onClick={() => void run('cancel', item.id)}
                    >
                      <Icon icon={Trash2} size={12} />
                    </button>
                  </div>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
