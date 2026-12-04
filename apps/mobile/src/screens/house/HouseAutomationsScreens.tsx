/**
 * Owner-only House settings screens for automation helpers and named sequences on the phone:
 * list helpers with live values, operate switches/numbers/timers/choices/text/date-times, view weekly
 * schedule blocks, and inspect named sequences with their indented steps.
 */
import {
  formatHouseHelperValue,
  formatHouseScheduleBlocks,
  houseAutomationsScreensAvailable,
  houseAutomationsWords,
  houseHelperErrorText,
  houseSequenceStepLines,
  normalizeHelperDatetimeInput,
} from '@whombat/client/house';
import { useHouseHelperOperate, useHouseHelpers, useHouseSequences } from '@whombat/client/house/react';
import { useSessionProtocol } from '@whombat/client/react';
import type { HouseHelperId, HouseHelperOperation, HouseHelperView } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { type ReactNode, useEffect, useState } from 'react';
import { Platform, ScrollView, Switch, TextInput, View } from 'react-native';
import { useI18n } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Minus, Plus } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { switchColors } from '../../ui/switchColors';
import { Touchable } from '../../ui/Touchable';
import { HouseSectionLabel } from './HouseIcons';

/** Sub-views of House settings owned by this module. */
export type HouseAutomationsSub = 'helpers' | 'sequences' | 'sequenceDetail';

const AUTOMATIONS_SUBS: ReadonlySet<string> = new Set<HouseAutomationsSub>([
  'helpers',
  'sequences',
  'sequenceDetail',
]);

export function isHouseAutomationsSub(sub: string): sub is HouseAutomationsSub {
  return AUTOMATIONS_SUBS.has(sub);
}

/** Where Back goes from an automations sub-view: sequence detail to the list, lists to settings start. */
export function houseAutomationsParent(sub: string): 'main' | 'sequences' {
  if (sub === 'sequenceDetail') return 'sequences';
  return 'main';
}

/** Title shown in the House settings sheet header. */
export function houseAutomationsTitle(sub: HouseAutomationsSub, locale: string): string {
  const w = houseAutomationsWords(locale);
  if (sub === 'helpers') return w.helpers.title;
  return w.sequences.title;
}

function Row({
  title,
  line,
  first = false,
  action,
  below,
}: {
  title: string;
  line?: string | null;
  first?: boolean;
  action?: ReactNode;
  below?: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        gap: 8,
        paddingVertical: 10,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text size={15} weight={600}>
            {title}
          </Text>
          {line ? (
            <Text size={12.5} color={theme.colors.mut}>
              {line}
            </Text>
          ) : null}
        </View>
        {action}
      </View>
      {below}
    </View>
  );
}

/** Settings rows for Helpers and Sequences on the first page of House settings (owner-only). */
export function HouseAutomationsSettingsRows({
  burrow,
  onOpen,
}: {
  burrow: string;
  onOpen: (sub: 'helpers' | 'sequences') => void;
}) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const protocol = useSessionProtocol();
  const available = houseAutomationsScreensAvailable({ protocol, owner: true });
  const helpers = useHouseHelpers(burrow, { enabled: available });
  const sequences = useHouseSequences(burrow, { enabled: available });
  if (!available) return null;

  const w = houseAutomationsWords(locale).settings;
  const helperCount = helpers.data?.helpers.length ?? 0;
  const sequenceCount = sequences.data?.sequences.length ?? 0;

  return (
    <View style={{ gap: 6 }}>
      <HouseSectionLabel>{w.section}</HouseSectionLabel>
      <View>
        <Row
          first
          title={w.helpersRow}
          line={
            helpers.data ? (helperCount > 0 ? w.helpersCount(helperCount) : w.helpersNone) : w.helpersLine
          }
          action={
            <Button
              label={w.open}
              accessibilityLabel={`${w.open}: ${w.helpersRow}`}
              variant="secondary"
              onPress={() => onOpen('helpers')}
            />
          }
        />
        <Row
          title={w.sequencesRow}
          line={
            sequences.data
              ? sequenceCount > 0
                ? w.sequencesCount(sequenceCount)
                : w.sequencesNone
              : w.sequencesLine
          }
          action={
            <Button
              label={w.open}
              accessibilityLabel={`${w.open}: ${w.sequencesRow}`}
              variant="secondary"
              onPress={() => onOpen('sequences')}
            />
          }
        />
      </View>
    </View>
  );
}

