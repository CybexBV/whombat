/**
 * Setting up one of the house's own integrations on the phone, inside House settings: any step an integration sends
 * (fields, a button to press, a code, a file, a pairing window, a choice, the question whether to set it up again), the
 * waiting in between and the end. Leaving the sheet or going back cancels the setup (the hook tells the box).
 */
import type { BrandMarkName } from '@whombat/brand';
import {
  type FormValue,
  fieldLabel,
  fileLimits,
  fileProblem,
  formAnswer,
  formatCountdown,
  formProblems,
  houseNativeWords,
  houseSetupText,
  initialFormValues,
  integrationMark,
  integrationName,
  optionLabel,
  pinInput,
  pinReady,
  secondsLeft,
  setupDoneText,
  setupProblemLines,
  stepText,
} from '@whombat/client/house-native';
import {
  type BeginHouseSetup,
  type HouseSetupProblem,
  useHouseNativeAddToHouse,
  useHouseNativeSetup,
} from '@whombat/client/house-native/react';
import type {
  HouseIntegrationId,
  HouseMoveIntegrationId,
  HouseSetupAnswer,
  HouseSetupStep,
  HouseSetupWords,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import * as DocumentPicker from 'expo-document-picker';
import { type Context, useEffect, useMemo, useRef, useState } from 'react';
import { Clipboard, FlatList, Platform, ScrollView, Switch, TextInput, View } from 'react-native';
import { useI18n } from '../../i18n';
import { expoFileApi } from '../../managed/expoFiles';
import { fileChunkSource } from '../../managed/files';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { BrandMark } from '../../ui/BrandMark';
import { Button } from '../../ui/primitives';
import { switchColors } from '../../ui/switchColors';
import { Touchable } from '../../ui/Touchable';
import { type PickedFileKeeper, pickedFileKeeper } from './pickedFile';

/** A picked file as the phone has it: a local copy the upload reads a piece at a time. */
export interface PickedSetupFile {
  uri: string;
  name: string;
  type: string;
  size: number;
}

export function IntegrationMarkTile({ id }: { id: HouseMoveIntegrationId }) {
  return <MarkTile mark={integrationMark(id)} />;
}

/** A maker's mark on its small tile, as the setup and the source rows show it. */
export function MarkTile({ mark }: { mark: BrandMarkName }) {
  const theme = useTheme();
  return (
    <View
      style={{
        width: 40,
        height: 40,
        borderRadius: 11,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <BrandMark mark={mark} size={24} />
    </View>
  );
}

/** A setup from its first step to done. `onBack` closes it (cancelled, refused or finished). */
export function HouseSetupFlow({
  burrow,
  begin,
  onBack,
  onOpenInstance,
  addToHouse: shouldAddToHouse = true,
  onDone,
}: {
  burrow: string;
  begin: BeginHouseSetup;
  onBack: () => void;
  onOpenInstance?: (instanceId: string) => void;
  /** False during initial House setup before a house exists, so finishing does not call `house.settings`. */
  addToHouse?: boolean;
  /** Called once when the setup reaches `done`. */
  onDone?: (result: { instanceId: string; title: string; inHouse: boolean; sourceId: string | null }) => void;
}) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const theme = useTheme();
  const w = houseNativeWords(locale);
  const setup = useHouseNativeSetup(burrow, { addToHouse: shouldAddToHouse });
  const addToHouse = useHouseNativeAddToHouse(burrow);
  const [inHouseNow, setInHouseNow] = useState(false);
  const view = setup.view;
  const start = useRef(setup.begin);
  start.current = setup.begin;
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const notifiedInstance = useRef<string | null>(null);
  // Idle after it was under way means cancelled or declined: the flow closes.
  const wasActive = useRef(false);
  if (view.phase !== 'idle') wasActive.current = true;

  useEffect(() => {
    notifiedInstance.current = null;
    void start.current(begin);
  }, [begin]);

  useEffect(() => {
    if (wasActive.current && view.phase === 'idle') onBack();
  }, [view.phase, onBack]);

  useEffect(() => {
    if (view.phase !== 'done' || !doneRef.current) return;
    if (notifiedInstance.current === view.instanceId) return;
    notifiedInstance.current = view.instanceId;
    doneRef.current({
      instanceId: view.instanceId,
      title: view.title,
      inHouse: view.inHouse,
      sourceId: view.sourceId ?? null,
    });
  }, [view]);

  const name = begin.found?.name ?? integrationName(begin.integration);

  return (
    <View style={{ gap: 14 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <IntegrationMarkTile id={begin.integration} />
        <Text size={17} weight={700} style={{ flex: 1 }}>
          {name}
        </Text>
      </View>

      {view.phase === 'idle' || view.phase === 'starting' ? (
        <WaitBox
          title={view.phase === 'starting' && view.startingService ? w.addSource.starting : w.setup.working}
          line={view.phase === 'starting' && view.startingService ? w.addSource.startingLine : null}
        />
      ) : view.phase === 'step' ? (
        <HouseSetupStepCard
          key={`${view.setupId}:${view.step.kind}:${view.step.stepKey}`}
          integration={begin.integration}
          step={view.step}
          words={view.words}
          problem={view.problem}
          busy={view.busy}
          locale={locale}
          onAnswer={(answer) => void setup.answer(answer)}
          onFile={(file) => {
            const source = fileChunkSource(expoFileApi, file, locale);
            return setup.sendFile(source).finally(() => source.close());
          }}
          onCancel={() => setup.cancel()}
        />
      ) : view.phase === 'done' ? (
        (() => {
          const inHouse = view.inHouse || inHouseNow;
          const text = setupDoneText({ title: view.title, inHouse }, view.purpose, locale);
          return (
            <View style={{ gap: 12 }} accessibilityLiveRegion="polite">
              <View>
                <Text size={16} weight={700}>
                  {text.title}
                </Text>
                <Text size={14} color={theme.colors.mut}>
                  {text.line}
                </Text>
              </View>
              {shouldAddToHouse && !inHouse ? (
                <Button
                  label={w.setup.addToHouse}
                  variant="secondary"
                  busy={addToHouse.isPending}
                  onPress={async () => {
                    await addToHouse.mutateAsync({ instanceId: view.instanceId }).catch(() => false);
                    setInHouseNow(true);
                  }}
                />
              ) : null}
              {onOpenInstance ? (
                <Button
                  label={w.setup.openIntegration}
                  variant="secondary"
                  onPress={() => onOpenInstance(view.instanceId)}
                />
              ) : null}
              <Button label={w.setup.done} onPress={onBack} />
            </View>
          );
        })()
      ) : (
        (() => {
          const lines =
            view.why === 'gate'
              ? { text: w.addSource.gateClosed, hint: null, detail: null }
              : view.why === 'expired'
                ? { text: w.setup.expired, hint: null, detail: null }
                : view.problem
                  ? setupProblemLines(view.problem, locale, view.words)
                  : { text: w.setup.failed, hint: null, detail: view.message };
          return (
            <View style={{ gap: 12 }}>
              <ProblemBox text={lines.text} hint={lines.hint} detail={lines.detail} locale={locale} />
              {view.why !== 'gate' ? (
                <Button label={w.setup.tryAgain} onPress={() => void setup.begin(begin)} />
              ) : null}
              <Button label={w.setup.close} variant="secondary" onPress={onBack} />
            </View>
          );
        })()
      )}
    </View>
  );
}

function WaitBox({ title, line }: { title: string; line: string | null }) {
  const theme = useTheme();
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        padding: 14,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
        gap: 2,
      }}
    >
      <Text size={14.5} weight={600}>
        {title}
      </Text>
      {line ? (
        <Text size={13} color={theme.colors.mut}>
          {line}
        </Text>
      ) : null}
    </View>
  );
}

/** The device's or integration's own words, behind a button (they are English and only sometimes useful). */
export function MoreDetail({ detail, locale }: { detail: string | null; locale: string }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  if (!detail) return null;
  return open ? (
    <Text size={12.5} mono color={theme.colors.mut}>
      {detail}
    </Text>
  ) : (
    <Button label={houseNativeWords(locale).setup.moreDetail} variant="quiet" onPress={() => setOpen(true)} />
  );
}

function ProblemBox({
  text,
  hint,
  detail,
  locale,
}: {
  text: string;
  hint: string | null;
  detail: string | null;
  locale: string;
}) {
  const theme = useTheme();
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        padding: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
        gap: 6,
      }}
    >
      <Text size={14} color={theme.colors.bad}>
        {text}
      </Text>
      {hint ? (
        <Text size={13} color={theme.colors.mut}>
          {hint}
        </Text>
      ) : null}
      <MoreDetail detail={detail} locale={locale} />
    </View>
  );
}

