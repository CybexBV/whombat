import { voiceUrlFor } from '@whombat/avatars/look-art';
import { WhombatAvatar } from '@whombat/avatars/react';
import { avatarUrl } from '@whombat/avatars/urls';
import {
  ApiError,
  agentFaceOf,
  agentFaceStyleIn,
  agentLookBackground,
  agentTalkName,
  agentTalkSample,
  agentWords,
  hasLooksAhead,
  InvalidRequestError,
  type SettingsAssistantWords,
  settingsAssistantWords,
  settingsDetailWords,
  settingsPageWords,
  takenAgentsOf,
  whombatWithAgentLook,
  whombatWithAgentName,
} from '@whombat/client';
import { tClient } from '@whombat/client/i18n';
import {
  useAssistantPreferences,
  useSaveAssistantPreferences,
  useSessionProtocol,
  useSetAgentModel,
} from '@whombat/client/react';
import { AGENT_LOOKS, agentLookCharacter } from '@whombat/core';
import {
  AGENT_NAME_MAX,
  AGENT_NAME_PATTERN,
  type AgentFace,
  type AgentLook,
  agentLookOf,
  agentNameFormText,
  agentNameReservedText,
  isReservedAgentName,
  suggestAgentNames,
  TALK_FACES,
  talkingFace,
} from '@whombat/core/domain';
import { AGENT_LOOK_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { BookOpen, Eye, Lightbulb, MessageCircle, Pencil, Puzzle } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useManaged } from '../../../app/providers';
import { Icon } from '../../../components/Icon';
import { useToast } from '../../../components/Toast';
import { liveT } from '../../../i18n/live';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import { useKnownAgents } from '../look';
import type { SettingsTabProps } from './AgentTab';
import {
  ButtonRow,
  Editor,
  Group,
  Hero,
  LinkRow,
  Option,
  Options,
  RowMore,
  SwitchRow,
  assistStyles as s,
  useEditorView,
} from './AssistParts';
import { outcomeNotice } from './model';

/**
 * Why a name can't be saved, before asking the server (it checks again): the form and the reserved “Whombat”. Null
 * when it may be sent. There is one agent, so no name is taken by another (Whombat one-agent.md OA-08).
 */
export function agentNameProblem(name: string): string | null {
  if (isReservedAgentName(name)) return agentNameReservedText(currentLocale());
  if (!AGENT_NAME_PATTERN.test(name)) return agentNameFormText(currentLocale());
  return null;
}

/** A server refusal on a field, else its message, else null (a transport failure is the toast's). */
function refusal(err: unknown, field: 'name' | 'face' | 'look'): string | null {
  if (err instanceof ApiError || err instanceof InvalidRequestError)
    return err.fields[field]?.[0] ?? err.message;
  return null;
}

type View = 'identity' | 'talk';

/**
 * Settings → Personalization: the assistant on its card (its own picture, its name, Edit), then In chat — its way of
 * talking, Memory, Looks ahead where the Whombat has it, and your Suggestions from it — and Tools, its skills and
 * prompts. Edit and Way of talking open an editor on the page; nothing changes until Save (docs/decisions/agent-looks.md
 * for the looks, painted-dusty.md for the ways of talking, which only choose the voice and never rename it).
 */
