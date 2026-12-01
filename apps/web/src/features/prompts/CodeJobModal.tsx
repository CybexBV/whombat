import {
  codePrompts,
  type DelegationAiDraft,
  delegationAiChoice,
  delegationAiDraft,
  delegationAiMenu,
  promptPreview,
  promptProjectRows,
  promptRanWord,
  promptsFor,
  withAiModel,
} from '@whombat/client';
import { PROMPT_TEXT_MAX, type Prompt, type PromptAi, type PromptProject } from '@whombat/core';
import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Modal, ModalTitle } from '../../components/Modal';
import { SectionLabel } from '../../components/SectionLabel';
import { Toggle } from '../../components/Toggle';
import { DELEGATION_AI_WORDS, PROMPT_WORDS } from '../../i18n/clientWords';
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
  /** Runs a saved repository prompt on a T3 Code project with optional per-run overrides. */
  onRunSaved: (prompt: Prompt, project: PromptProject, overrides: UsePromptOverrides) => Promise<boolean>;
  /** Runs a one-off custom prompt on a T3 Code project. */
  onRunCustom: (input: {
    project: PromptProject;
    text: string;
    ai: PromptAi | null;
    ownIt: boolean;
    merge: boolean;
  }) => Promise<boolean>;
  now?: Date;
}

/**
 * The `/code` launcher modal: choose a Prompt (saved repository prompt or custom text), then a T3 Code Project, then
 * T3 Code's own Model + effort (never Whombat's chat models) and optional Reshape / Merge switches.
 */
export function CodeJobModal(props: CodeJobModalProps) {
  return (
    <Modal open={props.open} onOpenChange={props.onOpenChange} width="md">
      {props.open && <CodeJobForm {...props} />}
    </Modal>
  );
}