function HelperRow({
  item,
  first,
  locale,
  busy,
  onOperate,
}: {
  item: HouseHelperView;
  first: boolean;
  locale: string;
  busy: boolean;
  onOperate: (helperId: HouseHelperId, name: string, operation: HouseHelperOperation) => void;
}) {
  const theme = useTheme();
  const w = houseAutomationsWords(locale).helpers;
  const c = w.controls;
  const { definition: def, state } = item;
  const kindLabel = w.kinds[def.kind];
  const valueText = formatHouseHelperValue(def, state, locale, Date.now());

  const [textDraft, setTextDraft] = useState(state.kind === 'text' ? state.value : '');
  const [dateDraft, setDateDraft] = useState(state.kind === 'datetime' ? (state.value ?? '') : '');
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (state.kind === 'text') setTextDraft(state.value);
  }, [state]);

  useEffect(() => {
    if (state.kind === 'datetime') setDateDraft(state.value ?? '');
  }, [state]);

  const inputStyle = {
    flex: 1,
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.line2,
    backgroundColor: theme.colors.sf,
    color: theme.colors.ink,
    fontSize: 15,
  } as const;

  if (def.kind === 'mode' && state.kind === 'mode') {
    return (
      <Row
        first={first}
        title={def.name}
        line={`${kindLabel} · ${valueText}`}
        action={
          <View style={{ minHeight: 44, justifyContent: 'center' }}>
            <Switch
              style={Platform.OS === 'android' ? { minHeight: 44 } : undefined}
              value={state.on}
              disabled={busy}
              accessibilityRole="switch"
              accessibilityLabel={def.name}
              onValueChange={() => onOperate(def.id, def.name, { op: state.on ? 'mode_off' : 'mode_on' })}
              {...switchColors(theme, state.on)}
            />
          </View>
        }
      />
    );
  }

  if (def.kind === 'number' && state.kind === 'number') {
    const canDec = !busy && state.value > def.min;
    const canInc = !busy && state.value < def.max;
    const canReset = state.value !== def.initial;
    const stepButtonStyle = (enabled: boolean) => ({
      minWidth: 44,
      minHeight: 44,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: theme.colors.line2,
      backgroundColor: theme.colors.sf,
      alignItems: 'center' as const,
      justifyContent: 'center' as const,
      opacity: enabled ? 1 : 0.4,
    });

    return (
      <Row
        first={first}
        title={def.name}
        line={`${kindLabel} · ${interpolate(c.range, { min: def.min, max: def.max })}`}
        below={
          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Touchable
                disabled={!canDec}
                onPress={() => onOperate(def.id, def.name, { op: 'number_decrement' })}
                feedback="wash"
                ringRadius={10}
                accessibilityRole="button"
                accessibilityLabel={interpolate(c.lower, { name: def.name })}
                style={stepButtonStyle(canDec)}
              >
                <Minus size={18} color={theme.colors.ink} strokeWidth={2} />
              </Touchable>
              <Text mono size={14} weight={500} style={{ minWidth: 52, textAlign: 'center' }}>
                {valueText}
              </Text>
              <Touchable
                disabled={!canInc}
                onPress={() => onOperate(def.id, def.name, { op: 'number_increment' })}
                feedback="wash"
                ringRadius={10}
                accessibilityRole="button"
                accessibilityLabel={interpolate(c.higher, { name: def.name })}
                style={stepButtonStyle(canInc)}
              >
                <Plus size={18} color={theme.colors.ink} strokeWidth={2} />
              </Touchable>
            </View>
            {canReset ? (
              <Button
                label={c.reset}
                variant="secondary"
                disabled={busy}
                onPress={() => onOperate(def.id, def.name, { op: 'number_set', value: def.initial })}
              />
            ) : null}
          </View>
        }
      />
    );
  }

  if (def.kind === 'timer' && state.kind === 'timer') {
    return (
      <Row
        first={first}
        title={def.name}
        line={`${kindLabel} · ${valueText}`}
        below={
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {state.status === 'idle' ? (
              <Button
                label={c.start}
                variant="primary"
                disabled={busy}
                onPress={() => onOperate(def.id, def.name, { op: 'timer_start' })}
              />
            ) : null}
            {state.status === 'running' ? (
              <>
                <Button
                  label={c.pause}
                  variant="secondary"
                  disabled={busy}
                  onPress={() => onOperate(def.id, def.name, { op: 'timer_pause' })}
                />
                <Button
                  label={c.cancel}
                  variant="secondary"
                  disabled={busy}
                  onPress={() => onOperate(def.id, def.name, { op: 'timer_cancel' })}
                />
              </>
            ) : null}
            {state.status === 'paused' ? (
              <>
                <Button
                  label={c.resume}
                  variant="primary"
                  disabled={busy}
                  onPress={() => onOperate(def.id, def.name, { op: 'timer_resume' })}
                />
                <Button
                  label={c.cancel}
                  variant="secondary"
                  disabled={busy}
                  onPress={() => onOperate(def.id, def.name, { op: 'timer_cancel' })}
                />
              </>
            ) : null}
          </View>
        }
      />
    );
  }

  if (def.kind === 'select' && state.kind === 'select') {
    return (
      <Row
        first={first}
        title={def.name}
        line={`${kindLabel} · ${valueText}`}
        below={
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            accessibilityRole="radiogroup"
            accessibilityLabel={def.name}
            contentContainerStyle={{ gap: 6 }}
          >
            {def.options.map((opt) => {
              const selected = opt === state.option;
              return (
                <Touchable
                  key={opt}
                  disabled={busy}
                  onPress={() => {
                    if (!selected) onOperate(def.id, def.name, { op: 'select_option', option: opt });
                  }}
                  feedback={selected ? 'fade' : 'wash'}
                  ringRadius={999}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: selected }}
                  accessibilityLabel={opt}
                  style={{
                    minHeight: 44,
                    paddingHorizontal: 14,
                    borderRadius: 999,
                    borderWidth: 1,
                    borderColor: selected ? theme.colors.btn : theme.colors.line2,
                    backgroundColor: selected ? theme.colors.btn : 'transparent',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Text
                    size={14}
                    weight={selected ? 600 : 500}
                    color={selected ? theme.colors.btnfg : theme.colors.ink}
                  >
                    {opt}
                  </Text>
                </Touchable>
              );
            })}
          </ScrollView>
        }
      />
    );
  }

  if (def.kind === 'text' && state.kind === 'text') {
    const dirty = textDraft !== state.value;
    const valid = textDraft.length >= def.minLength && textDraft.length <= def.maxLength;
    return (
      <Row
        first={first}
        title={def.name}
        line={`${kindLabel} · ${valueText}`}
        below={
          <View style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <TextInput
                value={textDraft}
                onChangeText={(next) => {
                  setTextDraft(next);
                  setLocalError(null);
                }}
                maxLength={def.maxLength}
                editable={!busy}
                accessibilityLabel={def.name}
                placeholder={interpolate(c.lengthLimit, { max: def.maxLength })}
                placeholderTextColor={theme.colors.mut}
                style={inputStyle}
              />
              <Button
                label={c.save}
                variant="primary"
                disabled={busy || !dirty}
                onPress={() => {
                  if (!valid) {
                    setLocalError(
                      interpolate(c.invalidTextLength, { min: def.minLength, max: def.maxLength }),
                    );
                    return;
                  }
                  setLocalError(null);
                  onOperate(def.id, def.name, { op: 'text_set', value: textDraft });
                }}
              />
            </View>
            {localError ? (
              <Text size={13} color={theme.colors.bad} accessibilityLiveRegion="polite">
                {localError}
              </Text>
            ) : null}
          </View>
        }
      />
    );
  }

  if (def.kind === 'datetime' && state.kind === 'datetime') {
    const current = state.value ?? '';
    const dirty = dateDraft.trim() !== current;
    const placeholder = def.mode === 'time' ? c.timeHint : def.mode === 'date' ? c.dateHint : c.datetimeHint;
    return (
      <Row
        first={first}
        title={def.name}
        line={`${kindLabel} · ${valueText}`}
        below={
          <View style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <TextInput
                value={dateDraft}
                onChangeText={(next) => {
                  setDateDraft(next);
                  setLocalError(null);
                }}
                editable={!busy}
                autoCapitalize="none"
                autoCorrect={false}
                accessibilityLabel={def.name}
                placeholder={placeholder}
                placeholderTextColor={theme.colors.mut}
                style={inputStyle}
              />
              <Button
                label={c.save}
                variant="primary"
                disabled={busy || !dirty || !dateDraft.trim()}
                onPress={() => {
                  const normalized = normalizeHelperDatetimeInput(def.mode, dateDraft);
                  if (!normalized) {
                    setLocalError(c.invalidDatetime);
                    return;
                  }
                  setLocalError(null);
                  onOperate(def.id, def.name, { op: 'datetime_set', value: normalized });
                }}
              />
            </View>
            {localError ? (
              <Text size={13} color={theme.colors.bad} accessibilityLiveRegion="polite">
                {localError}
              </Text>
            ) : null}
          </View>
        }
      />
    );
  }

  const blockLines = def.kind === 'schedule' ? formatHouseScheduleBlocks(def.blocks, locale) : [];
  return (
    <Row
      first={first}
      title={def.name}
      line={`${kindLabel} · ${valueText}`}
      below={
        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {blockLines.map((line) => (
              <View
                key={line}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 999,
                  borderWidth: 1,
                  borderColor: theme.colors.line,
                  backgroundColor: theme.colors.sf,
                }}
              >
                <Text size={13}>{line}</Text>
              </View>
            ))}
          </View>
          <Text size={12.5} color={theme.colors.mut}>
            {c.scheduleReadOnly}
          </Text>
        </View>
      }
    />
  );
}