export function ProfileTab({ burrow, profile, onDirtyChange }: SettingsTabProps) {
  const { tag } = useWebI18n();
  const root = useRef<HTMLDivElement>(null);
  const [view, open, close] = useEditorView<View>(root);
  const { agent } = profile;
  const W = useMemo(() => settingsAssistantWords(agent.name, tag), [agent.name, tag]);
  const details = useMemo(() => settingsDetailWords(agent.name, tag), [agent.name, tag]);
  const pages = useMemo(() => settingsPageWords(agent.name, tag), [agent.name, tag]);
  const protocol = useSessionProtocol();
  const look = agentLookOf(agent);
  const face = talkingFace(agentFaceOf(agent));
  // Nothing is unsaved while no editor is open; an editor says when it has changes.
  useEffect(() => {
    if (view === null) onDirtyChange(false);
  }, [view, onDirtyChange]);
  const backLabel = W.common.back(pages.assistant.title);

  if (view === 'identity')
    return (
      <div ref={root}>
        <IdentityEditor
          burrow={burrow}
          name={agent.name}
          look={look}
          W={W}
          backLabel={backLabel}
          onDirtyChange={onDirtyChange}
          onDone={close}
        />
      </div>
    );
  if (view === 'talk')
    return (
      <div ref={root}>
        <TalkEditor
          burrow={burrow}
          face={face}
          look={look}
          W={W}
          backLabel={backLabel}
          onDirtyChange={onDirtyChange}
          onDone={close}
        />
      </div>
    );

  return (
    <div ref={root} className={s.stack} data-agent-profile="">
      <Hero
        character
        data="assistant"
        picture={
          <img
            src={avatarUrl('welcome', 176, 'bust', look)}
            alt=""
            width={176}
            height={176}
            className={s.picture}
            draggable={false}
            data-avatar="welcome"
            data-look={look}
          />
        }
        title={agent.name}
        line={<span className={s.heroLine}>{W.personal.yourAssistant}</span>}
        action={
          <button
            type="button"
            className={s.btn}
            onClick={() => open('identity')}
            aria-label={W.personal.editLabel}
            data-assist-opens="identity"
          >
            <Icon icon={Pencil} size={16} />
            {W.common.edit}
          </button>
        }
      />
      <Group label={W.personal.inChat}>
        <ButtonRow
          icon={MessageCircle}
          title={W.personal.talk}
          line={agentTalkName(face, tag)}
          opens="talk"
          onOpen={() => open('talk')}
        />
        <LinkRow
          icon={BookOpen}
          title={details.memory.title}
          line={details.memory.line}
          search={{ tab: 'assistant', part: 'memory' }}
          data="memory"
        />
        {hasLooksAhead(protocol) ? (
          <LinkRow
            icon={Eye}
            title={details.ahead.title}
            line={details.ahead.line}
            search={{ tab: 'assistant', part: 'ahead' }}
            data="ahead"
          />
        ) : null}
        <Suggestions burrow={burrow} W={W} />
      </Group>
      <Group label={W.personal.tools}>
        <LinkRow
          icon={Puzzle}
          title={pages.skills.title}
          line={pages.skills.line}
          search={{ tab: 'skills' }}
          data="skills"
        />
      </Group>
    </div>
  );
}

/**
 * Name and look: the name with names to try under it (none another of the person's Whombats' agents has; a quiet line
 * when the typed one is), then the five characters (not offered by a box from before looks, which keeps Dusty). Save
 * sends only what changed, in one update.
 */
