import { useLocation } from '@tanstack/react-router';
import { BrandMark } from '@whombat/brand/react';
import {
  ApiError,
  agentModelLine,
  backgroundModelChoices,
  draftWithBackgroundModel,
  draftWithEffort,
  draftWithFast,
  draftWithModel,
  draftWithProvider,
  effortChoices,
  effortHint,
  fastChoice,
  gatewayRunsOn,
  InvalidRequestError,
  localModelOf,
  type ModelRuntimeDraft,
  modelChoices,
  modelFallbackNote,
  modelRuntimeBody,
  modelRuntimeDraft,
  modelRuntimeSaved,
  providerModels,
  type SettingsAssistantWords,
  settingsAssistantWords,
  settingsPageWords,
} from '@whombat/client';
import { useBootstrap, useSessionProtocol, useSetAgentModel } from '@whombat/client/react';
import type { AgentEffort, AgentProvider } from '@whombat/core/domain';
import { modelEffortCopy } from '@whombat/core/text';
import { BACKGROUND_MODEL_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { SlidersHorizontal } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Icon } from '../../../components/Icon';
import { SectionLabel } from '../../../components/SectionLabel';
import { SegmentedControl } from '../../../components/SegmentedControl';
import { useToast } from '../../../components/Toast';
import { ToggleRow } from '../../../components/Toggle';
import { PROVIDER_LABELS } from '../../../i18n/clientWords';
import { useWebI18n } from '../../../i18n/provider';
import { useLocaleWords } from '../../../i18n/words';
import { YourAi } from '../../ai/YourAi';
import { useAgentSetupStatus } from '../AiProviderPanel';
import { AnotherModel } from '../AnotherModel';
import { CredentialSection } from '../CredentialSection';
import { ProviderPicker } from '../ProviderPicker';
import type { SettingsTabProps } from './AgentTab';
import styles from './AgentTab.module.css';
import { ButtonRow, Editor, Group, Hero, assistStyles as s, useEditorView } from './AssistParts';
import { modelSavedText, outcomeNotice } from './model';
import { useDraft } from './useDraft';

/** EFFORT's Automatic in the segmented control (it takes strings only). */
const AUTOMATIC = 'automatic';

/** “Model”, “Effort”: the contracts' section labels as accessible names. */
const sentence = (label: string) => label.charAt(0) + label.slice(1).toLowerCase();

/** The server's sentence when it refuses the model or the effort (`validation_failed` on `runtime`, ME-04). */
function runtimeRefusalOf(err: unknown): string | null {
  if (err instanceof ApiError || err instanceof InvalidRequestError)
    return err.fields.runtime?.[0] ?? err.message;
  return null;
}

/** The provider's own mark: Claude's, OpenAI's for ChatGPT, a server for a model on the network. */
function ProviderMark({ provider }: { provider: AgentProvider }) {
  if (provider === 'local') return <Icon name="localModel" size={26} />;
  return <BrandMark mark={provider === 'claude' ? 'claude' : 'openai'} size={26} />;
}

type View = 'provider' | 'model';

/**
 * Settings → AI account (docs/decisions/model-effort.md, one-agent.md): the AI the assistant runs on, on its card with
 * whether it is connected and Change; the sign-in it runs on and your Claude and ChatGPT sign-ins; then How it works —
 * its model and effort in one line, Customize opening the model, the background model, effort and fast replies.
 * Change and Customize open an editor on the page; Save sends the whole model runtime in one `agent.update`.
 */