/** Ticks once a second while `on`, for the countdowns. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

export interface HouseSetupStepCardProps {
  integration: HouseIntegrationId;
  step: HouseSetupStep;
  words: HouseSetupWords | null;
  problem: HouseSetupProblem | null;
  busy: { since: number; progress: number | null } | null;
  locale: string;
  onAnswer: (answer: HouseSetupAnswer) => void;
  /** Sends the picked file; the card deletes its local copy once this ends. */
  onFile: (file: PickedSetupFile) => Promise<unknown>;
  onCancel: () => void;
}

/** One step of any integration's setup, with Continue and Cancel. */
export function HouseSetupStepCard(props: HouseSetupStepCardProps) {
  const { integration, step, words, problem, busy, locale, onAnswer, onFile, onCancel } = props;
  const theme = useTheme();
  const w = houseNativeWords(locale).setup;
  const [values, setValues] = useState<Record<string, FormValue>>(() =>
    step.kind === 'form' ? initialFormValues(step.fields) : {},
  );
  const [tried, setTried] = useState(false);
  const [pin, setPin] = useState('');
  const [file, setFile] = useState<PickedSetupFile | null>(null);
  const files = useRef<PickedFileKeeper | null>(null);
  files.current ??= pickedFileKeeper((uri) => expoFileApi.remove(uri));
  useEffect(() => () => files.current?.drop(), []);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(
    () => new Set(step.kind === 'choose' ? step.choices.filter((c) => c.chosen).map((c) => c.key) : []),
  );
  const waits = step.kind === 'press_button' || step.kind === 'pairing_window';
  const now = useNow(Boolean(busy) && waits);

  const problems = step.kind === 'form' ? formProblems(step.fields, values) : {};
  const fileIssue = step.kind === 'file' && file ? fileProblem(file, step) : null;
  const canContinue =
    !busy &&
    (step.kind === 'form'
      ? !tried || Object.keys(problems).length === 0
      : step.kind === 'pin'
        ? pinReady(step, pin)
        : step.kind === 'file'
          ? Boolean(file) && !fileIssue
          : true);

  const submit = () => {
    if (busy) return;
    switch (step.kind) {
      case 'form':
        setTried(true);
        if (Object.keys(problems).length > 0) return;
        onAnswer(formAnswer(step.fields, values));
        return;
      case 'press_button':
        onAnswer({ kind: 'pressed' });
        return;
      case 'pairing_window':
        onAnswer({ kind: 'pairing_open' });
        return;
      case 'pin':
        if (pinReady(step, pin)) onAnswer({ kind: 'pin', pin });
        return;
      case 'file':
        if (file && !fileIssue) {
          // The copy is deleted after the send, so a second try needs the file picked again.
          const clear = () => setFile(null);
          void files.current?.send(file.uri, () => onFile(file)).then(clear, clear);
        }
        return;
      case 'choose':
        onAnswer({ kind: 'choose', keys: step.choices.filter((c) => chosen.has(c.key)).map((c) => c.key) });
        return;
      case 'confirm':
        onAnswer({ kind: 'confirm', confirmed: true });
        return;
    }
  };

  const shownProblem = problem ? setupProblemLines(problem, locale, words) : null;
  // A field that already shows the same advice under itself keeps it there only.
  const fieldHints = new Set(step.kind === 'form' ? step.fields.map((f) => f.hintKey).filter(Boolean) : []);
  const problemLines =
    shownProblem && problem?.hintKey && fieldHints.has(problem.hintKey)
      ? { ...shownProblem, hint: null }
      : shownProblem;
  const continueLabel =
    step.kind === 'pairing_window' ? w.startPairing : step.kind === 'confirm' ? w.confirmYes : w.continue;
  const inputStyle = {
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.line2,
    backgroundColor: theme.colors.sf,
    color: theme.colors.ink,
    fontSize: 15,
  } as const;

  return (
    <View style={{ gap: 12 }}>
      <Text size={15}>{stepText(step, integration, locale, words)}</Text>

      {problemLines ? (
        <ProblemBox
          text={problemLines.text}
          hint={problemLines.hint}
          detail={problemLines.detail}
          locale={locale}
        />
      ) : null}

      {step.kind === 'form'
        ? step.fields.map((field) => {
            const label = fieldLabel(field, locale, words);
            const hint = houseSetupText(field.hintKey, locale, words);
            const value = values[field.key] ?? '';
            const fieldProblem = tried ? (problems[field.key] ?? null) : null;
            const set = (v: FormValue) => setValues((prev) => ({ ...prev, [field.key]: v }));
            return (
              <View key={field.key} style={{ gap: 6 }}>
                {field.kind === 'toggle' && !field.readOnly ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text size={15} weight={600}>
                        {label}
                      </Text>
                      {hint ? (
                        <Text size={12.5} color={theme.colors.mut}>
                          {hint}
                        </Text>
                      ) : null}
                    </View>
                    <View style={{ minHeight: 44, justifyContent: 'center' }}>
                      <Switch
                        value={value === true}
                        disabled={Boolean(busy)}
                        accessibilityLabel={label}
                        onValueChange={(on) => set(on)}
                        accessibilityRole="switch"
                        {...switchColors(theme, value === true)}
                        // iOS draws its switch at the top of a taller frame: the 44dp box around it centres it there.
                        style={Platform.OS === 'android' ? { minHeight: 44 } : undefined}
                      />
                    </View>
                  </View>
                ) : (
                  <>
                    <Text size={13} weight={500} color={theme.colors.mut}>
                      {label}
                    </Text>
                    {field.readOnly ? (
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <View
                          style={{
                            flex: 1,
                            minHeight: 44,
                            justifyContent: 'center',
                            paddingHorizontal: 12,
                            borderRadius: 10,
                            borderWidth: 1,
                            borderStyle: 'dashed',
                            borderColor: theme.colors.line2,
                            backgroundColor: theme.colors.sf2,
                          }}
                        >
                          <Text size={14} mono selectable>
                            {String(field.value ?? value ?? '')}
                          </Text>
                        </View>
                        <Button
                          label={w.copy}
                          variant="secondary"
                          onPress={() => Clipboard.setString(String(field.value ?? value ?? ''))}
                        />
                      </View>
                    ) : field.kind === 'select' ? (
                      <View style={{ gap: 6 }}>
                        {(field.options ?? []).map((opt) => (
                          <Button
                            key={opt}
                            label={optionLabel(field, opt, locale, words)}
                            variant={value === opt ? 'primary' : 'secondary'}
                            disabled={Boolean(busy)}
                            accessibilityState={{ selected: value === opt }}
                            onPress={() => set(opt)}
                          />
                        ))}
                      </View>
                    ) : (
                      <TextInput
                        style={inputStyle}
                        value={typeof value === 'string' ? value : ''}
                        editable={!busy}
                        secureTextEntry={field.kind === 'secret'}
                        keyboardType={
                          field.kind === 'number' ? 'decimal-pad' : field.kind === 'host' ? 'url' : 'default'
                        }
                        autoCapitalize="none"
                        autoCorrect={false}
                        accessibilityLabel={label}
                        placeholderTextColor={theme.colors.mut}
                        onChangeText={set}
                      />
                    )}
                    {hint ? (
                      <Text size={12.5} color={theme.colors.mut}>
                        {hint}
                      </Text>
                    ) : null}
                    {fieldProblem ? (
                      <Text size={12.5} color={theme.colors.bad}>
                        {fieldProblem === 'number' ? w.notANumber : w.required}
                      </Text>
                    ) : null}
                  </>
                )}
              </View>
            );
          })
        : null}

      {step.kind === 'pin' ? (
        <View style={{ gap: 6 }}>
          <Text size={13} weight={500} color={theme.colors.mut}>
            {w.code}
          </Text>
          <TextInput
            style={[inputStyle, { fontSize: 17, letterSpacing: 1.5 }]}
            value={pin}
            maxLength={step.length}
            editable={!busy}
            keyboardType="number-pad"
            autoCapitalize="none"
            autoCorrect={false}
            textContentType="oneTimeCode"
            accessibilityLabel={w.code}
            onChangeText={(text) => setPin(pinInput(step, text))}
          />
          <Text size={12.5} color={theme.colors.mut}>
            {interpolate(w.codeHint, { length: step.length })}
          </Text>
        </View>
      ) : null}

      {step.kind === 'file' ? (
        <SetupFilePicker
          step={step}
          file={file}
          issue={fileIssue}
          progress={busy?.progress ?? null}
          disabled={Boolean(busy)}
          locale={locale}
          onPick={(picked) => {
            if (picked) files.current?.pick(picked.uri);
            setFile(picked);
          }}
        />
      ) : null}

      {step.kind === 'choose' ? (
        <SetupChoices
          step={step}
          chosen={chosen}
          disabled={Boolean(busy)}
          locale={locale}
          onChange={setChosen}
        />
      ) : null}

      {waits && busy ? (
        <WaitBox
          title={step.kind === 'press_button' ? w.waitingButton : w.listening}
          line={interpolate(w.waitLeft, {
            time: formatCountdown(secondsLeft(busy.since, step.seconds, now)),
          })}
        />
      ) : null}
      {busy && !waits && step.kind !== 'file' ? (
        <Text size={13} color={theme.colors.mut} accessibilityLiveRegion="polite">
          {w.working}
        </Text>
      ) : null}

      <Button label={continueLabel} disabled={!canContinue} onPress={submit} />
      {step.kind === 'confirm' ? (
        <Button
          label={w.confirmNo}
          variant="secondary"
          disabled={Boolean(busy)}
          onPress={() => onAnswer({ kind: 'confirm', confirmed: false })}
        />
      ) : (
        <Button
          label={w.cancel}
          variant="secondary"
          onPress={() => {
            files.current?.drop();
            onCancel();
          }}
        />
      )}
      <Text size={12} color={theme.colors.mut} style={{ textAlign: 'center' }}>
        {w.leaveCancels}
      </Text>
    </View>
  );
}

