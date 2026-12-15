import {
  codePrompts,
  problemText,
  promptAnswerReady,
  promptFocus,
  promptPartsShown,
  promptRanWord,
  promptSections,
  promptSummary,
  togglePromptPart,
} from '@whombat/client';
import { useCodeProjectSettings, usePromptParts, useTheAgent } from '@whombat/client/react';
import {
  type CodeProjectRef,
  PROMPT_ANSWER_MAX,
  type Prompt,
  type PromptBadge,
  type PromptPart,
  promptBadgesShown,
  promptMayMerge,
  WORK_KINDS,
} from '@whombat/core';
import { formatLocaleList } from '@whombat/core/i18n';
import { Search } from 'lucide-react';
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import { PROMPT_WORDS } from '../../i18n/clientWords';
import { useWebI18n } from '../../i18n/provider';
import { usePrompts, useUsePrompt } from '../prompts/usePrompts';
import { Drawer, DrawerNote } from './Drawer';
import { heldText } from './parts';
import styles from './StartDrawer.module.css';

export interface StartDrawerProps {
  burrow: string;
  project: CodeProjectRef;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The project chat's conversation id, made on first use (calls codeProjects.chat). */
  ensureChat: () => Promise<string>;
  /** One of the three starts with the assistant: the page closes the drawer and puts words in the project chat's composer. */
  onStartWithAssistant: (kind: StartKind) => void;
  /** Opens the project's settings drawer (the “{name} settings” link). */
  onOpenSettings: () => void;
  /** After a prompt started (the page reads the project again). */
  onStarted?: () => void;
}

export type StartKind = 'idea' | 'job' | 'big';

/** What the person chose since the drawer opened; each opening starts again from here. */
interface Draft {
  query: string;
  /** The prompt whose detail shows; null: the list. */
  pickedId: string | null;
  /** Each prompt's answer to its question, by prompt id, so going back to the list keeps what was typed. */
  answers: Record<string, string>;
  /** The parts ticked, by name; none: the whole project. */
  ticked: string[];
  /** Improve nearby code and Go on are chosen for one run at a time, so they start off. */
  nearby: boolean;
  goOn: boolean;
  merge: boolean;
  words: boolean;
}

const FRESH: Draft = {
  query: '',
  pickedId: null,
  answers: {},
  ticked: [],
  nearby: false,
  goOn: false,
  merge: false,
  words: false,
};

const STARTS: readonly StartKind[] = ['idea', 'job', 'big'];

/**
 * The Projects place's Start something drawer: three ways to start with the assistant, then `/code`'s repository
 * prompts grouped as `/code` groups them. A prompt's detail asks its question, the parts of the project, and the run's
 * switches, then starts it on this project from the project chat.
 */
