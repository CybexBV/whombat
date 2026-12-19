import {
  codePrompts,
  type DelegationAiDraft,
  delegationAiChoice,
  delegationAiDraft,
  delegationAiMenu,
  type PromptSection,
  promptAiProviders,
  promptAnswerReady,
  promptFocus,
  promptLookedWord,
  promptPartsShown,
  promptPreview,
  promptProjectRows,
  promptRanWord,
  promptSections,
  promptSummary,
  togglePromptPart,
  withAiModel,
  withAiProvider,
} from '@whombat/client';
import type { PromptParts } from '@whombat/client/react';
import {
  PROMPT_ANSWER_MAX,
  PROMPT_TEXT_MAX,
  type Prompt,
  type PromptAi,
  type PromptBadge,
  type PromptPart,
  type PromptProject,
  promptBadgesShown,
  promptMayMerge,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { ArrowRight } from 'lucide-react';
import {
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { SectionLabel } from '../../components/SectionLabel';
import { Toggle } from '../../components/Toggle';
import { DELEGATION_AI_WORDS, PROMPT_WORDS } from '../../i18n/clientWords';
import { useWebI18n } from '../../i18n/provider';
import rt from '../chats/runtime/ChatRuntime.module.css';
import { Bolt } from '../chats/runtime/ChatRuntimeButton';
import styles from './CodeJobModal.module.css';
import { promptAiLine } from './promptsModel';
import type { PromptModelsState, PromptProjectsState, UsePromptOverrides } from './usePrompts';

export interface CodeJobModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** All prompts on this Whombat; repository prompts are listed here. */
  prompts: readonly Prompt[];
  /** T3 Code projects (`prompts.projects`), fetched while the modal is open. */
  projects: PromptProjectsState;
  /** T3 Code models and efforts (`delegations.models`), fetched while the modal is open. */
  models: PromptModelsState;
  /**
   * The chosen project's main parts (`prompts.parts`), for the step after the project; absent, or a Whombat from before
   * them: no such step, and the run is on the whole project.
   */
  parts?: PromptParts;
  /** The Whombat takes “Go on with its recommendations” on a run: the last step offers the switch. */
  goOnOffered?: boolean;
  /** The Whombat takes “Helpers use the same AI” on a run: the last step offers the switch. */
  sameAiOffered?: boolean;
  /** Runs a saved repository prompt on a T3 Code project with optional per-run overrides and the person's answer. */
  onRunSaved: (prompt: Prompt, project: PromptProject, overrides: UsePromptOverrides) => Promise<boolean>;
  /** Runs a one-off custom prompt on a T3 Code project. */
  onRunCustom: (input: {
    project: PromptProject;
    text: string;
    ai: PromptAi | null;
    ownIt: boolean;
    merge: boolean;
    /** The parts the run is pointed at; empty: the whole project. */
    focus: PromptPart[];
    /** Go on with its recommendations instead of stopping to ask. */
    goOn: boolean;
    /** Start every helper on the AI chosen here. */
    sameAi: boolean;
  }) => Promise<boolean>;
  now?: Date;
}

/**
 * The `/code` launcher modal, in four steps. First the prompt: a saved repository prompt from a grouped, searchable
 * list with a preview beside it (and its question answered, when it asks one), or custom words. Then the T3 Code
 * project. Then the project's main parts the work is about (the whole project unless some are ticked), from T3 Code's
 * look at it. Then T3 Code's own provider, model and effort (never Whombat's chat models) and the improve-nearby,
 * go-on and merge switches.
 */
/** Each badge's colour class; Swarm keeps the base tone. */
const BADGE_TONE: Record<PromptBadge, 'badgeSubagents' | 'badgeCouncil' | null> = {
  swarm: null,
  subagents: 'badgeSubagents',
  council: 'badgeCouncil',
};

export function CodeJobModal(props: CodeJobModalProps) {
  return (
    <Modal open={props.open} onOpenChange={props.onOpenChange} padded={false} className={styles.modal}>
      {props.open && <CodeJobForm {...props} />}
    </Modal>
  );
}

/** A row of the list: the same prompt can show twice (Recent and its own group), so a row is its section and id. */
interface Row {
  section: PromptSection<Prompt>['id'];
  prompt: Prompt;
}

/** The launcher's steps, in order: the prompt, the project, its parts, then the AI and options. */
const STEPS = ['prompt', 'project', 'parts', 'model'] as const;
type Step = (typeof STEPS)[number];

const rowKey = (row: Pick<Row, 'section'> & { id: string }) => `${row.section}:${row.id}`;

function CodeJobForm({
  onOpenChange,
  prompts,
  projects,
  models,
  parts,
  goOnOffered = false,
  sameAiOffered = false,
  onRunSaved,
  onRunCustom,
  now,
}: CodeJobModalProps) {
  const ids = useId();
  const { locale } = useWebI18n();
  const repoPrompts = useMemo(() => codePrompts(prompts), [prompts]);
  const [step, setStep] = useState<Step>('prompt');
  const [mode, setMode] = useState<'saved' | 'custom'>(() => (repoPrompts.length > 0 ? 'saved' : 'custom'));
  const [query, setQuery] = useState('');
  const [active, setActive] = useState<{ section: Row['section']; id: string } | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [need, setNeed] = useState(false);
  /** What went on to the project last: a prompt's id, or `custom`; its defaults are loaded only when it changes. */
  const [chosenKey, setChosenKey] = useState<string | null>(null);
  const [customText, setCustomText] = useState('');
  const [projectSearch, setProjectSearch] = useState('');
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [aiDraft, setAiDraft] = useState<DelegationAiDraft>(() => delegationAiDraft(null));
  const [ownIt, setOwnIt] = useState(false);
  const [merge, setMerge] = useState(false);
  /** Off on each opening: going on without the person is chosen for one run at a time. */
  const [goOn, setGoOn] = useState(false);
  /** Off on each opening, like going on: helpers on other models stay the usual way. */
  const [sameAi, setSameAi] = useState(false);
  /** The parts ticked per project, by name; none: the whole project. */
  const [ticked, setTicked] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const customRef = useRef<HTMLTextAreaElement>(null);
  const answerRef = useRef<HTMLTextAreaElement>(null);
  const stepRef = useRef<HTMLDivElement>(null);

  const sections = useMemo(() => promptSections(repoPrompts, query), [repoPrompts, query]);
  const rows = useMemo<Row[]>(
    () => sections.flatMap((s) => s.prompts.map((prompt) => ({ section: s.id, prompt }))),
    [sections],
  );
  // The active row as kept, else the same prompt in another section, else the first row.
  const activeIndex = useMemo(() => {
    if (!rows.length) return -1;
    if (active) {
      const exact = rows.findIndex((r) => r.section === active.section && r.prompt.id === active.id);
      if (exact >= 0) return exact;
      const same = rows.findIndex((r) => r.prompt.id === active.id);
      if (same >= 0) return same;
    }
    return 0;
  }, [rows, active]);
  const activeRow = activeIndex >= 0 ? (rows[activeIndex] ?? null) : null;
  const previewed = activeRow?.prompt ?? null;

  const chosenPrompt = useMemo(
    () => (mode === 'saved' && chosenKey ? (repoPrompts.find((p) => p.id === chosenKey) ?? null) : null),
    [mode, chosenKey, repoPrompts],
  );
  const mayMerge = chosenPrompt ? promptMayMerge(chosenPrompt) : true;

  const projectRows = useMemo(
    () => promptProjectRows(chosenPrompt, projects.projects ?? [], projectSearch),
    [chosenPrompt, projects.projects, projectSearch],
  );
  const projectsReady = projects.t3 === 'ready' && projects.projects !== null;
  const projectsUnavailable =
    projects.t3 === 'not_connected' || projects.t3 === 'unreachable' ? projects.t3 : null;

  // Auto-select the only project when T3 Code has exactly one.
  const onlyProjectId =
    projectsReady && projects.projects?.length === 1 ? (projects.projects[0]?.id ?? null) : null;
  useEffect(() => {
    if (onlyProjectId && !selectedProjectId) setSelectedProjectId(onlyProjectId);
  }, [onlyProjectId, selectedProjectId]);

  const selectedProject = useMemo(
    () => (projects.projects ?? []).find((p) => p.id === selectedProjectId) ?? null,
    [projects.projects, selectedProjectId],
  );

  // The parts follow the chosen project; choosing one asks T3 Code to look at it when the Whombat has no fresh list.
  const selectParts = parts?.select;
  useEffect(() => {
    selectParts?.(selectedProjectId);
  }, [selectParts, selectedProjectId]);
  const steps = STEPS.filter((s) => s !== 'parts' || (parts && parts.supported !== false));
  const after = (from: Step) => steps.find((s) => STEPS.indexOf(s) > STEPS.indexOf(from)) ?? from;
  const before = (from: Step) => steps.findLast((s) => STEPS.indexOf(s) < STEPS.indexOf(from)) ?? from;
  const partsShown = steps.includes('parts');
  // A Whombat from before the parts said so while that step showed: on to the model.
  useEffect(() => {
    if (step === 'parts' && !partsShown) setStep('model');
  }, [step, partsShown]);
  const shownParts = promptPartsShown(parts?.projectId === selectedProjectId ? parts?.data : null);
  const partList = shownParts.kind === 'list' ? shownParts.parts : null;
  const tickedNames = selectedProjectId ? (ticked[selectedProjectId] ?? []) : [];
  const setTickedNames = (names: string[]) => {
    if (selectedProjectId) setTicked((was) => ({ ...was, [selectedProjectId]: names }));
  };

  // The first field of each step gets the keyboard.
  useEffect(() => {
    const box = stepRef.current;
    if (step === 'project') {
      (
        box?.querySelector<HTMLElement>('[data-code-project-search], [data-code-project]') ??
        box?.querySelector<HTMLElement>('[data-code-change]')
      )?.focus();
    } else if (step === 'parts') {
      box?.querySelector<HTMLElement>('[data-code-part] input')?.focus();
    } else if (step === 'model') {
      box?.querySelector<HTMLElement>('[data-code-provider] input:checked')?.focus();
    } else if (mode === 'custom') customRef.current?.focus();
    else searchRef.current?.focus();
  }, [step, mode]);

  // Keep the active row in view as the arrows move it.
  const activeKey = activeRow ? rowKey({ section: activeRow.section, id: activeRow.prompt.id }) : null;
  useLayoutEffect(() => {
    if (activeKey) document.getElementById(`${ids}-row-${activeKey}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeKey, ids]);

  const options = models.options;
  const savedAiLabel = chosenPrompt?.ai
    ? {
        ...chosenPrompt.ai,
        label:
          promptAiLine({ ...chosenPrompt.ai, effort: null, fast: null }, options) ?? chosenPrompt.ai.model,
      }
    : null;
  const menu = options ? delegationAiMenu(options, aiDraft, savedAiLabel) : null;
  const providers = options ? promptAiProviders(options, aiDraft) : null;

  const answerOf = (prompt: Prompt | null) => (prompt ? (answers[prompt.id] ?? '') : '');

  const activate = (row: Row) => {
    setActive({ section: row.section, id: row.prompt.id });
    setNeed(false);
  };

  const move = (by: 1 | -1) => {
    if (!rows.length) return;
    const next = rows[(activeIndex + by + rows.length) % rows.length];
    if (next) activate(next);
  };

  /** The first step's Choose: on to the project with this prompt, once its question is answered. */
  const choose = () => {
    setError(null);
    if (mode === 'custom') {
      if (!customText.trim()) {
        customRef.current?.focus();
        return;
      }
      if (chosenKey !== 'custom') {
        setChosenKey('custom');
        setOwnIt(false);
        setMerge(false);
      }
      setStep('project');
      return;
    }
    const prompt = previewed;
    if (!prompt) return;
    if (!promptAnswerReady(prompt, answerOf(prompt))) {
      setNeed(true);
      answerRef.current?.focus();
      return;
    }
    setNeed(false);
    if (chosenKey !== prompt.id) {
      // A newly chosen prompt brings its own settings.
      setChosenKey(prompt.id);
      setOwnIt(prompt.ownIt);
      setMerge(promptMayMerge(prompt) && prompt.merge);
      setAiDraft(
        prompt.ai
          ? {
              provider: prompt.ai.provider,
              model: prompt.ai.model,
              effort: prompt.ai.effort,
              fast: prompt.ai.fast,
            }
          : delegationAiDraft(null),
      );
    }
    setStep('project');
  };

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      move(event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose();
    }
  };

  const switchMode = (next: 'saved' | 'custom') => {
    setMode(next);
    setNeed(false);
    setError(null);
  };

  const hasPrompt = mode === 'saved' ? chosenPrompt !== null : customText.trim().length > 0;
  const canNext = hasPrompt && selectedProject !== null && !projectsUnavailable;
  const canStart = step === 'model' && canNext && !busy;
  const canChoose = mode === 'saved' ? previewed !== null : customText.trim().length > 0;

  const start = async () => {
    if (!canStart || !selectedProject) return;
    setBusy(true);
    setError(null);
    const ai = delegationAiChoice(aiDraft, options ?? []);
    const answer = chosenPrompt?.ask ? answerOf(chosenPrompt).trim() : '';
    // Only a Whombat that answered with the parts gets them: one from before refuses the field.
    const focus = partsShown ? promptFocus(partList, tickedNames) : [];
    try {
      const ok =
        mode === 'saved' && chosenPrompt
          ? await onRunSaved(chosenPrompt, selectedProject, {
              ai,
              ownIt,
              merge: mayMerge && merge,
              ...(answer ? { answer } : {}),
              ...(focus.length ? { focus } : {}),
              ...(goOnOffered && goOn ? { goOn: true } : {}),
              ...(sameAiOffered && sameAi ? { sameAi: true } : {}),
            })
          : await onRunCustom({
              project: selectedProject,
              text: customText.trim(),
              ai,
              ownIt,
              merge,
              focus,
              goOn: goOnOffered && goOn,
              sameAi: sameAiOffered && sameAi,
            });
      if (ok) onOpenChange(false);
      else setError(PROMPT_WORDS.useFailed);
    } catch {
      setError(PROMPT_WORDS.useFailed);
    } finally {
      setBusy(false);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (step === 'prompt') choose();
    else if (step === 'project' || step === 'parts') {
      if (canNext) setStep(after(step));
    } else void start();
  };

  const w = PROMPT_WORDS.code;
  const aiW = DELEGATION_AI_WORDS;
  const listId = `${ids}-prompts`;
  const optionId = (row: Row) => `${ids}-row-${rowKey({ section: row.section, id: row.prompt.id })}`;

  const tabs = (
    <div className={styles.tabs} role="tablist" aria-label={w.promptLabel}>
      <button
        type="button"
        role="tab"
        aria-selected={mode === 'saved'}
        className={cx(styles.tab, mode === 'saved' && styles.tabOn)}
        onClick={() => switchMode('saved')}
        data-code-tab="saved"
      >
        {w.savedTab}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={mode === 'custom'}
        className={cx(styles.tab, mode === 'custom' && styles.tabOn)}
        onClick={() => switchMode('custom')}
        data-code-tab="custom"
      >
        {w.customTab}
      </button>
    </div>
  );

  const preview = (prompt: Prompt) => {
    const answer = answerOf(prompt);
    const needed = need && !answer.trim();
    return (
      <div className={styles.preview} data-code-preview={prompt.id}>
        <div className={styles.previewGroup}>
          <span>{w.groups[prompt.group]}</span>
          {prompt.group === 'big' && <span className={styles.bigTag}>{w.bigTag}</span>}
        </div>
        <h3 className={styles.previewTitle}>{prompt.title}</h3>
        <p className={styles.previewDescription}>
          {prompt.description?.trim() || (
            <>
              <span className={styles.quietText}>{w.noDescription} </span>
              {promptPreview(prompt.text)}
            </>
          )}
        </p>
        <dl className={styles.facts}>
          {promptBadgesShown(prompt.badges).length > 0 && (
            <>
              <dt>{w.builtFor}</dt>
              <dd className={styles.badgeFacts} data-code-built-for="">
                {promptBadgesShown(prompt.badges).map((badge) => (
                  <span key={badge} className={styles.badgeFact}>
                    <span className={cx(styles.badge, BADGE_TONE[badge] && styles[BADGE_TONE[badge]])}>
                      {w.badges[badge]}
                    </span>
                    <span className={styles.quietText}>{w.badgeHints[badge]}</span>
                  </span>
                ))}
              </dd>
            </>
          )}
          <dt>{w.uses}</dt>
          <dd data-code-skills="">
            {prompt.skills.length ? (
              prompt.skills.map((skill) => (
                <span key={skill} className={styles.chip}>
                  {skill}
                </span>
              ))
            ) : (
              <span className={styles.quietText}>{w.noSkills}</span>
            )}
          </dd>
          <dt>{w.ran}</dt>
          <dd>
            {prompt.runs.length ? (
              prompt.runs.map((run, i) => (
                <span key={run.projectId}>
                  {run.title.trim() || run.projectId} · {promptRanWord(run.at, now)}
                  {i < prompt.runs.length - 1 && <span className={styles.quietText}>,</span>}
                </span>
              ))
            ) : (
              <span className={styles.quietText}>{w.notYet}</span>
            )}
          </dd>
        </dl>
        {prompt.ask && (
          <div className={cx(styles.ask, needed && styles.askNeeded)} data-code-ask={needed ? 'needed' : ''}>
            <label htmlFor={`${ids}-answer`} className={styles.askQuestion}>
              {prompt.ask.question}
            </label>
            <textarea
              ref={answerRef}
              id={`${ids}-answer`}
              className={styles.askField}
              value={answer}
              maxLength={PROMPT_ANSWER_MAX}
              placeholder={prompt.ask.hint ?? undefined}
              aria-invalid={needed || undefined}
              aria-describedby={`${ids}-answer-hint`}
              onChange={(e) => {
                const value = e.target.value;
                setAnswers((was) => ({ ...was, [prompt.id]: value }));
                if (value.trim()) setNeed(false);
              }}
              data-code-answer=""
            />
            <small id={`${ids}-answer-hint`} className={styles.askHint}>
              {needed ? w.askNeeded : w.askGoes}
            </small>
          </div>
        )}
        <details className={styles.words}>
          <summary>
            {interpolate(w.showWordsCount, { count: prompt.text.length.toLocaleString(locale) })}
          </summary>
          <pre>{prompt.text}</pre>
        </details>
      </div>
    );
  };

  const stepOne =
    mode === 'saved' ? (
      <div className={styles.pick}>
        <div className={styles.listbox}>
          <div className={styles.searchRow}>
            <input
              ref={searchRef}
              type="text"
              className={styles.search}
              value={query}
              placeholder={w.promptSearch}
              aria-label={w.promptSearch}
              role="combobox"
              aria-expanded={rows.length > 0}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={activeRow ? optionId(activeRow) : undefined}
              autoComplete="off"
              onChange={(e) => {
                setQuery(e.target.value);
                setNeed(false);
              }}
              onKeyDown={onSearchKey}
              data-code-search=""
            />
            <span className={styles.kbd} aria-hidden="true">
              ↑↓
            </span>
            {tabs}
          </div>
          {repoPrompts.length === 0 ? (
            <p className={styles.quiet} role="status">
              {w.promptEmpty}
            </p>
          ) : rows.length === 0 ? (
            <p className={styles.quiet} role="status">
              {w.promptNone}
            </p>
          ) : (
            <div className={styles.rows} role="listbox" id={listId} aria-label={w.promptLabel}>
              {sections.map((section) => (
                // biome-ignore lint/a11y/useSemanticElements: a group of options inside the listbox
                <div key={section.id} role="group" aria-labelledby={`${ids}-group-${section.id}`}>
                  <div className={styles.groupLabel} data-code-group={section.id}>
                    <SectionLabel as="span" size="sm" id={`${ids}-group-${section.id}`}>
                      {w.groups[section.id]}
                    </SectionLabel>
                    <SectionLabel as="span" size="sm" aria-hidden="true">
                      {section.prompts.length}
                    </SectionLabel>
                  </div>
                  {section.prompts.map((p) => {
                    const row: Row = { section: section.id, prompt: p };
                    const on = activeRow?.section === section.id && activeRow.prompt.id === p.id;
                    const summary = promptSummary(p);
                    return (
                      // biome-ignore lint/a11y/useFocusableInteractive: the search box keeps the keyboard and points at the active row
                      <div
                        key={p.id}
                        id={optionId(row)}
                        role="option"
                        aria-selected={on}
                        className={cx(styles.row, on && styles.rowOn)}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          activate(row);
                          searchRef.current?.focus();
                        }}
                        onDoubleClick={choose}
                        onKeyDown={() => {}}
                        data-code-prompt={p.id}
                        data-code-section={section.id}
                      >
                        {p.group === 'big' ? (
                          <span className={styles.bigMark} role="img" aria-label={w.groups.big} />
                        ) : (
                          <span className={styles.markSpace} aria-hidden="true" />
                        )}
                        <span className={styles.rowBody}>
                          <span className={styles.rowTitle}>
                            <span className={styles.rowTitleText}>{p.title}</span>
                            {p.ask && (
                              <span className={styles.asksMark} title={p.ask.question} data-code-asks="">
                                {w.asksMark}
                              </span>
                            )}
                            {promptBadgesShown(p.badges).map((badge) => (
                              <span
                                key={badge}
                                className={cx(styles.badge, BADGE_TONE[badge] && styles[BADGE_TONE[badge]])}
                                title={w.badgeHints[badge]}
                                data-code-badge={badge}
                              >
                                {w.badges[badge]}
                              </span>
                            ))}
                          </span>
                          <span
                            className={cx(
                              styles.rowSummary,
                              !p.description?.trim() && styles.rowSummaryWords,
                            )}
                          >
                            {summary}
                          </span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </div>
        {previewed ? preview(previewed) : <div className={styles.preview} />}
      </div>
    ) : (
      <div className={cx(styles.listbox, styles.custom)}>
        <div className={cx(styles.searchRow, styles.customHead)}>
          <SectionLabel as="label" htmlFor={`${ids}-custom`}>
            {w.customTab}
          </SectionLabel>
          {tabs}
        </div>
        <textarea
          ref={customRef}
          id={`${ids}-custom`}
          className={styles.textarea}
          value={customText}
          maxLength={PROMPT_TEXT_MAX}
          placeholder={w.customPlaceholder}
          aria-label={w.customPlaceholder}
          onChange={(e) => {
            setCustomText(e.target.value);
            setError(null);
          }}
          data-code-custom=""
        />
      </div>
    );

  const chosenTitle = chosenPrompt ? chosenPrompt.title : w.customTab;
  const chosenAnswer = chosenPrompt?.ask ? answerOf(chosenPrompt).trim() : '';
  const chosenLine = chosenPrompt ? promptSummary(chosenPrompt) : promptPreview(customText);

  const chosenBox = (
    <div className={styles.chosen} data-code-chosen={chosenPrompt?.id ?? 'custom'}>
      <div className={styles.chosenBody}>
        <b className={styles.chosenTitle}>{chosenTitle}</b>
        {chosenAnswer ? (
          <q className={styles.chosenAnswer}>{chosenAnswer}</q>
        ) : (
          <span className={styles.chosenLine}>{chosenLine}</span>
        )}
      </div>
      <Button type="button" variant="link" size="sm" onClick={() => setStep('prompt')} data-code-change="">
        {w.change}
      </Button>
    </div>
  );

  const stepProject = (
    <div className={styles.stepBody} ref={stepRef}>
      {chosenBox}
      <div className={styles.section}>
        <SectionLabel as="span" id={`${ids}-project`}>
          {w.projectLabel}
        </SectionLabel>
        <div className={styles.box}>
          {projectsUnavailable ? (
            <p className={styles.quiet} role="status" data-code-projects-state={projectsUnavailable}>
              {PROMPT_WORDS.t3[projectsUnavailable]}
            </p>
          ) : !projectsReady ? (
            <p className={styles.quiet} role="status">
              {PROMPT_WORDS.pickLoading}
            </p>
          ) : (projects.projects ?? []).length === 0 ? (
            <p className={styles.quiet} role="status">
              {PROMPT_WORDS.pickEmpty}
            </p>
          ) : (
            <>
              {(projects.projects ?? []).length > 3 && (
                <input
                  type="text"
                  className={styles.projectSearch}
                  value={projectSearch}
                  placeholder={PROMPT_WORDS.pickSearch}
                  aria-label={PROMPT_WORDS.pickSearch}
                  onChange={(e) => setProjectSearch(e.target.value)}
                  data-code-project-search=""
                />
              )}
              {projectRows.length === 0 ? (
                <p className={styles.quiet} role="status">
                  {PROMPT_WORDS.pickNone}
                </p>
              ) : (
                <div className={styles.list} role="listbox" aria-labelledby={`${ids}-project`}>
                  {projectRows.map((row) => {
                    const on = row.id === selectedProjectId;
                    return (
                      <button
                        key={row.id}
                        type="button"
                        role="option"
                        aria-selected={on}
                        className={cx(styles.option, on && styles.optionOn)}
                        onClick={() => {
                          setSelectedProjectId(row.id);
                          setError(null);
                        }}
                        onDoubleClick={() => setStep(after('project'))}
                        data-code-project={row.id}
                      >
                        <span className={styles.check} aria-hidden="true">
                          {on ? '✓' : ''}
                        </span>
                        <span className={styles.rowBody}>
                          <span className={styles.optionTitle}>{row.title || row.id}</span>
                          {row.folder && <span className={styles.folder}>{row.folder}</span>}
                        </span>
                        {row.ranAt && <span className={styles.ran}>{promptRanWord(row.ranAt, now)}</span>}
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );

  const projectTitle = selectedProject ? selectedProject.title || selectedProject.id : '';
  const lookingNote = (
    <div className={styles.quiet} role="status" data-code-parts-state="looking">
      <span className={styles.partsLooking}>{interpolate(w.partsLooking, { project: projectTitle })}</span>
      <span className={styles.hint}>{w.partsLookingHint}</span>
    </div>
  );
  const lookAgainButton = (
    <Button
      type="button"
      variant="link"
      size="sm"
      onClick={() => parts?.lookAgain()}
      data-code-parts-again=""
    >
      {w.partsLookAgain}
    </Button>
  );

  const partRow = (
    key: string,
    on: boolean,
    title: string,
    line: string,
    paths: string | null,
    flip: () => void,
  ) => (
    <label key={key} className={cx(styles.option, on && styles.optionOn)} data-code-part={key}>
      <input type="checkbox" className={rt.srOnly} checked={on} onChange={flip} />
      <span className={styles.check} aria-hidden="true">
        {on ? '✓' : ''}
      </span>
      <span className={styles.rowBody}>
        <span className={styles.optionTitle}>{title}</span>
        {line && <span className={styles.partAbout}>{line}</span>}
        {paths && <span className={styles.folder}>{paths}</span>}
      </span>
    </label>
  );

  const stepParts = (
    <div className={styles.stepBody} ref={stepRef}>
      {chosenBox}
      <div className={styles.section}>
        <SectionLabel as="span" id={`${ids}-parts`}>
          {w.partsLabel}
        </SectionLabel>
        <span className={styles.hint}>{w.partsHint}</span>
        <div className={styles.box}>
          {shownParts.kind === 't3' ? (
            <p className={styles.quiet} role="status" data-code-parts-state={shownParts.t3}>
              {PROMPT_WORDS.t3[shownParts.t3]}
            </p>
          ) : (
            <>
              <fieldset className={styles.partsList} aria-labelledby={`${ids}-parts`}>
                {partRow('whole', tickedNames.length === 0, w.partsWhole, w.partsWholeHint, null, () =>
                  setTickedNames([]),
                )}
                {partList?.map((p) =>
                  partRow(
                    p.name,
                    tickedNames.includes(p.name),
                    p.name,
                    p.about,
                    p.paths.length ? p.paths.join(' · ') : null,
                    () => setTickedNames(togglePromptPart(tickedNames, p.name)),
                  ),
                )}
              </fieldset>
              {shownParts.kind === 'list' ? (
                <div
                  className={styles.partsFoot}
                  data-code-parts-state={shownParts.looking ? 'again' : 'found'}
                >
                  <span>{shownParts.lookedAt ? promptLookedWord(shownParts.lookedAt, now, locale) : ''}</span>
                  {shownParts.looking ? <span role="status">{w.partsLookingAgain}</span> : lookAgainButton}
                </div>
              ) : shownParts.kind === 'failed' ? (
                <div className={styles.partsFoot} role="status" data-code-parts-state="failed">
                  <span>{w.partsFailed}</span>
                  {lookAgainButton}
                </div>
              ) : (
                lookingNote
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );

  const stepModel = (
    <div className={styles.stepModel} ref={stepRef}>
      {/* Provider, model and effort: T3 Code's own */}
      <div className={styles.section} data-code-models="">
        {!menu || !providers ? (
          <>
            <SectionLabel as="span">{w.modelLabel}</SectionLabel>
            <div className={styles.box}>
              <p className={styles.quiet} role="status">
                {models.t3 && models.t3 !== 'ready' ? aiW.t3[models.t3] : aiW.loading}
              </p>
            </div>
          </>
        ) : (
          <>
            <SectionLabel as="span" id={`${ids}-provider`}>
              {w.providerLabel}
            </SectionLabel>
            <fieldset className={styles.providers} aria-labelledby={`${ids}-provider`}>
              {[{ id: '', name: PROMPT_WORDS.aiDefault, on: !aiDraft.provider }, ...providers.providers].map(
                (p) => (
                  <label
                    key={p.id || 'default'}
                    className={cx(styles.provider, p.on && styles.providerOn)}
                    data-code-provider={p.id || 'default'}
                  >
                    <input
                      type="radio"
                      className={rt.srOnly}
                      name={`${ids}-provider`}
                      checked={p.on}
                      onChange={() => setAiDraft(withAiProvider(options ?? [], aiDraft, p.id || null))}
                    />
                    {p.name}
                  </label>
                ),
              )}
            </fieldset>

            {providers.models.length > 0 && (
              <>
                <SectionLabel as="span" id={`${ids}-model`} className={styles.subLabel}>
                  {w.modelLabel}
                </SectionLabel>
                <div className={styles.box}>
                  <div className={styles.modelsList}>
                    <fieldset
                      className={cx(rt.models, styles.modelsFieldset)}
                      aria-labelledby={`${ids}-model`}
                    >
                      {providers.models.map((m) => (
                        <label
                          key={m.key}
                          className={cx(rt.model, m.on && rt.modelOn)}
                          data-code-model={m.key}
                        >
                          <input
                            type="radio"
                            className={rt.srOnly}
                            name={`${ids}-model`}
                            checked={m.on}
                            onChange={() => setAiDraft(withAiModel(options ?? [], aiDraft, m.key))}
                          />
                          <span className={rt.check} aria-hidden="true">
                            {m.on ? '✓' : ''}
                          </span>
                          <span className={rt.modelName}>{m.label}</span>
                        </label>
                      ))}
                    </fieldset>
                  </div>
                  {menu.efforts.length > 0 && (
                    <div className={styles.effortBlock} data-code-efforts="">
                      <div id={`${ids}-effort`} className={rt.label}>
                        {aiW.effort}
                      </div>
                      <fieldset className={rt.efforts} aria-labelledby={`${ids}-effort`}>
                        {menu.efforts.map((e) => (
                          <label
                            key={e.value}
                            className={cx(rt.effort, e.on && rt.effortOn)}
                            data-code-effort={e.value}
                          >
                            <input
                              type="radio"
                              className={rt.srOnly}
                              name={`${ids}-effort`}
                              checked={e.on}
                              onChange={() => setAiDraft({ ...aiDraft, effort: e.value })}
                            />
                            {e.word}
                          </label>
                        ))}
                      </fieldset>
                    </div>
                  )}
                  {menu.fast !== null && (
                    <div className={rt.fastRow} data-code-fast="">
                      <span className={rt.fastBolt}>
                        <Bolt size={16} />
                      </span>
                      <div className={rt.fastText}>
                        <div className={rt.fastTitle}>{aiW.fast}</div>
                        <div id={`${ids}-fast`} className={rt.fastHint}>
                          {aiW.fastHint}
                        </div>
                      </div>
                      <Toggle
                        className={cx(rt.switch, menu.fast && rt.switchOn)}
                        checked={menu.fast}
                        aria-label={aiW.fast}
                        aria-describedby={`${ids}-fast`}
                        onCheckedChange={(on) => setAiDraft({ ...aiDraft, fast: on })}
                      />
                    </div>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </div>

      <div className={styles.section}>
        <SectionLabel as="span">{w.optionsLabel}</SectionLabel>
        <div className={styles.box}>
          <div className={styles.switchRow}>
            <span className={styles.switchText}>
              <label htmlFor={`${ids}-own`} className={styles.switchTitle}>
                {PROMPT_WORDS.ownIt}
              </label>
              <span id={`${ids}-own-hint`} className={styles.hint}>
                {PROMPT_WORDS.ownItHint}
              </span>
            </span>
            <Toggle
              id={`${ids}-own`}
              checked={ownIt}
              aria-describedby={`${ids}-own-hint`}
              onCheckedChange={setOwnIt}
            />
          </div>
          {goOnOffered ? (
            <div className={styles.switchRow}>
              <span className={styles.switchText}>
                <label htmlFor={`${ids}-go-on`} className={styles.switchTitle}>
                  {w.goOn}
                </label>
                <span id={`${ids}-go-on-hint`} className={styles.hint}>
                  {w.goOnHint}
                </span>
              </span>
              <Toggle
                id={`${ids}-go-on`}
                checked={goOn}
                aria-describedby={`${ids}-go-on-hint`}
                onCheckedChange={setGoOn}
              />
            </div>
          ) : null}
          {sameAiOffered ? (
            <div className={styles.switchRow}>
              <span className={styles.switchText}>
                <label htmlFor={`${ids}-same-ai`} className={styles.switchTitle}>
                  {w.sameAi}
                </label>
                <span id={`${ids}-same-ai-hint`} className={styles.hint}>
                  {w.sameAiHint}
                </span>
              </span>
              <Toggle
                id={`${ids}-same-ai`}
                checked={sameAi}
                aria-describedby={`${ids}-same-ai-hint`}
                onCheckedChange={setSameAi}
              />
            </div>
          ) : null}
          {mayMerge ? (
            <div className={styles.switchRow}>
              <span className={styles.switchText}>
                <label htmlFor={`${ids}-merge`} className={styles.switchTitle}>
                  {PROMPT_WORDS.merge}
                </label>
                <span id={`${ids}-merge-hint`} className={styles.hint}>
                  {PROMPT_WORDS.mergeHint}
                </span>
              </span>
              <Toggle
                id={`${ids}-merge`}
                checked={merge}
                aria-describedby={`${ids}-merge-hint`}
                onCheckedChange={setMerge}
              />
            </div>
          ) : (
            <p className={styles.note} data-code-no-merge="">
              {w.bigNoMerge}
            </p>
          )}
        </div>
      </div>
    </div>
  );

  const stepWords: Record<Step, string> = {
    prompt: w.stepPrompt,
    project: w.stepProject,
    parts: w.stepParts,
    model: w.stepAi,
  };

  return (
    <form className={styles.form} onSubmit={submit} noValidate data-code-job-modal="" data-code-step={step}>
      <div className={styles.head}>
        <ModalTitle className={styles.title}>{w.title}</ModalTitle>
        <ol className={styles.steps}>
          {steps.map((name, n) => (
            <li
              key={name}
              className={cx(styles.stepItem, step === name && styles.stepOn)}
              aria-current={step === name ? 'step' : undefined}
            >
              {n + 1} {stepWords[name]}
            </li>
          ))}
        </ol>
      </div>

      {step === 'prompt'
        ? stepOne
        : step === 'project'
          ? stepProject
          : step === 'parts' && partsShown
            ? stepParts
            : stepModel}

      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}

      <div className={styles.foot}>
        <span className={styles.keys}>{step === 'prompt' && mode === 'saved' ? w.keys : ''}</span>
        {step === 'prompt' ? (
          <div className={styles.actions}>
            <Button type="button" variant="secondary" size="lg" onClick={() => onOpenChange(false)}>
              {PROMPT_WORDS.cancel}
            </Button>
            <Button
              type="button"
              variant="primary"
              size="lg"
              disabled={!canChoose}
              onClick={choose}
              iconEnd={<Icon icon={ArrowRight} size={15} />}
              data-code-choose=""
            >
              {w.choose}
            </Button>
          </div>
        ) : step === 'project' || step === 'parts' ? (
          <div className={styles.actions}>
            <Button
              type="button"
              variant="secondary"
              size="lg"
              onClick={() => setStep(before(step))}
              data-code-back=""
            >
              {w.back}
            </Button>
            <Button
              // Its own key: reusing this element as Start would turn the click into the form's submit.
              key="next"
              type="button"
              variant="primary"
              size="lg"
              disabled={!canNext}
              onClick={() => setStep(after(step))}
              iconEnd={<Icon icon={ArrowRight} size={15} />}
              data-code-next=""
            >
              {w.next}
            </Button>
          </div>
        ) : (
          <div className={styles.actions}>
            <Button
              type="button"
              variant="secondary"
              size="lg"
              disabled={busy}
              onClick={() => setStep(before('model'))}
              data-code-back=""
            >
              {w.back}
            </Button>
            <Button
              key="start"
              type="submit"
              variant="primary"
              size="lg"
              disabled={!canStart}
              data-code-start=""
            >
              {busy ? w.starting : w.start}
            </Button>
          </div>
        )}
      </div>
    </form>
  );
}