function SetupFilePicker({
  step,
  file,
  issue,
  progress,
  disabled,
  locale,
  onPick,
}: {
  step: Extract<HouseSetupStep, { kind: 'file' }>;
  file: PickedSetupFile | null;
  issue: ReturnType<typeof fileProblem>;
  progress: number | null;
  disabled: boolean;
  locale: string;
  onPick: (file: PickedSetupFile | null) => void;
}) {
  const theme = useTheme();
  const w = houseNativeWords(locale).setup;
  const limits = fileLimits(step, locale);
  return (
    <View style={{ gap: 6 }}>
      <Button
        label={w.pickFile}
        variant="secondary"
        disabled={disabled}
        onPress={async () => {
          const result = await DocumentPicker.getDocumentAsync({
            multiple: false,
            copyToCacheDirectory: true,
          });
          const asset = result.canceled ? null : result.assets[0];
          if (!asset) return;
          onPick({
            uri: asset.uri,
            name: asset.name,
            type: asset.mimeType ?? '',
            size: asset.size ?? 0,
          });
        }}
      />
      {file ? (
        <Text size={13.5} mono>
          {file.name}
        </Text>
      ) : null}
      <Text size={12.5} color={theme.colors.mut}>
        {interpolate(w.fileTypes, limits)}
      </Text>
      {issue ? (
        <Text size={12.5} color={theme.colors.bad} accessibilityLiveRegion="polite">
          {issue === 'empty'
            ? w.fileEmpty
            : issue === 'too_large'
              ? interpolate(w.fileTooLarge, { size: limits.size })
              : interpolate(w.fileWrongType, { types: limits.types })}
        </Text>
      ) : null}
      {progress !== null ? (
        <Text size={13} color={theme.colors.mut} accessibilityLiveRegion="polite">
          {interpolate(w.sending, { percent: `${Math.round(progress * 100)}%` })}
        </Text>
      ) : null}
    </View>
  );
}

