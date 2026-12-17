/**
 * The person's own presence inputs in a Home box's Settings on the phone (Home API 2.30): the router, keypad or tracker
 * the operator bound to them, each counting only after they allow it and only while they share whether they're home.
 * A new input asks yes or no, an allowed one can be stopped at once, and a refused one allowed again. Each change names
 * the list the person saw, so a change made elsewhere since is refused and the list read again. Only the person sees
 * their own; nothing here names a topic, a path or anyone else. Nothing shows when no input is bound to them.
 */
import {
  fillWords,
  type HomePresenceInputAction,
  homeAlertsWords,
  homeAppErrorText,
  homeIncidentAlertsSpoken,
  homePresenceInputsRefusalText,
  homePresenceInputsSavedText,
  homePresenceInputsSetInput,
  homePresenceInputsView,
} from '@whombat/client/home-box-app';
import { useHomePresenceInputs, useHomePresenceInputsSet } from '@whombat/client/home-box-app/react';
import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { Card, ErrorLine } from '../managed/ui';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button } from '../ui/primitives';
import type { HomeBoxHere } from './here';

/** Whether Settings shows presence inputs: a Home box from 2.30. */
export function homePresenceInputsPartShown(here: HomeBoxHere): boolean {
  return homeIncidentAlertsSpoken(here.state.phase === 'open' ? here.state.api : here.version);
}

export function HomePresenceInputsPart({ here }: { here: HomeBoxHere }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const o = useMemo(() => ({ locale: rawLocale }), [rawLocale]);
  const w = useMemo(() => homeAlertsWords(rawLocale).inputs, [rawLocale]);
  const connected = here.state.phase === 'open';
  const shown = homePresenceInputsPartShown(here);
  const read = useHomePresenceInputs(here.app, shown && connected);
  const set = useHomePresenceInputsSet(here.app);
  const [problem, setProblem] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const view = useMemo(() => (read.data ? homePresenceInputsView(read.data, o) : null), [read.data, o]);
  if (!shown || !view || view.rows.length === 0) return null;

  const press = (ref: string, name: string, action: HomePresenceInputAction) => {
    setProblem(null);
    setSaid(null);
    const input = homePresenceInputsSetInput(view.revision, ref, action);
    set.mutate(input, {
      onSuccess: (out) => {
        if (out.status === 'refused') setProblem(homePresenceInputsRefusalText(out.why, o));
        else setSaid(homePresenceInputsSavedText(name, input.consent, o));
      },
      onError: (error) => setProblem(homeAppErrorText(error, o)),
    });
  };

  return (
    <Card label={fillWords(w.title, { home: here.name })}>
      <View style={{ padding: 16, gap: 8 }}>
        <Text size={13} lh={1.4} color={theme.colors.mut}>
          {w.lead}
        </Text>
        {view.notSharing ? (
          <Text size={14} lh={1.45} color={theme.colors.ink2} testID="homebox-presence-inputs-not-sharing">
            {view.notSharing}
          </Text>
        ) : null}
        {!connected ? (
          <Text size={14} lh={1.45} color={theme.colors.ink2} testID="homebox-presence-inputs-offline">
            {fillWords(w.offline, { home: here.name })}
          </Text>
        ) : null}
        <ErrorLine text={problem} />
        {said ? (
          <Text size={14} lh={1.45} color={theme.colors.ink2} accessibilityLiveRegion="polite">
            {said}
          </Text>
        ) : null}
      </View>
      {view.rows.map((row) => (
        <View
          key={row.ref}
          style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, padding: 16, gap: 8 }}
          testID={`homebox-presence-input-${row.consent}`}
        >
          <Text size={15} weight={600} lh={1.35}>
            {row.name}
          </Text>
          <Text size={13} lh={1.4} color={theme.colors.mut}>
            {row.about}
          </Text>
          <Text size={14} lh={1.4} color={theme.colors.ink2}>
            {row.line}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            {row.actions.map((a) => (
              <Button
                key={a.action}
                label={a.label}
                accessibilityLabel={a.ariaLabel}
                variant={a.action === 'allow' ? 'primary' : 'secondary'}
                disabled={a.disabled || !connected || set.isPending}
                onPress={() => press(row.ref, row.name, a.action)}
              />
            ))}
          </View>
        </View>
      ))}
    </Card>
  );
}
