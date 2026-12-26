/** A personal, foreground question. The native recorder asks permission only after a press on the microphone. */
import {
  fillWords,
  HOME_SPEECH_TEXT_LIMIT,
  type HomeConnectionState,
  homeSpeechWords,
  localDialogueAllowed,
  localSpeechAllowed,
} from '@whombat/client/home-box-app';
import { type SpeechAdvisor, useLocalSpeech, useSpeechAdvisor } from '@whombat/client/home-box-app/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Keyboard, View } from 'react-native';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { useI18n } from '../../i18n';
import { useAppNavigation } from '../../navigation/appNavigation';
import { Text } from '../../theme/Text';
import { TextInput } from '../../theme/TextInput';
import { useTheme } from '../../theme/theme';
import { textMetrics } from '../../theme/type';
import { Check, Mic, Square } from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { homeRecorder, homeVoiceInterrupted } from '../../voice/homeRecorder';
import { ContractAdvisor } from './ContractAdvisor';
import { announce, HouseholdActions, HouseholdButton, HouseholdSheet } from './householdParts';

export function HomeSpeechButton({ here, compact = false }: { here: HomeBoxHere; compact?: boolean }) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const [opened, setOpened] = useState<HomeConnectionState | null>(null);
  const close = useCallback(() => setOpened(null), []);
  useEffect(() => {
    if (opened && here.state !== opened) close();
  }, [here.state, opened, close]);
  if (!localDialogueAllowed(here.state)) return null;
  const w = homeSpeechWords(rawLocale);
  return (
    <>
      <Touchable
        testID="home-speech"
        accessibilityRole="button"
        accessibilityLabel={w.title}
        onPress={() => setOpened(here.state)}
        feedback="wash"
        ringRadius={theme.radii.button}
        style={{
          minHeight: 48,
          minWidth: 48,
          paddingHorizontal: 12,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 7,
          borderRadius: theme.radii.button,
          backgroundColor: theme.colors.sf2,
        }}
      >
        <Mic size={19} color={theme.colors.brand} />
        {!compact ? (
          <Text size={15} weight={600} numberOfLines={1}>
            {w.title}
          </Text>
        ) : null}
      </Touchable>
      {opened === here.state ? <HomeSpeech here={here} close={close} /> : null}
    </>
  );
}

