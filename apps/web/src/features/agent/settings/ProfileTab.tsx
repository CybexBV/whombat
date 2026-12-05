import { figurePoseAt } from '@whombat/avatars/figures';
import { voiceUrlFor } from '@whombat/avatars/look-art';
import {
  type AgentWords,
  ApiError,
  agentFaceOf,
  agentFaceStyleIn,
  agentLookBackground,
  agentTalkName,
  agentTalkSample,
  agentWords,
  InvalidRequestError,
  takenAgentsOf,
  whombatWithAgentLook,
  whombatWithAgentName,
} from '@whombat/client';
import { tClient } from '@whombat/client/i18n';
import { useSessionProtocol, useSetAgentModel } from '@whombat/client/react';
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
import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useManaged } from '../../../app/providers';
import { Button } from '../../../components/Button';
import { DustyFigure } from '../../../components/DustyFigure';
import { Input } from '../../../components/Input';
import { useToast } from '../../../components/Toast';
import { Toggle } from '../../../components/Toggle';
import { liveT } from '../../../i18n/live';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import { useAssistantPreferences, useSaveAssistantPreferences } from '../../settings/assistantPreferences';
import styles from '../../settings/SettingsScreen.module.css';
import { useKnownAgents } from '../look';
import type { SettingsTabProps } from './AgentTab';
import { LookTiles, NameIdeas } from './LookTiles';
import { outcomeNotice } from './model';
import own from './ProfileTab.module.css';

/** A way of talking settles this long after the last pick before it is saved: arrow keys walk the choices. */
const FACE_SAVE_MS = 600;

/**
 * Why a name can't be saved, before asking the server (it checks again): the form and the reserved “Whombat”. Null
 * when it may be sent. There is one agent, so no name is taken by another (Whombat one-agent.md OA-08).
 */
export function agentNameProblem(name: string): string | null {
  if (isReservedAgentName(name)) return agentNameReservedText(currentLocale());
  if (!AGENT_NAME_PATTERN.test(name)) return agentNameFormText(currentLocale());
  return null;
}

/**
 * Settings → Agent → Name and look: the agent's picture, its name with Save and names to try under it (none another of
 * the person's Whombats' agents has; a quiet line when the typed one is), its look (Dusty or one of his friends: a pick
 * saves at once, docs/decisions/agent-looks.md; not offered by a box from before looks), its way of talking (the stored
 * face, which only chooses the voice: docs/decisions/painted-dusty.md; a pick saves and never renames it), and your own
 * Suggestions from it (what it remembers is Settings → Profile's and Notes').
 */
