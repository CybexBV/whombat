/**
 * What the routine workshop's phone screens share (Home API 2.21, `rules.workshop`): who sees it, a tick box and a
 * number field at 44 points, the status line VoiceOver hears, and a dry run drawn as the Home box worked it out, with
 * who a message would reach or reached.
 */
import type { HomeRuleNames, HomeViewOptions } from '@whombat/client/home-box';
import {
  type HomeWorkshopContext,
  type HomeWorkshopDryRunView,
  type HomeWorkshopWords,
  homeWorkshopShown,
} from '@whombat/client/home-box-app';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Platform, View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField } from '../../ui/formField';
import { tint } from '../../ui/glanceColors';
import { Bell, Check, Square, SquareCheck, TriangleAlert } from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import type { HomeRulesHere } from './rulesHere';

/* Who sees it ---------------------------------------------------------------------------------------------------- */

export interface WorkshopHere {
  rules: HomeRulesHere;
  /** The Home box and who is in the session, to key a flow by. */
  key: string;
  context: HomeWorkshopContext;
}

/**
 * The workshop for this page, or null: owners and admins in their own open session (the home network or the box's own
 * Link) with a Home box at 2.21 or later. A Whombat's relayed session never shows it.
 */
export function homeWorkshopHere(
  rules: HomeRulesHere | null,
  o: HomeViewOptions,
  names: HomeRuleNames,
): WorkshopHere | null {
  if (!rules?.app.reviewSession) return null;
  const state = rules.scope.state;
  if (state.phase !== 'open') return null;
  const shown = homeWorkshopShown({ may: rules.may, minor: rules.minor, open: true, route: state.route });
  if (!shown) return null;
  // The minor decides what the flows offer (2.32: a template's manual override).
  return {
    rules,
    key: `${rules.scope.box}:${state.you.person}`,
    context: { ...o, names, minor: rules.minor },
  };
}

/** Says a flow's outcome to VoiceOver once; TalkBack hears the live region. */
export function useSpoken(text: string | null) {
  useEffect(() => {
    if (Platform.OS === 'ios' && text) AccessibilityInfo.announceForAccessibility(text);
  }, [text]);
}

/* Small pieces --------------------------------------------------------------------------------------------------- */