export function ModelTab({ burrow, profile, onDirtyChange }: SettingsTabProps) {
  const { tag } = useWebI18n();
  const root = useRef<HTMLDivElement>(null);
  const [view, open, close] = useEditorView<View>(root);
  const modelShortcut = useLocation({
    select: (loc) => (loc.hash.replace(/^#/, '') === 'model-preferences' ? loc.state.key : undefined),
  });
  useEffect(() => {
    if (modelShortcut) open('model');
  }, [modelShortcut, open]);
  const { agent } = profile;
  const W = useMemo(() => settingsAssistantWords(agent.name, tag), [agent.name, tag]);
  const pages = useMemo(() => settingsPageWords(agent.name, tag), [agent.name, tag]);
  const { data: setup } = useAgentSetupStatus(burrow);
  const { data: bootstrap } = useBootstrap({ params: { burrow } });
  const localModel = localModelOf(bootstrap?.burrow);
  const provider = agent.runtime.provider;
  const models = providerModels(setup, provider, localModel);
  useEffect(() => {
    if (view === null) onDirtyChange(false);
  }, [view, onDirtyChange]);

  if (view)
    return (
      <div ref={root}>
        <ModelEditor
          burrow={burrow}
          profile={profile}
          mode={view}
          W={W}
          backLabel={W.common.back(pages.ai.title)}
          onDirtyChange={onDirtyChange}
          onDone={close}
        />
      </div>
    );

  const gateway = gatewayRunsOn(bootstrap?.burrow, provider, tag);
  const ready =
    provider === 'local'
      ? !!localModel
      : !!setup?.providers.some((p) => p.provider === provider && p.state === 'ready');
  const fallback = modelFallbackNote(agent.name, profile.modelFallback, models);
  return (
    <div ref={root} className={s.stack}>
      <Hero
        data="ai"
        picture={
          <span className={s.mark}>
            <ProviderMark provider={provider} />
          </span>
        }
        title={PROVIDER_LABELS[provider]}
        line={
          gateway ? (
            <span className={s.heroLine}>{gateway.title}</span>
          ) : (
            <span className={s.status} data-state={ready ? 'on' : 'off'}>
              {ready ? W.ai.connected : W.ai.notConnected}
            </span>
          )
        }
        action={
          setup ? (
            <button
              type="button"
              className={s.btn}
              onClick={() => open('provider')}
              aria-label={W.ai.changeLabel}
              data-assist-opens="provider"
            >
              {W.ai.change}
            </button>
          ) : null
        }
      />
      {/* The sign-in it runs on, and your Claude and ChatGPT sign-ins with how much is left. */}
      <section className={s.spaced} aria-label={W.ai.signIn}>
        {provider !== 'local' ? <CredentialSection burrow={burrow} provider={provider} /> : null}
        <YourAi burrow={burrow} only="signins" />
      </section>
      {/* `#model`: older addresses of Model and effort land here. */}
      <Group label={W.ai.howWorks} id="model" data="model">
        <ButtonRow
          icon={SlidersHorizontal}
          title={W.ai.model}
          line={agentModelLine(agent.runtime, models, true) ?? W.ai.automatic}
          opens="model"
          onOpen={() => open('model')}
          ariaLabel={W.ai.customizeLabel}
          end={
            <span className={s.btn} aria-hidden="true">
              {W.ai.customize}
            </span>
          }
        />
      </Group>
      {fallback ? (
        <p className={s.note} data-model-fallback="">
          {fallback}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The AI and model editor: in `provider` the AI provider that runs its turns — Claude Code, ChatGPT, or Local, the
 * burrow's model on its network; in `model` its MODEL (the tool's own list, “Default (Opus)” first; on Local the
 * burrow's own model first and “Another model” for any other), the BACKGROUND model where the Whombat takes one, EFFORT
 * (Automatic, then the levels that model takes; none on Local) and Fast replies where the model offers them, with the
 * quiet note when its last turn ran on the default model.
 */
function ModelEditor({
  burrow,
  profile,
  mode,
  W,
  backLabel,
  onDirtyChange,
  onDone,
}: Omit<SettingsTabProps, 'onDirtyChange'> & {
  mode: View;
  W: SettingsAssistantWords;
  backLabel: string;
  onDirtyChange: (dirty: boolean) => void;
  onDone: () => void;
}) {
  const MODEL_EFFORT_COPY = useLocaleWords(modelEffortCopy);
  const { agent } = profile;
  const { data: setup } = useAgentSetupStatus(burrow);
  const { data: bootstrap } = useBootstrap({ params: { burrow } });
  const localModel = localModelOf(bootstrap?.burrow);
  const form = useDraft<ModelRuntimeDraft>(modelRuntimeDraft(agent.runtime));
  const update = useSetAgentModel(burrow);
  const protocol = useSessionProtocol();
  const canPickBackgroundModel = protocolAtLeast(protocol, BACKGROUND_MODEL_MINOR);
  const toast = useToast();
  const [notice, setNotice] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const ids = { model: useId(), backgroundModel: useId(), backgroundHint: useId(), effortHint: useId() };
  useEffect(() => onDirtyChange(form.dirty), [form.dirty, onDirtyChange]);
  if (!form.draft) return null;
  const { draft } = form;
  const local = draft.provider === 'local';
  const models = providerModels(setup, draft.provider, localModel);
  const backgroundModels = canPickBackgroundModel
    ? backgroundModelChoices(models, draft.backgroundModel)
    : [];
  const efforts = effortChoices(models, draft.model, draft.effort);
  // Fast replies (chat-runtime.md CR-10): only where the picked model offers them, on a runtime with them.
  const fast = fastChoice(draft, models);
  // Only about the provider it is on: a draft on another one has nothing to do with its last turn.
  const fallback =
    draft.provider === agent.runtime.provider
      ? modelFallbackNote(agent.name, profile.modelFallback, models)
      : null;

  async function save() {
    if (!form.draft || !form.base) return;
    setNotice(null);
    setFailed(false);
    const before = form.base;
    const body = modelRuntimeBody(form.draft, { backgroundModel: canPickBackgroundModel });
    let result: Awaited<ReturnType<typeof update.mutateAsync>>;
    try {
      result = await update.mutateAsync({ params: { burrow }, body: { runtime: body } });
    } catch (err) {
      const refused = runtimeRefusalOf(err);
      if (refused === null) return setFailed(true);
      return setNotice(refused);
    }
    if (result.status !== 'ok') {
      const refused = outcomeNotice(result);
      if (refused) return setNotice(refused);
      return;
    }
    const saved = result.data.agent.runtime;
    const next = modelRuntimeDraft(saved);
    form.saved(() => next);
    form.edit(() => next);
    if (!modelRuntimeSaved(body, saved, models)) return setNotice(MODEL_EFFORT_COPY.notSaved);
    onDirtyChange(false);
    toast.show(modelSavedText(agent.name, before, next));
    onDone();
  }

  const shownNotice = notice ?? (failed ? W.common.didntSave : null);
  return (
    <Editor
      title={mode === 'provider' ? W.ai.changeTitle : W.ai.modelTitle}
      backLabel={backLabel}
      onCancel={() => {
        form.discard();
        onDone();
      }}
      onSubmit={() => void save()}
      canSave={form.dirty}
      saving={update.isPending}
      savingLabel={W.common.saving}
      cancelLabel={W.common.cancel}
      saveLabel={W.common.save}
      notice={shownNotice}
      data={mode}
    >
      {mode === 'provider' ? (
        setup ? (
          <div className={styles.group}>
            <ProviderPicker
              status={setup}
              value={draft.provider}
              onChange={(provider) => form.edit((d) => draftWithProvider(d, provider))}
              localModel={localModel}
              layout="stack"
            />
          </div>
        ) : null
      ) : (
        <>
          <div className={styles.group}>
            <SectionLabel>{MODEL_EFFORT_COPY.modelSection}</SectionLabel>
            <div
              role="radiogroup"
              aria-label={sentence(MODEL_EFFORT_COPY.modelSection)}
              className={styles.choices}
            >
              {modelChoices(models, draft.model).map((choice) => (
                <label key={choice.id ?? ''} className={styles.choice}>
                  <input
                    type="radio"
                    name={ids.model}
                    className={styles.choiceRadio}
                    value={choice.id ?? ''}
                    checked={choice.id === draft.model}
                    onChange={() => form.edit((d) => draftWithModel(d, choice.id, models))}
                  />
                  <span className={styles.choiceText}>
                    <span className={styles.choiceLabel}>{choice.label}</span>
                    {choice.description ? (
                      <span className={styles.choiceDescription}>{choice.description}</span>
                    ) : null}
                  </span>
                </label>
              ))}
            </div>
            {local ? (
              <AnotherModel onUse={(model) => form.edit((d) => draftWithModel(d, model, models))} />
            ) : null}
            {fallback ? (
              <p className={styles.fallback} data-model-fallback="">
                {fallback}
              </p>
            ) : null}
          </div>
          {backgroundModels.length > 1 ? (
            <div className={styles.group}>
              <SectionLabel>{MODEL_EFFORT_COPY.backgroundModelSection}</SectionLabel>
              <div
                role="radiogroup"
                aria-label={sentence(MODEL_EFFORT_COPY.backgroundModelSection)}
                aria-describedby={ids.backgroundHint}
                className={styles.choices}
              >
                {backgroundModels.map((choice) => (
                  <label key={choice.id ?? ''} className={styles.choice}>
                    <input
                      type="radio"
                      name={ids.backgroundModel}
                      className={styles.choiceRadio}
                      value={choice.id ?? ''}
                      checked={choice.id === (draft.backgroundModel ?? null)}
                      onChange={() =>
                        form.edit((d) => {
                          const next = draftWithBackgroundModel(d, choice.id);
                          if (choice.id === null && !form.base?.backgroundModel) {
                            const { backgroundModel: _bg, ...rest } = next;
                            return rest;
                          }
                          return next;
                        })
                      }
                    />
                    <span className={styles.choiceText}>
                      <span className={styles.choiceLabel}>{choice.label}</span>
                      {choice.description ? (
                        <span className={styles.choiceDescription}>{choice.description}</span>
                      ) : null}
                    </span>
                  </label>
                ))}
              </div>
              <p id={ids.backgroundHint} className={styles.fallback}>
                {MODEL_EFFORT_COPY.backgroundModelHint}
              </p>
            </div>
          ) : null}
          {efforts.length > 0 ? (
            <div className={styles.group}>
              <SectionLabel>{MODEL_EFFORT_COPY.effortSection}</SectionLabel>
              <div className={styles.effortRow}>
                <SegmentedControl<string>
                  label={sentence(MODEL_EFFORT_COPY.effortSection)}
                  role="radiogroup"
                  className={styles.effortControl}
                  describedBy={ids.effortHint}
                  options={efforts.map((e) => ({ value: e.value ?? AUTOMATIC, label: e.label }))}
                  value={draft.effort ?? AUTOMATIC}
                  onChange={(value) =>
                    form.edit((d) => draftWithEffort(d, value === AUTOMATIC ? null : (value as AgentEffort)))
                  }
                />
                <span id={ids.effortHint} className={styles.effortHint}>
                  {effortHint(draft.effort)}
                </span>
              </div>
            </div>
          ) : null}
          {fast ? (
            <div className={styles.group} data-fast-replies="">
              <ToggleRow
                label={fast.label}
                hint={fast.hint}
                checked={fast.on}
                size="md"
                className={styles.fastRow}
                onCheckedChange={(on) => form.edit((d) => draftWithFast(d, on, models))}
              />
            </div>
          ) : null}
          <p className={s.note}>{W.ai.modelNote}</p>
        </>
      )}
    </Editor>
  );
}