export function StartDrawer({
  burrow,
  project,
  open,
  onOpenChange,
  ensureChat,
  onStartWithAssistant,
  onOpenSettings,
  onStarted,
}: StartDrawerProps) {
  const { t, tag } = useWebI18n();
  const ids = useId();
  const toast = useToast();
  const agent = useTheAgent(burrow).words;
  const list = usePrompts(burrow, open);
  const parts = usePromptParts(burrow, open);
  const settings = useCodeProjectSettings(burrow, open ? project.id : null);
  const { run, pending } = useUsePrompt(burrow);

  const [draft, setDraft] = useState<Draft>(FRESH);
  const [busy, setBusy] = useState(false);
  const patch = (next: Partial<Draft>) => setDraft((was) => ({ ...was, ...next }));

  // Each opening starts on the list with nothing chosen, as a new start.
  const [openSeen, setOpenSeen] = useState(open);
  if (open !== openSeen) {
    setOpenSeen(open);
    if (open) setDraft(FRESH);
  }

  const searchRef = useRef<HTMLInputElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // The parts are asked for as the drawer opens: T3 Code's first look takes a while, and it's done by the time a
  // prompt is picked.
  const selectParts = parts.select;
  useEffect(() => {
    selectParts(open ? project.t3ProjectId : null);
  }, [selectParts, open, project.t3ProjectId]);

  // Each prompt as it ran on this project only, so Recent and “Ran …” speak of this project.
  const here = useMemo(
    () =>
      codePrompts(list.prompts).map((p) => ({
        ...p,
        runs: p.runs.filter((r) => r.projectId === project.t3ProjectId),
      })),
    [list.prompts, project.t3ProjectId],
  );
  const sections = useMemo(() => promptSections(here, draft.query), [here, draft.query]);
  const picked = draft.pickedId ? (here.find((p) => p.id === draft.pickedId) ?? null) : null;

  // The search has the keyboard on the list; the back link has it on a prompt's detail.
  const onList = open && !picked;
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => (onList ? searchRef.current : backRef.current)?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open, onList]);

  const assistant = agent.name;
  const Assistant = agent.Name;
  const name = project.name;

  const pick = (prompt: Prompt) =>
    patch({
      pickedId: prompt.id,
      merge: promptMayMerge(prompt) && prompt.merge,
      words: false,
    });

  const shown = promptPartsShown(parts.projectId === project.t3ProjectId ? parts.data : null);
  const partList = shown.kind === 'list' ? shown.parts : null;

  // The kinds of work this project has its own builder for, named as Settings names them.
  const own = settings.data?.overrides.kinds;
  const ownKinds = own ? WORK_KINDS.filter((kind) => own[kind]).map((kind) => t(`sw.kind.${kind}`)) : [];

  /** The merge row: a switch, the static “Stays on a branch” for a big swing, or nothing without a repository. */
  const mergeRow = !picked || !project.repo ? null : promptMayMerge(picked) ? 'switch' : 'branch';
  const answerOf = (prompt: Prompt) => draft.answers[prompt.id] ?? '';
  const ready = !!picked && promptAnswerReady(picked, answerOf(picked)) && !busy && !pending;

  const start = async () => {
    if (!picked || !ready) return;
    setBusy(true);
    const answer = picked.ask ? answerOf(picked).trim() : '';
    const focus = promptFocus(partList, draft.ticked);
    try {
      const conversationId = await ensureChat();
      await run(
        picked,
        { conversationId },
        { id: project.t3ProjectId, title: project.name },
        {
          ownIt: draft.nearby,
          merge: mergeRow === 'switch' && draft.merge,
          ...(answer ? { answer } : {}),
          ...(focus.length ? { focus } : {}),
          ...(list.goOn && draft.goOn ? { goOn: true } : {}),
        },
      );
      onOpenChange(false);
      onStarted?.();
    } catch (err) {
      // Held back (a key it needs, an approval it asked for): the Whombat's own words; else what the server said.
      toast.show(heldText(err) ?? problemText(err, t('cps.startFailed'), tag));
    } finally {
      setBusy(false);
    }
  };

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      const first = sections[0]?.prompts[0];
      if (first && draft.query.trim()) pick(first);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      listRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
    }
  };

  const top = picked ? null : (
    <label className={styles.search}>
      <Icon icon={Search} size={18} />
      <input
        ref={searchRef}
        type="search"
        value={draft.query}
        placeholder={t('cps.search')}
        aria-label={t('cps.search')}
        autoComplete="off"
        onChange={(e) => patch({ query: e.target.value })}
        onKeyDown={onSearchKey}
        data-cps-search=""
      />
    </label>
  );

  const footer = picked ? (
    <>
      <DrawerNote>{t('cps.note')}</DrawerNote>
      <Button variant="secondary" size="lg" onClick={() => onOpenChange(false)}>
        {t('cps.cancel')}
      </Button>
      <Button variant="primary" size="lg" disabled={!ready} onClick={() => void start()} data-cps-run="">
        {busy ? t('cps.starting') : t('cps.start')}
      </Button>
    </>
  ) : null;

  const startLine: Record<StartKind, string> = {
    idea: t('cps.idea.line'),
    job: t(project.beta ? 'cps.job.lineBeta' : 'cps.job.line', { assistant: Assistant }),
    big: t('cps.big.line', { assistant: Assistant }),
  };
  const startTitle: Record<StartKind, string> = {
    idea: t('cps.idea.title'),
    job: t('cps.job.title', { assistant }),
    big: t('cps.big.title'),
  };

  const listView = (
    <div ref={listRef}>
      {draft.query.trim() ? null : (
        <div className={styles.starts}>
          {STARTS.map((kind) => (
            <button
              key={kind}
              type="button"
              className={styles.start}
              onClick={() => onStartWithAssistant(kind)}
              data-cps-start={kind}
            >
              <span className={styles.kicker}>{t('cps.with', { assistant })}</span>
              <span className={styles.startTitle}>{startTitle[kind]}</span>
              <span className={styles.startLine}>{startLine[kind]}</span>
            </button>
          ))}
        </div>
      )}
      {sections.map((section) => (
        <section key={section.id} aria-labelledby={`${ids}-${section.id}`} data-cps-section={section.id}>
          <h3 id={`${ids}-${section.id}`} className={styles.sech}>
            {section.id === 'recent' ? t('cps.recent', { name }) : PROMPT_WORDS.code.groups[section.id]}
            <span className={styles.rule} aria-hidden="true" />
          </h3>
          {section.prompts.map((p) => {
            const ran = section.id === 'recent' ? p.runs[0] : undefined;
            return (
              <button
                key={p.id}
                type="button"
                className={styles.row}
                onClick={() => pick(p)}
                data-cps-prompt={p.id}
              >
                <span className={styles.rowBody}>
                  <span className={styles.rowTitle}>
                    {p.title}
                    <Badges badges={p.badges} />
                  </span>
                  <span className={styles.rowLine}>{promptSummary(p)}</span>
                </span>
                {ran ? <span className={styles.ran}>{promptRanWord(ran.at, undefined, tag)}</span> : null}
              </button>
            );
          })}
        </section>
      ))}
      {sections.length === 0 && draft.query.trim() ? (
        <p className={styles.calm} role="status">
          {t('cps.none', { assistant })}
        </p>
      ) : list.error ? (
        <p className={styles.calm} role="status">
          {t('cps.failed')}
        </p>
      ) : null}
    </div>
  );

  const detail = picked ? (
    <PromptDetail
      ids={ids}
      prompt={picked}
      draft={draft}
      patch={patch}
      backRef={backRef}
      name={name}
      assistant={assistant}
      tag={tag}
      partList={partList}
      ownKinds={ownKinds.length ? formatLocaleList(ownKinds, tag) : null}
      goOnOffered={list.goOn}
      mergeRow={mergeRow}
      beta={project.beta}
      onOpenSettings={onOpenSettings}
      onSubmit={() => void start()}
    />
  ) : null;

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      title={t('cps.title')}
      sub={t('cps.sub', { name, assistant })}
      top={top}
      footer={footer}
    >
      {detail ?? listView}
    </Drawer>
  );
}