/** A tick box as a whole row, 44 points high. */
export function Tick({
  label,
  checked,
  onPress,
  disabled = false,
}: {
  label: string;
  checked: boolean;
  onPress: () => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  const Mark = checked ? SquareCheck : Square;
  return (
    <Touchable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      feedback="wash"
      ringRadius={10}
      onPress={onPress}
      style={{
        minHeight: 44,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 4,
        borderRadius: 10,
        opacity: disabled ? 0.55 : 1,
      }}
    >
      <Mark size={20} strokeWidth={1.75} color={checked ? theme.colors.brand : theme.colors.mut} />
      <Text size={14.5} style={{ flex: 1 }}>
        {label}
      </Text>
    </Touchable>
  );
}

/** A number typed in: what is typed stays while it isn't a number yet (“-”, “2.”); empty is null. */
export function NumberField({
  label,
  value,
  onChange,
  hint,
  editable,
  signed = false,
}: {
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
  hint?: string | null;
  editable: boolean;
  signed?: boolean;
}) {
  const [text, setText] = useState(value === null ? '' : String(value));
  useEffect(() => {
    setText((now) => (Number(now.replace(',', '.')) === value ? now : value === null ? '' : String(value)));
  }, [value]);
  return (
    <FormField
      label={label}
      hint={hint}
      value={text}
      editable={editable}
      keyboardType={signed ? 'numbers-and-punctuation' : 'decimal-pad'}
      onChangeText={(next) => {
        setText(next);
        const n = Number(next.replace(',', '.'));
        onChange(next.trim() === '' || !Number.isFinite(n) ? null : n);
      }}
    />
  );
}

/* A dry run ------------------------------------------------------------------------------------------------------ */

export function DryRunBody({ view, words: w }: { view: HomeWorkshopDryRunView; words: HomeWorkshopWords }) {
  const theme = useTheme();
  const d = w.dryRun;
  const Mark = view.acts ? Check : TriangleAlert;
  return (
    <View style={{ gap: 14 }} testID={`home-workshop-dry-run-${view.would}`}>
      <View
        accessible
        accessibilityLiveRegion="polite"
        style={{
          flexDirection: 'row',
          gap: 10,
          padding: 12,
          borderRadius: 12,
          backgroundColor: tint(view.acts ? theme.colors.ok : theme.colors.warn, 0.09),
        }}
      >
        <Mark size={18} strokeWidth={1.75} color={view.acts ? theme.colors.okText : theme.colors.warnText} />
        <View style={{ flex: 1, gap: 3 }}>
          <Text size={15} weight={600} lh={1.4}>
            {view.headline}
          </Text>
          <Text size={13} lh={1.45} color={theme.colors.mut}>
            {`${view.checked} · ${view.sent}`}
          </Text>
        </View>
      </View>
      {view.triggers.length ? (
        <Group title={d.starts}>
          {view.triggers.map((t) => (
            <Line key={t.key} text={t.text} state={t.when} tone={t.permitted ? null : 'warn'} />
          ))}
        </Group>
      ) : null}
      {view.conditions.length ? (
        <Group title={d.conditions}>
          {view.conditions.map((c) => (
            <Line
              key={c.key}
              text={c.text}
              sub={c.reading}
              state={c.stateText}
              tone={c.state === 'holds' ? 'ok' : c.state === 'fails' ? 'warn' : null}
            />
          ))}
        </Group>
      ) : null}
      <Group title={d.changes}>
        {view.changes.map((ch) => (
          <Line
            key={ch.key}
            text={ch.name}
            sub={`${ch.now} → ${ch.wanted}`}
            state={ch.expectText}
            tone={ch.warn ? 'warn' : null}
          />
        ))}
        {[view.noChanges, view.more, view.mode].map((line) =>
          line ? <Line key={line} text={line} quiet /> : null,
        )}
      </Group>
      {view.messages.length ? (
        <Group title={d.messages}>
          {view.messages.map((m) => (
            <Message key={m.key} title={m.title} urgent={m.urgent ? d.urgent : null} people={m.recipients} />
          ))}
          {view.moreMessages ? <Line text={view.moreMessages} quiet /> : null}
        </Group>
      ) : null}
      {view.waits ? (
        <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
          {view.waits}
        </Text>
      ) : null}
    </View>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 6 }}>
      <Text size={12} weight={600} tracking={0.04} color={theme.colors.mut} accessibilityRole="header">
        {title.toUpperCase()}
      </Text>
      <View style={{ borderWidth: 1, borderColor: theme.colors.line, borderRadius: 12, overflow: 'hidden' }}>
        {children}
      </View>
    </View>
  );
}

function Line({
  text,
  sub,
  state,
  tone = null,
  quiet = false,
}: {
  text: string;
  sub?: string | null;
  state?: string;
  tone?: 'ok' | 'warn' | null;
  quiet?: boolean;
}) {
  const theme = useTheme();
  const color =
    tone === 'ok' ? theme.colors.okText : tone === 'warn' ? theme.colors.warnText : theme.colors.ink2;
  return (
    <View
      accessible
      style={{
        paddingVertical: 10,
        paddingHorizontal: 12,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
        marginTop: -1,
        gap: 2,
      }}
    >
      <Text size={14.5} lh={1.4} color={quiet ? theme.colors.ink2 : theme.colors.ink}>
        {text}
      </Text>
      {sub ? (
        <Text size={13} lh={1.4} color={theme.colors.mut}>
          {sub}
        </Text>
      ) : null}
      {state ? (
        <Text size={13} weight={600} color={color}>
          {state}
        </Text>
      ) : null}
    </View>
  );
}

/** One message and each person it would reach or reached, or why not. */
export function Message({
  title,
  urgent,
  to,
  people,
}: {
  title: string;
  urgent: string | null;
  to?: string;
  people: readonly { key: string; name: string; text: string; ok: boolean }[];
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        paddingVertical: 10,
        paddingHorizontal: 12,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
        marginTop: -1,
        gap: 6,
      }}
    >
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        <Bell size={14} strokeWidth={1.75} color={theme.colors.mut} />
        <Text size={14.5} weight={600}>
          {title}
        </Text>
        {to ? (
          <Text size={12.5} color={theme.colors.mut}>
            {to}
          </Text>
        ) : null}
        {urgent ? (
          <Text size={12} weight={600} color={theme.colors.warnText}>
            {urgent}
          </Text>
        ) : null}
      </View>
      {people.map((p) => (
        <View key={p.key} accessible style={{ paddingLeft: 20, gap: 1 }}>
          <Text size={14} weight={500}>
            {p.name}
          </Text>
          <Text size={13} lh={1.4} color={p.ok ? theme.colors.ink2 : theme.colors.warnText}>
            {p.text}
          </Text>
        </View>
      ))}
    </View>
  );
}