const CHOICE_ROW_HEIGHT = 48;
const CHOICE_ROWS_SHOWN = 8;
// React Native has the scroll context on ScrollView but leaves it out of its types.
const OwnScroll = (ScrollView as unknown as { Context: Context<unknown> }).Context.Provider;

function SetupChoices({
  step,
  chosen,
  disabled,
  locale,
  onChange,
}: {
  step: Extract<HouseSetupStep, { kind: 'choose' }>;
  chosen: ReadonlySet<string>;
  disabled: boolean;
  locale: string;
  onChange: (next: ReadonlySet<string>) => void;
}) {
  const theme = useTheme();
  const w = houseNativeWords(locale).setup;
  const [q, setQ] = useState('');
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return needle
      ? step.choices.filter(
          (c) => c.name.toLowerCase().includes(needle) || c.key.toLowerCase().includes(needle),
        )
      : step.choices;
  }, [q, step.choices]);
  // What the rows draw from besides their item, so the list redraws them when it changes.
  const rows = useMemo(() => ({ chosen, disabled }), [chosen, disabled]);
  const set = (keys: Iterable<string>, on: boolean) => {
    const next = new Set(chosen);
    for (const k of keys) {
      if (on) next.add(k);
      else next.delete(k);
    }
    onChange(next);
  };
  return (
    <View style={{ gap: 8 }}>
      {step.choices.length > 8 ? (
        <TextInput
          style={{
            minHeight: 44,
            paddingHorizontal: 12,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.line2,
            backgroundColor: theme.colors.sf,
            color: theme.colors.ink,
            fontSize: 15,
          }}
          value={q}
          placeholder={w.search}
          placeholderTextColor={theme.colors.mut}
          accessibilityLabel={w.search}
          onChangeText={setQ}
        />
      ) : null}
      <Text size={12.5} color={theme.colors.mut}>
        {interpolate(w.chosen, { chosen: chosen.size, total: step.choices.length })}
      </Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button
          label={w.chooseAll}
          variant="secondary"
          disabled={disabled}
          style={{ flex: 1 }}
          onPress={() =>
            set(
              shown.map((c) => c.key),
              true,
            )
          }
        />
        <Button
          label={w.chooseNone}
          variant="secondary"
          disabled={disabled}
          style={{ flex: 1 }}
          onPress={() =>
            set(
              shown.map((c) => c.key),
              false,
            )
          }
        />
      </View>
      {/* A Zigbee or KNX network can offer some 2000 choices: the list scrolls in a box of its own and draws only the
          rows in view. Inside the sheet's own scroll it needs the outer scroll's context taken away, else React
          Native warns that a nested list can't window, which is true only for a list without its own height. */}
      <OwnScroll value={null}>
        <FlatList
          data={shown}
          keyExtractor={(c) => c.key}
          extraData={rows}
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
          initialNumToRender={CHOICE_ROWS_SHOWN}
          style={{
            maxHeight: CHOICE_ROW_HEIGHT * (CHOICE_ROWS_SHOWN + 0.5),
            flexGrow: 0,
            borderWidth: shown.length > 0 ? 1 : 0,
            borderColor: theme.colors.line,
            borderRadius: 12,
            backgroundColor: theme.colors.sf,
          }}
          renderItem={({ item: c, index: idx }) => {
            const on = chosen.has(c.key);
            return (
              <Touchable
                onPress={() => set([c.key], !on)}
                disabled={disabled}
                feedback="wash"
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on, disabled }}
                accessibilityLabel={c.name}
                style={{
                  minHeight: CHOICE_ROW_HEIGHT,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 12,
                  paddingHorizontal: 14,
                  borderTopWidth: idx === 0 ? 0 : 1,
                  borderTopColor: theme.colors.line,
                }}
              >
                <View
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: 5,
                    borderWidth: 1.5,
                    borderColor: on ? theme.colors.btn : theme.colors.line2,
                    backgroundColor: on ? theme.colors.btn : 'transparent',
                  }}
                />
                <Text size={14.5} style={{ flex: 1 }}>
                  {c.name}
                </Text>
                <Text size={12} mono color={theme.colors.mut}>
                  {c.key}
                </Text>
              </Touchable>
            );
          }}
        />
      </OwnScroll>
      {shown.length === 0 ? (
        <Text size={13} color={theme.colors.mut}>
          {w.noMatch}
        </Text>
      ) : null}
    </View>
  );
}
