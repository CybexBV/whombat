/**
 * Settings → Agent → Name and way of talking: NAME the full width with Save and the hint (Dusty stands in the page's
 * head above it, `before`), then Way of talking, the four voices as tiles of Dusty dressed for each with how the picked
 * one sounds (`TalkPicker`; the stored face, which only chooses how the agent talks; a pick saves and never renames it). Both go through `agent.update`; the server checks the name again
 * and its refusal shows under the field. Targets are 44dp or more.
 */

import { ApiError, agentFaceOf } from '@whombat/client';
import { useSetAgentModel } from '@whombat/client/react';
import { AGENT_NAME_MAX, type AgentFace, talkingFace } from '@whombat/core';
import { type ReactNode, useEffect, useState } from 'react';
import { AccessibilityInfo, TextInput, View } from 'react-native';
import {
  agentNameProblem,
  canSaveName,
  cleanAgentName,
  nameAndFaceText,
  updateRefusalText,
} from '../../data/agentName';
import { useBurrowBase } from '../../data/BurrowProvider';
import { useAgentWords } from '../../data/useAgent';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { textMetrics } from '../../theme/type';
import { Button, Section } from '../../ui/primitives';
import { errorText, outcomeText } from '../feedback';
import { type PartProps, PartScroll } from './parts';
import { TalkPicker } from './TalkPicker';

/**
 * `before`: what the page shows above the name, in the same scroll (its head, with Dusty); `after`: what it shows under
 * the way of talking (the rows to Memory and the Council).
 */
export function NameAndFacePart({
  profile,
  refetch,
  before,
  after,
}: PartProps & { before?: ReactNode; after?: ReactNode }) {
  const { rawLocale } = useI18n();
  const { t: tMobile } = useMobileT();
  const copy = nameAndFaceText(rawLocale);
  const theme = useTheme();
  const { slug } = useBurrowBase();
  const words = useAgentWords();
  const agent = profile.agent;
  const update = useSetAgentModel(slug);
  const [draft, setDraft] = useState(agent.name);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const [busy, setBusy] = useState<'name' | 'face' | null>(null);
  // The way of talking just picked, shown at once until the agent has it (or it was refused).
  const [picked, setPicked] = useState<AgentFace | null>(null);

  // A new name (saved here, or elsewhere) is the field's again.
  useEffect(() => setDraft(agent.name), [agent.name]);
  const face = agentFaceOf(agent);
  useEffect(() => {
    if (picked === face) setPicked(null);
  }, [picked, face]);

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

  // A face no longer offered (the captain) talks plain, so plain shows picked.
  const talks = talkingFace(picked ?? face);
  const input = textMetrics({ size: 16 });
  const rowStyle = { paddingHorizontal: 16, paddingVertical: 16, gap: 12 } as const;
  const hairline = { borderTopWidth: 1, borderTopColor: theme.colors.line } as const;
  return (
    <PartScroll refreshing={false} onRefresh={refetch}>
      {before}
      <Section>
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
            disabled={!canSaveName(draft, agent.name) || busy === 'face'}
            onPress={saveName}
          />
          {problem ? (
            <Text size={13} lh={1.4} color={theme.colors.bad} accessibilityLiveRegion="polite">
              {problem}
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
        <View style={[rowStyle, hairline]}>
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
            locale={rawLocale}
            value={talks}
            onChange={pickFace}
            disabled={busy !== null}
          />
        </View>
      </Section>
      {after}
    </PartScroll>
  );
}