/** How a prompt is built to work (Swarm, Subagents, Council), as small tags; `flush` where they start a line. */
function Badges({ badges, flush = false }: { badges: readonly string[]; flush?: boolean }) {
  return (
    <>
      {promptBadgesShown(badges).map((badge: PromptBadge) => (
        <span
          key={badge}
          className={flush ? styles.tagFlush : styles.tag}
          title={PROMPT_WORDS.code.badgeHints[badge]}
          data-cps-badge={badge}
        >
          {PROMPT_WORDS.code.badges[badge]}
        </span>
      ))}
    </>
  );
}

interface PromptDetailProps {
  ids: string;
  prompt: Prompt;
  draft: Draft;
  patch: (next: Partial<Draft>) => void;
  backRef: RefObject<HTMLButtonElement | null>;
  name: string;
  assistant: string;
  tag: string | undefined;
  /** The project's main parts as T3 Code found them; null while not known (no chips then). */
  partList: readonly PromptPart[] | null;
  /** The kinds of work this project has its own builder for, as one list (“Frontend and Bug fix”); null: none. */
  ownKinds: string | null;
  goOnOffered: boolean;
  mergeRow: 'switch' | 'branch' | null;
  beta: boolean;
  onOpenSettings: () => void;
  onSubmit: () => void;
}