function CodeJobForm({
  onOpenChange,
  prompts,
  projects,
  models,
  onRunSaved,
  onRunCustom,
  now,
}: CodeJobModalProps) {
  const ids = useId();
  const repoPrompts = useMemo(() => codePrompts(prompts), [prompts]);
  const [mode, setMode] = useState<'saved' | 'custom'>(() => (repoPrompts.length > 0 ? 'saved' : 'custom'));
  const [promptSearch, setPromptSearch] = useState('');
  const [selectedPromptId, setSelectedPromptId] = useState<string | null>(null);
  const [customText, setCustomText] = useState('');
  const [projectSearch, setProjectSearch] = useState('');
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [aiDraft, setAiDraft] = useState<DelegationAiDraft>(() => delegationAiDraft(null));
  const [ownIt, setOwnIt] = useState(false);
  const [merge, setMerge] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const promptSearchRef = useRef<HTMLInputElement>(null);
  const customRef = useRef<HTMLTextAreaElement>(null);

  const selectedPrompt = useMemo(
    () =>
      mode === 'saved' && selectedPromptId
        ? (repoPrompts.find((p) => p.id === selectedPromptId) ?? null)
        : null,
    [mode, repoPrompts, selectedPromptId],
  );
  const visiblePrompts = useMemo(() => promptsFor(repoPrompts, promptSearch), [repoPrompts, promptSearch]);

  const projectRows = useMemo(
    () => promptProjectRows(selectedPrompt, projects.projects ?? [], projectSearch),
    [selectedPrompt, projects.projects, projectSearch],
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

  // Focus the first field when switching modes.
  useEffect(() => {
    if (mode === 'custom') customRef.current?.focus();
    else promptSearchRef.current?.focus();
  }, [mode]);

  const options = models.options;
  const savedAiLabel = selectedPrompt?.ai
    ? {
        ...selectedPrompt.ai,
        label:
          promptAiLine({ ...selectedPrompt.ai, effort: null, fast: null }, options) ??
          selectedPrompt.ai.model,
      }
    : null;
  const menu = options ? delegationAiMenu(options, aiDraft, savedAiLabel) : null;

  const choosePrompt = (prompt: Prompt) => {
    setSelectedPromptId(prompt.id);
    setOwnIt(prompt.ownIt);
    setMerge(prompt.merge);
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
    setError(null);
  };

  const switchMode = (next: 'saved' | 'custom') => {
    setMode(next);
    setError(null);
    if (next === 'custom') {
      setOwnIt(false);
      setMerge(false);
    } else if (selectedPromptId) {
      const p = repoPrompts.find((item) => item.id === selectedPromptId);
      if (p) choosePrompt(p);
    }
  };

  const hasPrompt = mode === 'saved' ? selectedPrompt !== null : customText.trim().length > 0;
  const canStart = hasPrompt && selectedProject !== null && !busy && !projectsUnavailable;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canStart || !selectedProject) return;
    setBusy(true);
    setError(null);
    const ai = delegationAiChoice(aiDraft, options ?? []);
    try {
      const ok =
        mode === 'saved' && selectedPrompt
          ? await onRunSaved(selectedPrompt, selectedProject, { ai, ownIt, merge })
          : await onRunCustom({ project: selectedProject, text: customText.trim(), ai, ownIt, merge });
      if (ok) onOpenChange(false);
      else setError(PROMPT_WORDS.useFailed);
    } catch {
      setError(PROMPT_WORDS.useFailed);
    } finally {
      setBusy(false);
    }
  };

  const w = PROMPT_WORDS.code;
  const aiW = DELEGATION_AI_WORDS;

  return (
    <form className={styles.form} onSubmit={(e) => void submit(e)} noValidate data-code-job-modal="">
      <ModalTitle className={styles.title}>{w.title}</ModalTitle>

      {/* 1. Prompt */}
      <div className={styles.section}>
        <div className={styles.sectionHead}>
          <SectionLabel as="span" id={`${ids}-prompt`}>
            {w.promptLabel}
          </SectionLabel>
          <div className={styles.tabs} role="tablist" aria-labelledby={`${ids}-prompt`}>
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
        </div>

        {mode === 'saved' ? (
          <div className={styles.box}>
            {repoPrompts.length > 4 && (
              <input
                ref={promptSearchRef}
                type="text"
                className={styles.search}
                value={promptSearch}
                placeholder={w.promptSearch}
                aria-label={w.promptSearch}
                onChange={(e) => setPromptSearch(e.target.value)}
              />
            )}
            {repoPrompts.length === 0 ? (
              <p className={styles.quiet} role="status">
                {w.promptEmpty}
              </p>
            ) : visiblePrompts.length === 0 ? (
              <p className={styles.quiet} role="status">
                {w.promptNone}
              </p>
            ) : (
              <div className={styles.list} role="listbox" aria-labelledby={`${ids}-prompt`}>
                {visiblePrompts.map((p) => {
                  const on = p.id === selectedPromptId;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      role="option"
                      aria-selected={on}
                      className={cx(styles.row, on && styles.rowOn)}
                      onClick={() => choosePrompt(p)}
                      data-code-prompt={p.id}
                    >
                      <span className={styles.check} aria-hidden="true">
                        {on ? '✓' : ''}
                      </span>
                      <span className={styles.rowBody}>
                        <span className={styles.rowTitle}>{p.title}</span>
                        <span className={styles.rowMeta} title={p.text}>
                          {promptPreview(p.text)}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        ) : (
          <textarea
            ref={customRef}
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
        )}
      </div>

      {/* 2. Project */}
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
                  className={styles.search}
                  value={projectSearch}
                  placeholder={PROMPT_WORDS.pickSearch}
                  aria-label={PROMPT_WORDS.pickSearch}
                  onChange={(e) => setProjectSearch(e.target.value)}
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
                        className={cx(styles.row, on && styles.rowOn)}
                        onClick={() => {
                          setSelectedProjectId(row.id);
                          setError(null);
                        }}
                        data-code-project={row.id}
                      >
                        <span className={styles.check} aria-hidden="true">
                          {on ? '✓' : ''}
                        </span>
                        <span className={styles.rowBody}>
                          <span className={styles.rowTitle}>{row.title || row.id}</span>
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

      {/* 3. Model & effort (T3 Code's own models and efforts) */}
      <div className={styles.section}>
        <SectionLabel as="span" id={`${ids}-model`}>
          {w.modelLabel}
        </SectionLabel>
        <div className={styles.box} data-code-models="">
          {!menu ? (
            <p className={styles.quiet} role="status">
              {models.t3 && models.t3 !== 'ready' ? aiW.t3[models.t3] : aiW.loading}
            </p>
          ) : (
            <>
              <div className={styles.modelsList}>
                <fieldset className={cx(rt.models, styles.modelsFieldset)} aria-labelledby={`${ids}-model`}>
                  {[{ key: '', label: aiW.t3Default, provider: '' }, ...menu.models].map((m) => {
                    const on = m.key === menu.selected;
                    return (
                      <label
                        key={m.key}
                        className={cx(rt.model, on && rt.modelOn)}
                        data-code-model={m.key || 'default'}
                      >
                        <input
                          type="radio"
                          className={rt.srOnly}
                          name={`${ids}-model`}
                          checked={on}
                          onChange={() => setAiDraft(withAiModel(options ?? [], aiDraft, m.key))}
                        />
                        <span className={rt.check} aria-hidden="true">
                          {on ? '✓' : ''}
                        </span>
                        <span className={cx(rt.modelName, !m.key && styles.defaultModel)}>{m.label}</span>
                        <span className={rt.modelDescription}>{m.provider}</span>
                      </label>
                    );
                  })}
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
            </>
          )}
        </div>
      </div>

      {/* 4. Options */}
      <div className={styles.switches}>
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
      </div>

      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}

      <div className={styles.actions}>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => onOpenChange(false)}>
          {PROMPT_WORDS.cancel}
        </Button>
        <Button type="submit" variant="primary" disabled={!canStart} data-code-start="">
          {busy ? w.starting : w.start}
        </Button>
      </div>
    </form>
  );
}
