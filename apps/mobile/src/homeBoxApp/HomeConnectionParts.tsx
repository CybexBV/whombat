/** The fields, choices and outcomes that connecting something, Weather and routine triggers share on the phone. */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type ConnectionRow,
  type ConnectionsWords,
  connectionDay,
  connectionIdentityText,
  connectionsWords,
  connectionUndoText,
  fillWords,
  fingerprintGroups,
} from '@whombat/client/home-box-app';
import type { LoginFieldsHook } from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, View } from 'react-native';
import { HomeCard, HomeCardHead } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FormField } from '../ui/formField';
import { Check, Eye, EyeOff } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { QuietButton } from './connectorLook';
import { Choices, FieldLabel, SelectField } from './parts';
import { Note } from './setupNote';

export const localInput = {
  autoComplete: 'off',
  importantForAutofill: 'no',
  autoCorrect: false,
  autoCapitalize: 'none',
  spellCheck: false,
} as const;

export function SetupCard({
  title,
  sub,
  right,
  children,
  testID,
}: {
  title: string;
  sub?: string | null | undefined;
  right?: ReactNode;
  children?: ReactNode;
  testID?: string;
}) {
  return (
    <View testID={testID}>
      <HomeCard>
        <HomeCardHead title={title} sub={sub} right={right} />
        {children ? <View style={{ padding: 16, paddingTop: 4, gap: 14 }}>{children}</View> : null}
      </HomeCard>
    </View>
  );
}

export function Quiet({
  children,
  warn = false,
  live = false,
}: {
  children: string;
  warn?: boolean;
  live?: boolean;
}) {
  const theme = useTheme();
  return (
    <Text
      size={13.5}
      lh={1.5}
      color={warn ? theme.colors.warnText : theme.colors.mut}
      {...(live ? { accessibilityLiveRegion: 'polite' as const } : {})}
    >
      {children}
    </Text>
  );
}
export function Plain({ children, bold = false }: { children: string; bold?: boolean }) {
  return (
    <Text size={14.5} lh={1.5} weight={bold ? 600 : 400}>
      {children}
    </Text>
  );
}

/** What Home is doing now. */
export function Working({ children, hint }: { children: string; hint?: string | null }) {
  const theme = useTheme();
  return (
    <View testID="step-busy" style={{ flexDirection: 'row', gap: 12 }}>
      <ActivityIndicator color={theme.colors.brand} />
      <View style={{ flex: 1, gap: 4 }} accessibilityLiveRegion="polite">
        <Plain bold>{children}</Plain>
        {hint ? <Quiet>{hint}</Quiet> : null}
      </View>
    </View>
  );
}

/** One thing on or off: the whole line is the target. */
export function TickRow({
  label,
  hint,
  checked,
  onChange,
  disabled = false,
  bold = false,
  testID,
}: {
  label: string;
  hint?: string | null | undefined;
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  bold?: boolean;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <Touchable
      testID={testID}
      feedback="wash"
      disabled={disabled}
      onPress={() => onChange(!checked)}
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityHint={hint ?? undefined}
      accessibilityState={{ checked, disabled }}
      style={{
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 44,
        paddingVertical: 6,
        opacity: disabled ? 0.45 : 1,
      }}
    >
      <View
        style={{
          width: 22,
          height: 22,
          borderRadius: 6,
          borderWidth: 1.5,
          alignItems: 'center',
          justifyContent: 'center',
          borderColor: checked ? theme.colors.btn : theme.colors.line2,
          backgroundColor: checked ? theme.colors.btn : 'transparent',
        }}
      >
        {checked ? <Check size={15} color={theme.colors.btnfg} strokeWidth={2.5} /> : null}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text size={14.5} lh={1.35} weight={bold ? 600 : 400}>
          {label}
        </Text>
        {hint ? (
          <Text size={13} lh={1.4} color={theme.colors.mut}>
            {hint}
          </Text>
        ) : null}
      </View>
    </Touchable>
  );
}

export function TickList<T extends string>({
  label,
  all,
  names,
  chosen,
  error,
  onChange,
}: {
  label: string;
  error?: string | null | undefined;
  all: readonly T[];
  names: (one: T) => string;
  chosen: readonly T[];
  onChange: (one: T, on: boolean) => void;
}) {
  if (!all.length) return null;
  return (
    <View accessibilityLabel={label}>
      <FieldLabel>{label}</FieldLabel>
      {all.map((one) => (
        <View key={one} style={{ flexDirection: 'row' }}>
          <TickRow label={names(one)} checked={chosen.includes(one)} onChange={(on) => onChange(one, on)} />
        </View>
      ))}
      {error ? (
        <Quiet warn live>
          {error}
        </Quiet>
      ) : null}
    </View>
  );
}

/** A choice that unfolds under its field, as the other forms do it. */
export function Pick<T extends string>({
  label,
  hint,
  value,
  options,
  onChange,
}: {
  label: string;
  hint?: string | null | undefined;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <FieldLabel>{label}</FieldLabel>
      <View style={{ flexDirection: 'row' }}>
        <SelectField
          label={label}
          value={options.find((o) => o.value === value)?.label ?? options[0]?.label ?? ''}
          open={open}
          onPress={() => setOpen(!open)}
        />
      </View>
      {open ? (
        <Choices
          label={label}
          options={options}
          value={value}
          onChange={(next) => {
            setOpen(false);
            onChange(next);
          }}
        />
      ) : null}
      {hint ? <Quiet>{hint}</Quiet> : null}
    </View>
  );
}