/** Helpers list screen on the phone. */
export function HouseHelpersPage({
  burrow,
  onToast,
}: {
  burrow: string;
  onToast: (message: string) => void;
}) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const theme = useTheme();
  const w = houseAutomationsWords(locale).helpers;
  const query = useHouseHelpers(burrow);
  const operate = useHouseHelperOperate(burrow);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleOperate = async (helperId: HouseHelperId, name: string, operation: HouseHelperOperation) => {
    setBusyId(helperId);
    setErrorMsg(null);
    try {
      await operate.mutateAsync({ helperId, operation });
      onToast(interpolate(w.controls.saved, { name }));
    } catch (err) {
      setErrorMsg(houseHelperErrorText(err, locale));
    } finally {
      setBusyId(null);
    }
  };

  const helpers = query.data?.helpers ?? [];

  return (
    <View style={{ gap: 12 }}>
      <Text size={14} color={theme.colors.mut}>
        {w.intro}
      </Text>
      {errorMsg ? (
        <Text size={13.5} color={theme.colors.bad} accessibilityLiveRegion="polite">
          {errorMsg}
        </Text>
      ) : null}
      {query.isPending ? (
        <Text size={14} color={theme.colors.mut}>
          {w.loading}
        </Text>
      ) : query.isError ? (
        <Text size={14} color={theme.colors.bad}>
          {w.failed}
        </Text>
      ) : helpers.length === 0 ? (
        <Text size={14} color={theme.colors.mut}>
          {w.empty}
        </Text>
      ) : (
        <View>
          {helpers.map((item, idx) => (
            <HelperRow
              key={item.definition.id}
              item={item}
              first={idx === 0}
              locale={locale}
              busy={busyId === item.definition.id}
              onOperate={(id, name, op) => void handleOperate(id, name, op)}
            />
          ))}
        </View>
      )}
    </View>
  );
}