export function ProfileTab({ burrow, profile }: SettingsTabProps) {
  const { t, tag: uiLocale } = useWebI18n();
  const ids = useId();
  const toast = useToast();
  const { agent } = profile;
  const words = agentWords(agent.name, uiLocale);
  const update = useSetAgentModel(burrow);
  const managed = useManaged();
  const protocol = useSessionProtocol();
  // A box from before looks keeps Dusty: no tiles to pick from there.
  const lookSupported = !managed || protocolAtLeast(protocol, AGENT_LOOK_MINOR);
  // What the person's other Whombats' agents are called and look like (none outside the hosted app).
  const known = useKnownAgents();
  const taken = useMemo(() => takenAgentsOf(known.boxes, known.device), [known.boxes, known.device]);
  /** The look just picked: shown at once, until the saved agent has it (or the save failed). */
  const [pickedLook, setPickedLook] = useState<AgentLook | null>(null);
  const [name, setName] = useState(agent.name);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** The way of talking just picked, shown at once and saved after `FACE_SAVE_MS`. */
  const [picked, setPicked] = useState<AgentFace | null>(null);
  const faceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The device's own clock, read when the page opens: he doesn't change pose while someone looks at it.
  const [pose] = useState(() => figurePoseAt(new Date().getHours()));

  // Start from (and follow) the saved name until the person edits it.
  const savedName = agent.name;
  useEffect(() => setName(savedName), [savedName]);
  useEffect(() => () => clearTimeout(faceTimer.current ?? undefined), []);

  const savedLook = agentLookOf(agent);
  const look = pickedLook ?? savedLook;
  // The saved agent caught up with the pick: it shows from the agent again.
  useEffect(() => {
    if (pickedLook && pickedLook === savedLook) setPickedLook(null);
  }, [pickedLook, savedLook]);

  const savedFace = agentFaceOf(agent);
  // A face no longer offered (the captain) talks plain, so plain shows picked.
  const face = talkingFace(picked ?? savedFace);
  const sample = agentTalkSample(face, uiLocale);
  const [styleHead, styleRest] = splitStyle(agentFaceStyleIn(face, uiLocale));
  const trimmed = name.trim();
  const dirty = trimmed !== savedName;
  // Names to try: the look's own first, none another Whombat's agent has, nor the one it has now or the one typed.
  const ideas = useMemo(
    () =>
      suggestAgentNames(look, { ...taken, names: [...(taken.names ?? []), savedName] }, { current: trimmed }),
    [look, taken, savedName, trimmed],
  );
  // “Home already has a Dusty.”: a hint only, saving still works.
  const nameElsewhere = whombatWithAgentName(known.boxes, known.device, trimmed);
  const usedOn = nameElsewhere?.name
    ? tClient(uiLocale, 'agent.name.usedOn', { whombat: nameElsewhere.name, name: trimmed })
    : null;

  /** A server refusal on a field, else its message, else null (a transport failure is the toast's). */
  function refusal(err: unknown, field: 'name' | 'face' | 'look'): string | null {
    if (err instanceof ApiError || err instanceof InvalidRequestError)
      return err.fields[field]?.[0] ?? err.message;
    return null;
  }

  async function saveName(event: FormEvent) {
    event.preventDefault();
    if (!dirty) return;
    const problem = agentNameProblem(trimmed);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    setSaving(true);
    try {
      const result = await update.mutateAsync({ params: { burrow }, body: { name: trimmed } });
      if (result.status !== 'ok') {
        const notice = outcomeNotice(result);
        if (notice) setError(notice);
        return;
      }
      const saved = result.data.agent.name;
      if (saved !== trimmed) {
        setName(saved);
        setError('Couldn’t save that. Try again in a moment.');
      } else {
        toast.show(words.renamed(saved));
      }
    } catch (err) {
      const message = refusal(err, 'name');
      if (message) setError(message);
      else toast.show(t('common.couldntSaveMoment'));
    } finally {
      setSaving(false);
    }
  }

  async function pickLook(next: AgentLook) {
    if (next === look) return;
    setPickedLook(next);
    try {
      const result = await update.mutateAsync({ params: { burrow }, body: { look: next } });
      if (result.status !== 'ok') {
        setPickedLook(null);
        const notice = outcomeNotice(result);
        if (notice) toast.show(notice);
        return;
      }
      if (agentLookOf(result.data.agent) !== next) {
        setPickedLook(null);
        toast.show(t('common.couldntSaveMoment'));
      } else toast.show(words.newLook);
    } catch (err) {
      setPickedLook(null);
      toast.show(refusal(err, 'look') ?? t('common.couldntSaveMoment'));
    }
  }

  function pickFace(next: AgentFace) {
    setPicked(next);
    clearTimeout(faceTimer.current ?? undefined);
    faceTimer.current = setTimeout(() => void saveFace(next), FACE_SAVE_MS);
  }

  async function saveFace(next: AgentFace) {
    if (next === savedFace) {
      setPicked(null);
      return;
    }
    try {
      const result = await update.mutateAsync({ params: { burrow }, body: { face: next } });
      if (result.status !== 'ok') {
        const notice = outcomeNotice(result);
        if (notice) toast.show(notice);
        return;
      }
      if (agentFaceOf(result.data.agent) !== next) toast.show(t('common.couldntSaveMoment'));
      else toast.show(words.newFace);
    } catch (err) {
      toast.show(refusal(err, 'face') ?? t('common.couldntSaveMoment'));
    } finally {
      setPicked(null);
    }
  }

  return (
    <div className={styles.card} data-agent-profile="">
      <form className={`${styles.row} ${own.nameRow}`} onSubmit={saveName} noValidate>
        {/* Dusty standing beside the name, his feet at the hint's line; the field says whose name it is. */}
        <DustyFigure pose={pose} look={look} className={own.figure} />
        <div className={own.nameField}>
          <label className={styles.fieldLabel} htmlFor={`${ids}-name`}>
            NAME
          </label>
          <div className={own.nameLine}>
            <Input
              id={`${ids}-name`}
              size="lg"
              className={own.nameInput}
              maxLength={AGENT_NAME_MAX}
              autoComplete="off"
              spellCheck={false}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (error) setError(null);
              }}
              invalid={error !== null}
              aria-describedby={`${ids}-hint${error ? ` ${ids}-error` : ''}`}
            />
            <Button type="submit" variant="secondary" size="lg" disabled={!dirty || !trimmed || saving}>
              Save
            </Button>
          </div>
          {error ? (
            <span id={`${ids}-error`} className={styles.fieldError} role="alert">
              {error}
            </span>
          ) : null}
          <NameIdeas
            names={ideas}
            onPick={(idea) => {
              setName(idea);
              if (error) setError(null);
            }}
          />
          {usedOn ? (
            <span className={own.usedOn} role="status" data-name-used-on="">
              {usedOn}
            </span>
          ) : null}
          <span id={`${ids}-hint`} className={own.hint}>
            {words.nameHint}
          </span>
        </div>
      </form>
      {lookSupported ? (
        <div className={`${styles.row} ${own.lookRow}`} data-agent-look-row="">
          <span className={styles.rowMain}>
            <span className={styles.rowTitle} id={`${ids}-look`}>
              {words.lookTitle}
            </span>
            <span className={styles.rowMeta} id={`${ids}-look-hint`}>
              {words.lookLine}
            </span>
          </span>
          <LookTiles
            value={look}
            onPick={(next) => void pickLook(next)}
            name={`${ids}-look-pick`}
            usedOn={(l) => whombatWithAgentLook(known.boxes, known.device, l)?.name ?? null}
            labelledBy={`${ids}-look`}
            describedBy={`${ids}-look-hint`}
          />
        </div>
      ) : null}
      <div className={`${styles.row} ${own.talkRow}`}>
        <span className={styles.rowMain}>
          <span className={styles.rowTitle} id={`${ids}-talk`}>
            {words.talkTitle}
          </span>
          <span className={styles.rowMeta} id={`${ids}-talk-hint`}>
            {words.talkLine}
          </span>
        </span>
        <div
          className={own.voices}
          role="radiogroup"
          aria-labelledby={`${ids}-talk`}
          aria-describedby={`${ids}-talk-hint`}
        >
          {TALK_FACES.map((key) => (
            <label key={key} className={own.voice} data-selected={key === face} data-voice={key}>
              <input
                type="radio"
                className={own.voiceRadio}
                name={`${ids}-talk`}
                value={key}
                checked={key === face}
                onChange={() => pickFace(key)}
              />
              <span className={own.voiceFace} style={{ background: agentLookBackground(look) }}>
                <img src={voiceUrlFor(key, look)} alt="" width={76} height={76} draggable={false} />
              </span>
              <span className={own.voiceName}>{agentTalkName(key, uiLocale)}</span>
              <span className={own.voiceTick}>
                <svg
                  aria-hidden="true"
                  viewBox="0 0 12 12"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M2.5 6.2 5 8.5l4.5-5" />
                </svg>
              </span>
            </label>
          ))}
        </div>
        <div className={own.sample} data-talk-sample={face}>
          <p className={own.sampleStyle}>
            <strong>{styleHead}</strong>
            {styleRest ? ` ${styleRest}` : null}
          </p>
          <span className={own.sampleLabel}>{sample.label}</span>
          <div className={own.sampleChat}>
            <p className={own.sampleAsk}>{sample.question}</p>
            <div className={own.sampleReply}>
              <span className={own.sampleFace} style={{ background: agentLookBackground(look) }}>
                <img src={voiceUrlFor(face, look)} alt={words.Name} width={30} height={30} />
              </span>
              <p className={own.sampleAnswer}>{sample.answer}</p>
            </div>
          </div>
        </div>
      </div>
      <SuggestionsRow burrow={burrow} words={words} />
    </div>
  );
}