/** Options with a line each, all in sight. */
export function Options<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { value: T; label: string; hint?: string | null }[];
  value: T | null;
  onChange: (value: T) => void;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: 8 }} accessibilityRole="radiogroup" accessibilityLabel={label}>
      <FieldLabel>{label}</FieldLabel>
      {options.map((o) => (
        <Touchable
          key={o.value}
          feedback="wash"
          ringRadius={12}
          onPress={() => onChange(o.value)}
          accessibilityRole="radio"
          accessibilityLabel={o.label}
          accessibilityHint={o.hint ?? undefined}
          accessibilityState={{ selected: value === o.value }}
          style={{
            minHeight: 48,
            justifyContent: 'center',
            paddingVertical: 10,
            paddingHorizontal: 14,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: value === o.value ? theme.colors.brand : theme.colors.line2,
          }}
        >
          <Text size={14.5} weight={600}>
            {o.label}
          </Text>
          {o.hint ? (
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {o.hint}
            </Text>
          ) : null}
        </Touchable>
      ))}
    </View>
  );
}

/** Never filled or kept by a password manager, masked, and shown only while the person asks. */
export function SecretInput({
  label,
  hint,
  error,
  login,
  w,
}: {
  label: string;
  hint?: string | null;
  error?: string | null;
  login: LoginFieldsHook;
  w: ConnectionsWords;
}) {
  return (
    <View style={{ gap: 8 }}>
      <FormField
        label={label}
        hint={hint}
        error={error}
        value={login.secret}
        onChangeText={login.setSecret}
        // `secret` masks it; shown, it stays as private for the keyboard and autofill.
        {...(login.shown ? { ...localInput, textContentType: 'none' as const } : { secret: true })}
      />
      <QuietButton
        icon={login.shown ? EyeOff : Eye}
        label={login.shown ? w.login.hide : w.login.show}
        accessibilityLabel={`${login.shown ? w.login.hide : w.login.show} · ${label}`}
        onPress={() => login.show(!login.shown)}
      />
    </View>
  );
}

/** Runs `hide` as soon as the app leaves the front, before the system takes its picture for the app switcher. */
export function useHidden(hide: () => void) {
  const now = useRef(hide);
  now.current = hide;
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') now.current();
    });
    return () => sub.remove();
  }, []);
}

export function AccessNote({
  access,
  w,
}: {
  access: keyof ConnectionsWords['access'] | 'ready';
  w: ConnectionsWords;
}) {
  return access === 'ready' ? null : (
    <Note live testID={`setup-${access}`}>
      {w.access[access]}
    </Note>
  );
}

/** What a change came to: a problem, or saved with Undo while the box still takes it. */
export function ChangeOutcome({
  change,
  problem,
  saved,
  o,
}: {
  change: {
    busy: string | null;
    problem: { is: string } | null;
    saved: { undo: string | null; undoUntil: string | null } | null;
    undone: boolean;
    confirm: () => unknown;
    undo: () => unknown;
  };
  problem: string | null;
  saved: string;
  o: HomeViewOptions;
}) {
  const w = connectionsWords(o.locale);
  if (problem)
    return (
      <View style={{ gap: 10 }}>
        <Note warn live testID="setup-problem">
          {problem}
        </Note>
        {change.problem?.is === 'lost' ? (
          <Button label={w.lostTry} busy={!!change.busy} onPress={() => void change.confirm()} />
        ) : null}
      </View>
    );
  if (!change.saved) return null;
  const until =
    change.saved.undoUntil && !change.undone ? connectionUndoText(change.saved.undoUntil, o) : null;
  return (
    <View style={{ gap: 10 }}>
      <Note live testID="setup-saved">
        {[change.undone ? w.undone : saved, until].filter(Boolean).join(' ')}
      </Note>
      {change.saved.undo && !change.undone ? (
        <Button variant="secondary" label={w.undo} busy={!!change.busy} onPress={() => void change.undo()} />
      ) : null}
    </View>
  );
}

/** Who answered, for the owner to check before a login goes there; old and new under each other when they differ. */
export function Identities({
  sides,
  w,
  o,
}: {
  sides: readonly { key: string; label: string | null; identity: NonNullable<ConnectionRow['identity']> }[];
  w: ConnectionsWords;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  // Two certificates often carry the same name and date: only their fingerprints tell them apart.
  const [shown, show] = useState(sides.length > 1);
  return (
    <>
      {sides.map((side) => (
        <View
          key={side.key}
          style={{ gap: 4, padding: 14, borderRadius: 12, borderWidth: 1, borderColor: theme.colors.line2 }}
        >
          {side.label ? <Quiet>{side.label}</Quiet> : null}
          <Plain bold>{connectionIdentityText(side.identity, w)}</Plain>
          {side.identity.kind === 'certificate' ? (
            <>
              <Quiet>{fillWords(w.identity.until, { date: connectionDay(side.identity.until, o) })}</Quiet>
              {shown ? (
                <Text size={12.5} lh={1.7} mono selectable>
                  {fingerprintGroups(side.identity.fingerprint).join(' ')}
                </Text>
              ) : null}
            </>
          ) : null}
        </View>
      ))}
      {sides.some((x) => x.identity.kind === 'certificate') ? (
        <>
          <QuietButton
            icon={shown ? EyeOff : Eye}
            label={shown ? w.identity.hide : w.identity.show}
            onPress={() => show(!shown)}
          />
          {shown ? <Quiet>{w.identity.compare}</Quiet> : null}
        </>
      ) : null}
    </>
  );
}