/** Named sequences list screen on the phone. */
export function HouseSequencesPage({
  burrow,
  onSelect,
}: {
  burrow: string;
  onSelect: (sequenceId: string) => void;
}) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const theme = useTheme();
  const w = houseAutomationsWords(locale).sequences;
  const query = useHouseSequences(burrow);
  const sequences = query.data?.sequences ?? [];

  return (
    <View style={{ gap: 12 }}>
      <Text size={14} color={theme.colors.mut}>
        {w.intro}
      </Text>
      {query.isPending ? (
        <Text size={14} color={theme.colors.mut}>
          {w.loading}
        </Text>
      ) : query.isError ? (
        <Text size={14} color={theme.colors.bad}>
          {w.failed}
        </Text>
      ) : sequences.length === 0 ? (
        <Text size={14} color={theme.colors.mut}>
          {w.empty}
        </Text>
      ) : (
        <View>
          {sequences.map((seq, idx) => (
            <Row
              key={seq.id}
              first={idx === 0}
              title={seq.name}
              line={`${w.stepCount(seq.steps.length)} · ${w.mode[seq.mode]}`}
              action={
                <Button
                  label={w.view}
                  accessibilityLabel={`${w.view}: ${seq.name}`}
                  variant="secondary"
                  onPress={() => onSelect(seq.id)}
                />
              }
            />
          ))}
        </View>
      )}
    </View>
  );
}