/** A way of talking's line, its first sentence apart to set in bold: “Accurate and direct.” and the rest. */
function splitStyle(line: string): [string, string] {
  const end = line.indexOf('. ');
  return end < 0 ? [line, ''] : [line.slice(0, end + 1), line.slice(end + 2)];
}

/**
 * Your own Suggestions from the agent (docs/decisions/assistant-guides.md AG-11, AG-12): now and then it offers to set
 * something up for you; “Don’t ask again” on one of those is undone here.
 */
function SuggestionsRow({ burrow, words }: { burrow: string; words: AgentWords }) {
  const ids = useId();
  const toast = useToast();
  const prefs = useAssistantPreferences(burrow);
  const save = useSaveAssistantPreferences(burrow);
  const failed = () => toast.show(liveT('common.couldntSaveMoment'));
  return (
    <div className={styles.row}>
      <span className={styles.rowMain}>
        <label className={styles.rowTitle} htmlFor={`${ids}-suggestions`}>
          Suggestions from {words.name}
        </label>
        <span className={styles.rowMeta}>
          Now and then {words.name} offers to set something up for you.
          {prefs.dontAsk.length > 0 ? (
            <>
              {' '}
              <Button
                variant="link"
                size="xs"
                className={styles.inlineLink}
                onClick={() =>
                  save((current) => ({ ...current, dontAsk: [] })).then(
                    () => toast.show(`Reset. ${words.Name} may suggest those again.`),
                    failed,
                  )
                }
              >
                Reset ‘Don’t ask again’
              </Button>
            </>
          ) : null}
        </span>
      </span>
      <Toggle
        id={`${ids}-suggestions`}
        checked={prefs.suggestions}
        onCheckedChange={(suggestions) => save((current) => ({ ...current, suggestions })).catch(failed)}
      />
    </div>
  );
}