function HomeSpeech({ here, close }: { here: HomeBoxHere; close: () => void }) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const c = theme.colors;
  const input = useRef<TextInput>(null);
  const navigation = useAppNavigation();
  const recorder = homeRecorder();
  const speech = useLocalSpeech({
    box: here.box,
    app: here.app,
    state: here.state,
    locale: rawLocale,
    recorder,
  });
  const { draft, heard, busy, reply, phase, question, microphone, problem } = speech;
  const { words: w, status, field, preview, cancel } = speech;

  useEffect(() => {
    const leave = () => {
      cancel();
      close();
    };
    const off = navigation.addListener?.('blur', leave);
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'background' && homeVoiceInterrupted()) leave();
    });
    return () => {
      off?.();
      sub.remove();
    };
  }, [navigation, close, cancel]);

  const announcement = status ?? reply?.text ?? (heard ? w.transcript : null);
  useEffect(() => announce(announcement), [announcement]);
  const record = () => {
    Keyboard.dismiss();
    void speech.start();
  };
  const ask = () => {
    Keyboard.dismiss();
    void speech.ask();
  };
  return (
    <HouseholdSheet visible title={w.title} icon={Mic} close={w.close} onClose={close}>
      <View style={{ gap: 14, marginTop: 10 }} testID={`home-speech-${phase}`}>
        {speech.advisor ? <AskContract visit={speech.advisor} /> : null}
        {question && !draft ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <Text size={16} lh={1.4} color={c.ink2} style={{ flexGrow: 1, flexBasis: 145 }}>
              {question}
            </Text>
            {!busy ? (
              <HouseholdButton
                label={w.edit}
                kind="bare"
                onPress={() => {
                  speech.revise();
                  input.current?.focus();
                }}
              />
            ) : null}
          </View>
        ) : null}
        {reply ? (
          <View
            testID={`home-speech-reply-${reply.kind}`}
            style={{ backgroundColor: c.sf2, padding: 15, borderRadius: theme.radii.card, gap: 10 }}
          >
            {preview ? (
              <Text size={14} weight={600} color={c.brand}>
                {w.preview}
              </Text>
            ) : null}
            <Text size={17} lh={1.35} weight={600} accessibilityLiveRegion="polite">
              {reply.text}
            </Text>
            {speech.lines.map(({ key, text }) => (
              <Text key={key} size={15} lh={1.4} color={c.ink2}>
                {text}
              </Text>
            ))}
            {reply.choices.map((choice, i) => (
              <HouseholdButton label={choice} key={choice} onPress={() => void speech.choose(reply, i)} />
            ))}
            {speech.compare ? (
              <HouseholdButton label={speech.compare.label} kind="primary" onPress={speech.compare.open} />
            ) : null}
            {preview ? (
              <HouseholdActions top={4}>
                <HouseholdButton label={w.cancel} grow onPress={speech.cancel} />
                <HouseholdButton
                  label={preview}
                  icon={Check}
                  kind="primary"
                  grow
                  onPress={() => void speech.confirm(reply)}
                />
              </HouseholdActions>
            ) : null}
          </View>
        ) : null}
        {status ? (
          <Text
            size={15}
            lh={1.4}
            weight={600}
            color={problem ? c.bad : c.ink}
            accessibilityLiveRegion="polite"
          >
            {status}
          </Text>
        ) : null}
        {phase === 'recording' ? (
          <View
            style={{
              minHeight: 56,
              paddingHorizontal: 14,
              alignItems: 'center',
              flexDirection: 'row',
              gap: 10,
              borderRadius: theme.radii.button,
              backgroundColor: c.sf2,
            }}
          >
            <Mic size={22} color={c.bad} />
            <View
              style={{
                flex: 1,
                borderRadius: theme.radii.button,
                backgroundColor: c.line2,
                overflow: 'hidden',
              }}
            >
              <View
                style={{ height: 7, backgroundColor: c.bad, width: `${Math.max(2, speech.level * 100)}%` }}
              />
            </View>
            <Text size={14} mono>
              {fillWords(w.time, { seconds: String(speech.seconds) })}
            </Text>
          </View>
        ) : null}
        {speech.advisor ? null : busy ? (
          phase !== 'confirming' ? (
            <HouseholdActions top={0}>
              <HouseholdButton label={w.cancel} grow onPress={speech.cancel} />
              {phase === 'recording' ? (
                <HouseholdButton label={w.stop} icon={Square} kind="primary" grow onPress={speech.stop} />
              ) : null}
            </HouseholdActions>
          ) : null
        ) : (
          <>
            {microphone && !draft ? (
              <HouseholdButton
                label={w.speak}
                icon={Mic}
                kind={reply ? 'plain' : 'primary'}
                onPress={record}
              />
            ) : null}
            {!question && !draft ? (
              <Text size={14.5} lh={1.45} color={c.mut}>
                {microphone ? w.local : !localSpeechAllowed(here.state) ? w.problem.remote : w.unavailable}{' '}
                {w.review}
              </Text>
            ) : null}
            <View style={{ gap: 6 }}>
              <Text size={15} weight={600}>
                {field}
              </Text>
              <TextInput
                ref={input}
                testID="home-speech-input"
                value={draft}
                multiline
                accessibilityLabel={field}
                autoComplete="off"
                autoCorrect={false}
                spellCheck={false}
                maxLength={HOME_SPEECH_TEXT_LIMIT}
                placeholder={question ? w.placeholder : w.example}
                placeholderTextColor={c.mut}
                cursorColor={c.ink}
                selectionColor={c.brand}
                textAlignVertical="top"
                onChangeText={speech.edit}
                style={{
                  minHeight: 76,
                  maxHeight: 175,
                  padding: 12,
                  borderRadius: theme.radii.button,
                  borderWidth: 1,
                  borderColor: c.line2,
                  backgroundColor: c.sf,
                  color: c.ink,
                  ...textMetrics({ size: 16, lineHeight: 1.4 }),
                  includeFontPadding: false,
                }}
              />
            </View>
            {!question && !draft
              ? speech.examples.map((example) => (
                  <HouseholdButton
                    key={example}
                    label={example}
                    onPress={() => {
                      speech.edit(example);
                      input.current?.focus();
                    }}
                  />
                ))
              : null}
            {microphone && heard ? <HouseholdButton label={w.again} icon={Mic} onPress={record} /> : null}
            {!preview ? (
              <HouseholdActions top={0}>
                {question || draft ? (
                  <HouseholdButton label={w.clear} kind="bare" onPress={speech.cancel} />
                ) : null}
                <HouseholdButton
                  label={w.submit}
                  kind="primary"
                  grow
                  disabled={!draft.trim()}
                  onPress={ask}
                />
              </HouseholdActions>
            ) : null}
          </>
        )}
      </View>
    </HouseholdSheet>
  );
}

function AskContract({ visit }: { visit: SpeechAdvisor }) {
  const { form, message, back } = useSpeechAdvisor(visit);
  return form ? (
    <ContractAdvisor state={form} />
  ) : (
    <>
      <Text accessibilityLiveRegion="polite">{message}</Text>
      <HouseholdButton label={back} onPress={visit.close} />
    </>
  );
}