/** Named sequence detail screen on the phone: shows mode and indented plain-words steps. */
export function HouseSequenceDetailPage({ burrow, sequenceId }: { burrow: string; sequenceId: string }) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const theme = useTheme();
  const w = houseAutomationsWords(locale).sequences;
  const seqQuery = useHouseSequences(burrow);
  const helpersQuery = useHouseHelpers(burrow);

  if (seqQuery.isPending) {
    return (
      <Text size={14} color={theme.colors.mut}>
        {w.loading}
      </Text>
    );
  }
  if (seqQuery.isError) {
    return (
      <Text size={14} color={theme.colors.bad}>
        {w.failed}
      </Text>
    );
  }

  const sequences = seqQuery.data?.sequences ?? [];
  const sequence = sequences.find((s) => s.id === sequenceId);
  if (!sequence) {
    return (
      <Text size={14} color={theme.colors.mut}>
        {w.notFound}
      </Text>
    );
  }

  const summary = seqQuery.data?.summaries?.[sequence.id];
  const stepLines = houseSequenceStepLines(sequence, summary, locale, {
    helpers: helpersQuery.data?.helpers,
    sequences,
  });

  return (
    <View style={{ gap: 16 }}>
      <View style={{ gap: 4 }}>
        <Text size={17} weight={700}>
          {sequence.name}
        </Text>
        <Text size={13} color={theme.colors.mut}>
          {`${w.stepCount(sequence.steps.length)} · ${w.mode[sequence.mode]}`}
        </Text>
      </View>
      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{w.stepsHeading}</HouseSectionLabel>
        {stepLines.length === 0 ? (
          <Text size={14} color={theme.colors.mut}>
            {w.noSteps}
          </Text>
        ) : (
          <View style={{ gap: 6 }}>
            {stepLines.map((line, i) => (
              <Text
                // biome-ignore lint/suspicious/noArrayIndexKey: two steps may read the same
                key={`${line.text}-${i}`}
                size={14}
                style={{ marginLeft: Math.min(line.depth, 4) * 16 }}
              >
                {`${line.depth > 0 ? '◦' : '•'} ${line.text}`}
              </Text>
            ))}
          </View>
        )}
      </View>
    </View>
  );
}