function IdentityEditor({
  burrow,
  name: savedName,
  look: savedLook,
  W,
  backLabel,
  onDirtyChange,
  onDone,
}: {
  burrow: string;
  name: string;
  look: AgentLook;
  W: SettingsAssistantWords;
  backLabel: string;
  onDirtyChange: (dirty: boolean) => void;
  onDone: () => void;
}) {
  const { t, tag } = useWebI18n();
  const ids = useId();
  const toast = useToast();
  const update = useSetAgentModel(burrow);
  const managed = useManaged();
  const protocol = useSessionProtocol();
  // A box from before looks keeps Dusty: no characters to pick from there.
  const lookSupported = !managed || protocolAtLeast(protocol, AGENT_LOOK_MINOR);
  const known = useKnownAgents();
  const taken = useMemo(() => takenAgentsOf(known.boxes, known.device), [known.boxes, known.device]);
  const [name, setName] = useState(savedName);
  const [look, setLook] = useState<AgentLook>(savedLook);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const words = agentWords(savedName, tag);
  const trimmed = name.trim();
  const dirty = trimmed !== savedName || look !== savedLook;
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  const ideas = useMemo(
    () =>
      suggestAgentNames(look, { ...taken, names: [...(taken.names ?? []), savedName] }, { current: trimmed }),
    [look, taken, savedName, trimmed],
  );
  const nameElsewhere = whombatWithAgentName(known.boxes, known.device, trimmed);
  const usedOn = nameElsewhere?.name
    ? tClient(tag, 'agent.name.usedOn', { whombat: nameElsewhere.name, name: trimmed })
    : null;

  async function save() {
    const renamed = trimmed !== savedName;
    if (renamed) {
      const problem = agentNameProblem(trimmed);
      if (problem) {
        setError(problem);
        return;
      }
    }
    setError(null);
    setNotice(null);
    setSaving(true);
    try {
      const body = { ...(renamed ? { name: trimmed } : {}), ...(look !== savedLook ? { look } : {}) };
      const result = await update.mutateAsync({ params: { burrow }, body });
      if (result.status !== 'ok') {
        setNotice(outcomeNotice(result));
        return;
      }
      const saved = result.data.agent;
      if ((renamed && saved.name !== trimmed) || (body.look && agentLookOf(saved) !== look)) {
        setNotice(t('common.couldntSaveMoment'));
        return;
      }
      onDirtyChange(false);
      toast.show(renamed ? words.renamed(saved.name) : agentWords(saved.name, tag).newLook);
      onDone();
    } catch (err) {
      const message = refusal(err, 'name') ?? refusal(err, 'look');
      if (message) setError(message);
      else toast.show(t('common.couldntSaveMoment'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Editor
      title={W.personal.identity}
      backLabel={backLabel}
      onCancel={onDone}
      onSubmit={() => void save()}
      canSave={dirty && trimmed.length > 0}
      saving={saving}
      savingLabel={W.common.saving}
      cancelLabel={W.common.cancel}
      saveLabel={W.common.save}
      notice={notice}
      data="identity"
    >
      <label className={s.field} htmlFor={`${ids}-name`}>
        {W.personal.name}
      </label>
      <input
        id={`${ids}-name`}
        className={s.input}
        maxLength={AGENT_NAME_MAX}
        autoComplete="off"
        spellCheck={false}
        value={name}
        onChange={(e) => {
          setName(e.target.value);
          if (error) setError(null);
        }}
        aria-invalid={error !== null}
        aria-describedby={`${ids}-hint${error ? ` ${ids}-error` : ''}`}
      />
      {error ? (
        <span id={`${ids}-error`} className={s.error} role="alert">
          {error}
        </span>
      ) : null}
      {ideas.length > 0 ? (
        // biome-ignore lint/a11y/useSemanticElements: a group of buttons named by its visible word, not a form section
        <div
          className={s.ideas}
          role="group"
          aria-label={tClient(tag, 'agent.name.ideas')}
          data-name-ideas=""
        >
          <span className={s.ideasLabel} aria-hidden="true">
            {tClient(tag, 'agent.name.ideas')}
          </span>
          {ideas.map((idea) => (
            <button
              key={idea}
              type="button"
              className={s.idea}
              onClick={() => {
                setName(idea);
                if (error) setError(null);
              }}
            >
              {idea}
            </button>
          ))}
        </div>
      ) : null}
      {usedOn ? (
        <span className={s.hint} role="status" data-name-used-on="">
          {usedOn}
        </span>
      ) : null}
      <span id={`${ids}-hint`} className={s.hint}>
        {words.nameHint}
      </span>
      {lookSupported ? (
        <section className={s.stack} aria-labelledby={`${ids}-look`}>
          <h3 id={`${ids}-look`} className={s.label}>
            {words.lookTitle}
          </h3>
          <Options label={words.lookTitle}>
            {AGENT_LOOKS.map((option) => {
              const elsewhere = whombatWithAgentLook(known.boxes, known.device, option)?.name ?? null;
              const usedId = `${ids}-${option}-used`;
              return (
                <Option
                  key={option}
                  name={`${ids}-look-pick`}
                  value={option}
                  checked={option === look}
                  onPick={() => setLook(option)}
                  label={agentLookCharacter(option).name}
                  picture={<WhombatAvatar state="welcome" look={option} size={48} crop="bust" decorative />}
                  describedBy={elsewhere ? usedId : undefined}
                  extra={
                    elsewhere ? (
                      <span id={usedId} className={s.optionUsed}>
                        {tClient(tag, 'agent.look.usedOn', { whombat: elsewhere })}
                      </span>
                    ) : null
                  }
                  data={{ 'data-look-tile': option }}
                />
              );
            })}
          </Options>
        </section>
      ) : null}
    </Editor>
  );
}

/**
 * Way of talking: the four voices (the stored face, which only chooses how it talks), and how the picked one answers
 * an example question. Save sends only the face; it never renames the assistant.
 */
function TalkEditor({
  burrow,
  face: savedFace,
  look,
  W,
  backLabel,
  onDirtyChange,
  onDone,
}: {
  burrow: string;
  face: AgentFace;
  look: AgentLook;
  W: SettingsAssistantWords;
  backLabel: string;
  onDirtyChange: (dirty: boolean) => void;
  onDone: () => void;
}) {
  const { t, tag } = useWebI18n();
  const ids = useId();
  const toast = useToast();
  const update = useSetAgentModel(burrow);
  const [face, setFace] = useState<AgentFace>(savedFace);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const dirty = face !== savedFace;
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange]);
  const sample = agentTalkSample(face, tag);

  async function save() {
    setNotice(null);
    setSaving(true);
    try {
      const result = await update.mutateAsync({ params: { burrow }, body: { face } });
      if (result.status !== 'ok') {
        setNotice(outcomeNotice(result));
        return;
      }
      if (agentFaceOf(result.data.agent) !== face) {
        setNotice(t('common.couldntSaveMoment'));
        return;
      }
      onDirtyChange(false);
      toast.show(agentWords(result.data.agent.name, tag).newFace);
      onDone();
    } catch (err) {
      setNotice(refusal(err, 'face') ?? t('common.couldntSaveMoment'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Editor
      title={W.personal.talk}
      backLabel={backLabel}
      onCancel={onDone}
      onSubmit={() => void save()}
      canSave={dirty}
      saving={saving}
      savingLabel={W.common.saving}
      cancelLabel={W.common.cancel}
      saveLabel={W.common.save}
      notice={notice}
      data="talk"
    >
      <p className={s.note} id={`${ids}-pick`}>
        {W.personal.talkPick}
      </p>
      <Options label={W.personal.talk}>
        {TALK_FACES.map((key) => (
          <Option
            key={key}
            name={`${ids}-talk`}
            value={key}
            checked={key === face}
            onPick={() => setFace(key)}
            label={agentTalkName(key, tag)}
            picture={
              <img
                src={voiceUrlFor(key, look)}
                alt=""
                width={48}
                height={48}
                draggable={false}
                style={{ background: agentLookBackground(look), borderRadius: '50%' }}
              />
            }
            data={{ 'data-voice': key }}
          />
        ))}
      </Options>
      <div className={s.sample} data-talk-sample={face}>
        <p className={s.sampleStyle}>{agentFaceStyleIn(face, tag)}</p>
        <p className={s.sampleQuestion}>{sample.question}</p>
        <p>{sample.answer}</p>
      </div>
    </Editor>
  );
}

/**
 * Your own Suggestions from the assistant (docs/decisions/assistant-guides.md): now and then it offers to set something
 * up for you; “Don’t ask again” on one of those is undone here.
 */
function Suggestions({ burrow, W }: { burrow: string; W: SettingsAssistantWords }) {
  const toast = useToast();
  const prefs = useAssistantPreferences(burrow);
  const save = useSaveAssistantPreferences(burrow);
  const failed = () => toast.show(liveT('common.couldntSaveMoment'));
  return (
    <>
      <SwitchRow
        icon={Lightbulb}
        title={W.personal.suggestions}
        line={W.personal.suggestionsLine}
        checked={prefs.suggestions}
        onChange={(suggestions) => save((current) => ({ ...current, suggestions })).catch(failed)}
      />
      {prefs.dontAsk.length > 0 ? (
        <RowMore>
          <button
            type="button"
            className={s.inlineLink}
            onClick={() =>
              save((current) => ({ ...current, dontAsk: [] })).then(
                () => toast.show(W.personal.resetDone),
                failed,
              )
            }
          >
            {W.personal.resetDontAsk}
          </button>
        </RowMore>
      ) : null}
    </>
  );
}
