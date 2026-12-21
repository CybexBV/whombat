/**
 * Settings → Agent → Name and look: NAME the full width with Save and the hint (the agent stands in the page's head
 * above it, `before`), name ideas under it that none of the person's other Whombats' agents has, and a quiet line when
 * the typed name is one another Whombat's agent has; then Look, Dusty and his four friends (`LookPicker`, on a Whombat
 * that stores looks), each saying which other Whombat has it; then Way of talking, the four voices as tiles of the
 * agent in its look dressed for each with how the picked one sounds (`TalkPicker`; the stored face, which only chooses
 * how the agent talks). A look or a way of talking saves when picked and never renames the agent. All of it goes
 * through `agent.update`; the server checks the name again and its refusal shows under the field. Targets are 44dp or
 * more.
 */

import {
  ApiError,
  agentFaceOf,
  takenAgentsOf,
  whombatWithAgentLook,
  whombatWithAgentName,
} from '@whombat/client';
import { useSessionProtocol, useSetAgentModel } from '@whombat/client/react';
import {
  AGENT_NAME_MAX,
  type AgentFace,
  type AgentLook,
  agentLookOf,
  suggestAgentNames,
  talkingFace,
} from '@whombat/core';
import { AGENT_LOOK_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { AccessibilityInfo, View } from 'react-native';
import {
  agentNameProblem,
  canSaveName,
  cleanAgentName,
  nameAndFaceText,
  updateRefusalText,
} from '../../data/agentName';
import { useBurrowBase } from '../../data/BurrowProvider';
import { whombatNameOf } from '../../data/knownAgents';
import { useAgentWords } from '../../data/useAgent';
import { useKnownAgents } from '../../data/useKnownAgents';
import { useI18n, useMobileT } from '../../i18n';
import { useManaged } from '../../managed/context';
import { Text } from '../../theme/Text';
import { TextInput } from '../../theme/TextInput';
import { useTheme } from '../../theme/theme';
import { textMetrics } from '../../theme/type';
import { Button, Section } from '../../ui/primitives';
import { errorText, outcomeText } from '../feedback';
import { LookPicker } from './LookPicker';
import { NameIdeas } from './NameIdeas';
import { type PartProps, PartScroll } from './parts';
import { TalkPicker } from './TalkPicker';

/**
 * `before`: what the page shows above the name, in the same scroll (its head, with Dusty); `after`: what it shows under
 * the way of talking. `only` keeps one half: the name and look (`identity`, Personalization's Edit) or the way of
 * talking (`talk`, its row).
 */
export function NameAndFacePart({
  profile,
  refetch,
  before,
  after,
  only,
}: PartProps & { before?: ReactNode; after?: ReactNode; only?: 'identity' | 'talk' }) {
  const { rawLocale, tClient } = useI18n();
  const { t: tMobile } = useMobileT();
  const copy = nameAndFaceText(rawLocale);
  const theme = useTheme();
  const { slug } = useBurrowBase();
  const words = useAgentWords();
  const agent = profile.agent;
  const update = useSetAgentModel(slug);
  const managed = useManaged();
  const protocol = useSessionProtocol();
  // A Whombat that stores looks offers them; an older one's agent stays Dusty. The demo world has everything.
  const looks = !managed || protocolAtLeast(protocol, AGENT_LOOK_MINOR);
  const known = useKnownAgents();
  const [draft, setDraft] = useState(agent.name);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState<'name' | 'face' | 'look' | null>(null);
  // The way of talking just picked, shown at once until the agent has it (or it was refused).
  const [picked, setPicked] = useState<AgentFace | null>(null);
  // The look just picked, the same way.
  const [pickedLook, setPickedLook] = useState<AgentLook | null>(null);

  // A new name (saved here, or elsewhere) is the field's again.
  useEffect(() => setDraft(agent.name), [agent.name]);
  const face = agentFaceOf(agent);
  useEffect(() => {
    if (picked === face) setPicked(null);
  }, [picked, face]);
  const look = agentLookOf(agent);
  useEffect(() => {
    if (pickedLook === look) setPickedLook(null);
  }, [pickedLook, look]);
  const shownLook = looks ? (pickedLook ?? look) : look;

  // What the person's other Whombats' agents are called and look like, which only this phone knows.
  const taken = useMemo(() => takenAgentsOf(known.boxes, known.device), [known]);
  const ideas = useMemo(
    () => suggestAgentNames(shownLook, taken, { current: agent.name }),
    [shownLook, taken, agent.name],
  );
  const sameName = whombatWithAgentName(known.boxes, known.device, draft);
  const usedOn = (other: AgentLook) => {
    const box = whombatWithAgentLook(known.boxes, known.device, other);
    return box ? tClient('agent.look.usedOn', { whombat: whombatNameOf(box) }) : null;
  };

  const say = (text: string, bad: boolean) => {
    setNote({ text, bad });
    AccessibilityInfo.announceForAccessibility(text);
  };

  const saveName = () => {
    if (busy || !canSaveName(draft, agent.name)) return;
    const name = cleanAgentName(draft);
    const local = agentNameProblem(name, rawLocale);
    setNote(null);
    if (local) {
      setProblem(local);
      AccessibilityInfo.announceForAccessibility(local);
      return;
    }
    setProblem(null);
    setBusy('name');
    update
      .mutateAsync({ params: { burrow: slug }, body: { name } })
      .then(
        (result) => {
          const refused = outcomeText(result, rawLocale);
          if (refused) return say(refused.body, true);
          if (result.status !== 'ok') return;
          const saved = result.data.agent.name;
          if (saved !== name) {
            setDraft(saved);
            return say(tMobile('screens2.agent.nameFailed'), true);
          }
          say(words.renamed(saved), false);
        },
        (error: unknown) => {
          const text =
            (error instanceof ApiError ? updateRefusalText(error, 'name') : null) ??
            errorText(error, rawLocale);
          setProblem(text);
          AccessibilityInfo.announceForAccessibility(text);
        },
      )
      .finally(() => setBusy(null));
  };

  const pickFace = (next: AgentFace) => {
    if (busy || next === (picked ?? face)) return;
    setPicked(next);
    setNote(null);
    setBusy('face');
    update
      .mutateAsync({ params: { burrow: slug }, body: { face: next } })
      .then(
        (result) => {
          const refused = outcomeText(result, rawLocale);
          if (refused) {
            setPicked(null);
            return say(refused.body, true);
          }
          if (result.status !== 'ok') {
            setPicked(null);
            return;
          }
          if (agentFaceOf(result.data.agent) !== next) {
            setPicked(null);
            return say(tMobile('screens2.agent.faceFailed'), true);
          }
          say(words.newFace, false);
        },
        (error: unknown) => {
          setPicked(null);
          say(
            (error instanceof ApiError ? updateRefusalText(error, 'face') : null) ??
              errorText(error, rawLocale),
            true,
          );
        },
      )
      .finally(() => setBusy(null));
  };

  const pickLook = (next: AgentLook) => {
    if (busy || next === shownLook) return;
    setPickedLook(next);
    setNote(null);
    setBusy('look');
    update
      .mutateAsync({ params: { burrow: slug }, body: { look: next } })
      .then(
        (result) => {
          const refused = outcomeText(result, rawLocale);
          if (refused) {
            setPickedLook(null);
            return say(refused.body, true);
          }
          if (result.status !== 'ok') {
            setPickedLook(null);
            return;
          }
          if (agentLookOf(result.data.agent) !== next) {
            setPickedLook(null);
            return say(tMobile('screens2.agent.lookFailed'), true);
          }
          say(words.newLook, false);
        },
        (error: unknown) => {
          setPickedLook(null);
          say(
            (error instanceof ApiError ? updateRefusalText(error, 'look') : null) ??
              errorText(error, rawLocale),
            true,
          );
        },
      )
      .finally(() => setBusy(null));
  };

  // A face no longer offered (the captain) talks plain, so plain shows picked.
  const talks = talkingFace(picked ?? face);
  const input = textMetrics({ size: 16 });
  const rowStyle = { paddingHorizontal: 16, paddingVertical: 16, gap: 12 } as const;
  const hairline = { borderTopWidth: 1, borderTopColor: theme.colors.line } as const;
  return (
    <PartScroll refreshing={false} onRefresh={refetch}>
      {before}
      <Section>
        {only === 'talk' ? null : (
          <View style={rowStyle}>
            <View style={{ gap: 6 }}>
              <Text size={12} weight={500} mono color={theme.colors.mut}>
                {copy.name}
              </Text>
              <TextInput
                value={draft}
                onChangeText={(v) => {
                  setDraft(v);
                  setProblem(null);
                }}
                accessibilityLabel={tMobile('screens.name')}
                accessibilityHint={problem ?? words.nameHint}
                maxLength={AGENT_NAME_MAX}
                autoCapitalize="words"
                autoCorrect={false}
                autoComplete="off"
                importantForAutofill="no"
                spellCheck={false}
                returnKeyType="done"
                submitBehavior="blurAndSubmit"
                onSubmitEditing={saveName}
                editable={busy !== 'name'}
                placeholderTextColor={theme.colors.placeholder}
                selectionColor={theme.colors.brand}
                cursorColor={theme.colors.ink}
                style={{
                  height: 48,
                  paddingHorizontal: 16,
                  paddingVertical: 0,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: problem ? theme.colors.bad : theme.colors.line2,
                  backgroundColor: theme.colors.bg,
                  color: theme.colors.ink,
                  fontFamily: input.fontFamily,
                  fontSize: input.fontSize,
                  includeFontPadding: false,
                }}
              />
            </View>
            <Button
              label={copy.save}
              variant="secondary"
              busy={busy === 'name'}
              disabled={!canSaveName(draft, agent.name) || (busy !== null && busy !== 'name')}
              onPress={saveName}
            />
            <NameIdeas
              label={tClient('agent.name.ideas')}
              hint={tMobile('screens2.agent.ideaHint')}
              names={ideas}
              onPick={(name) => {
                setDraft(name);
                setProblem(null);
              }}
              disabled={busy === 'name'}
            />
            {problem ? (
              <Text size={13} lh={1.4} color={theme.colors.bad} accessibilityLiveRegion="polite">
                {problem}
              </Text>
            ) : null}
            {sameName ? (
              // A hint only: the person may keep the name, and Save still works.
              <Text size={13.5} lh={1.45} color={theme.colors.ink2} accessibilityLiveRegion="polite">
                {tClient('agent.name.usedOn', {
                  whombat: whombatNameOf(sameName),
                  name: cleanAgentName(draft),
                })}
              </Text>
            ) : null}
            <Text size={13.5} lh={1.45} color={theme.colors.mut}>
              {words.nameHint}
            </Text>
            {note ? (
              <Text size={13.5} lh={1.45} color={note.bad ? theme.colors.bad : theme.colors.ink2}>
                {note.text}
              </Text>
            ) : null}
          </View>
        )}
        {looks && only !== 'talk' ? (
          <View style={[rowStyle, hairline]}>
            <View style={{ gap: 3 }}>
              <Text size={15} weight={600}>
                {words.lookTitle}
              </Text>
              <Text size={13.5} lh={1.45} color={theme.colors.mut}>
                {words.lookLine}
              </Text>
            </View>
            <LookPicker
              label={words.lookTitle}
              value={shownLook}
              onChange={pickLook}
              usedOn={usedOn}
              disabled={busy !== null}
            />
          </View>
        ) : null}
        {only === 'identity' ? null : (
          <View style={only === 'talk' ? rowStyle : [rowStyle, hairline]}>
            <View style={{ gap: 3 }}>
              <Text size={15} weight={600}>
                {words.talkTitle}
              </Text>
              <Text size={13.5} lh={1.45} color={theme.colors.mut}>
                {words.talkLine}
              </Text>
            </View>
            <TalkPicker
              label={words.talkTitle}
              agentName={words.Name}
              look={shownLook}
              locale={rawLocale}
              value={talks}
              onChange={pickFace}
              disabled={busy !== null}
            />
            {only === 'talk' && note ? (
              <Text size={13.5} lh={1.45} color={note.bad ? theme.colors.bad : theme.colors.ink2}>
                {note.text}
              </Text>
            ) : null}
          </View>
        )}
      </Section>
      {after}
    </PartScroll>
  );
}