/** One prompt, ready to start: its question, the parts, who builds it, the run's switches and its words. */
function PromptDetail({
  ids,
  prompt,
  draft,
  patch,
  backRef,
  name,
  assistant,
  tag,
  partList,
  ownKinds,
  goOnOffered,
  mergeRow,
  beta,
  onOpenSettings,
  onSubmit,
}: PromptDetailProps) {
  const { t } = useWebI18n();
  const ran = prompt.runs[0];
  const wordsId = `${ids}-words`;
  return (
    <div data-cps-detail={prompt.id}>
      <button ref={backRef} type="button" className={styles.back} onClick={() => patch({ pickedId: null })}>
        {t('cps.back')}
      </button>
      <h3 className={styles.pdTitle}>{prompt.title}</h3>
      <p className={styles.pdLine}>{promptSummary(prompt)}</p>
      <div className={styles.meta}>
        <Badges badges={prompt.badges} flush />
        <span className={styles.mono}>
          {ran
            ? t('cps.ranOn', { ran: promptRanWord(ran.at, undefined, tag), name })
            : t('cps.notRun', { name })}
        </span>
      </div>

      {prompt.ask ? (
        <div className={styles.field}>
          <label className={styles.label} htmlFor={`${ids}-answer`}>
            {prompt.ask.question}
          </label>
          <textarea
            id={`${ids}-answer`}
            className={styles.answer}
            value={draft.answers[prompt.id] ?? ''}
            maxLength={PROMPT_ANSWER_MAX}
            placeholder={prompt.ask.hint ?? t('cps.answer')}
            onChange={(e) => patch({ answers: { ...draft.answers, [prompt.id]: e.target.value } })}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                onSubmit();
              }
            }}
            data-cps-answer=""
          />
        </div>
      ) : null}

      {partList?.length ? (
        // biome-ignore lint/a11y/useSemanticElements: a row of toggle buttons named by the label above it
        <div className={styles.field} role="group" aria-labelledby={`${ids}-parts`}>
          <div id={`${ids}-parts`} className={styles.label}>
            {t('cps.parts', { name })}
          </div>
          <div className={styles.parts}>
            <PartChip on={draft.ticked.length === 0} part="" onClick={() => patch({ ticked: [] })}>
              {t('cps.whole')}
            </PartChip>
            {partList.map((p) => (
              <PartChip
                key={p.name}
                on={draft.ticked.includes(p.name)}
                title={p.about || undefined}
                part={p.name}
                onClick={() => patch({ ticked: togglePromptPart(draft.ticked, p.name) })}
              >
                {p.name}
              </PartChip>
            ))}
          </div>
        </div>
      ) : null}

      <div className={styles.field}>
        <div className={styles.label}>{t('cps.who')}</div>
        <p className={styles.fieldText} data-cps-who={ownKinds ? 'own' : 'settings'}>
          {ownKinds ? t('cps.who.own', { name, kinds: ownKinds }) : t('cps.who.settings')}{' '}
          <button type="button" className={styles.link} onClick={onOpenSettings} data-cps-settings="">
            {t('cps.settings', { name })}
          </button>
        </p>
      </div>

      <div className={styles.field}>
        <SwitchRow
          id={`${ids}-nearby`}
          title={t('cps.nearby')}
          hint={t('cps.nearbyHint')}
          checked={draft.nearby}
          onChange={(nearby) => patch({ nearby })}
          data="nearby"
        />
        {goOnOffered ? (
          <SwitchRow
            id={`${ids}-go-on`}
            title={t('cps.goOn')}
            hint={t('cps.goOnHint')}
            checked={draft.goOn}
            onChange={(goOn) => patch({ goOn })}
            data="go-on"
          />
        ) : null}
        {mergeRow === 'switch' ? (
          <SwitchRow
            id={`${ids}-merge`}
            title={t('cps.merge')}
            hint={[
              beta ? t('cps.mergeHintBeta', { assistant }) : t('cps.mergeHint'),
              // The saved choice is named only while it stands: off, the switch speaks for itself.
              draft.merge && prompt.merge ? t('cps.mergeSaved') : '',
            ]
              .filter(Boolean)
              .join(' ')}
            checked={draft.merge}
            onChange={(merge) => patch({ merge })}
            data="merge"
          />
        ) : mergeRow === 'branch' ? (
          <div className={styles.tog} data-cps-branch="">
            <span className={styles.togText}>
              <span className={styles.togTitle}>{t('cps.branch')}</span>
              <span className={styles.togHint}>{t('cps.branchHint')}</span>
            </span>
          </div>
        ) : null}
      </div>

      <button
        type="button"
        className={styles.link}
        aria-expanded={draft.words}
        aria-controls={wordsId}
        onClick={() => patch({ words: !draft.words })}
        data-cps-words=""
      >
        {draft.words ? t('cps.hideWords') : t('cps.showWords')}
      </button>
      {draft.words ? (
        <div id={wordsId} className={styles.words}>
          {prompt.text}
        </div>
      ) : null}
    </div>
  );
}

/** A part to point the work at; several can be on. */
function PartChip({
  on,
  part,
  title,
  onClick,
  children,
}: {
  on: boolean;
  /** The part's name; empty for the whole project. */
  part: string;
  title?: string | undefined;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={on ? styles.partOn : styles.part}
      aria-pressed={on}
      title={title}
      onClick={onClick}
      data-cps-part={part}
    >
      {children}
    </button>
  );
}

/** A switch with its name and what it does; the whole row turns it. */
function SwitchRow({
  id,
  title,
  hint,
  checked,
  onChange,
  data,
}: {
  id: string;
  title: string;
  hint: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  data: string;
}) {
  return (
    <label className={styles.tog} htmlFor={id} data-cps-switch={data}>
      <span className={styles.togText}>
        <span id={`${id}-title`} className={styles.togTitle}>
          {title}
        </span>
        <span id={`${id}-hint`} className={styles.togHint}>
          {hint}
        </span>
      </span>
      <Toggle
        id={id}
        className={styles.switch}
        checked={checked}
        onCheckedChange={onChange}
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-hint`}
      />
    </label>
  );
}
