/**
 * The owner's switch for the Home box's own Link, in its Settings on the phone (docs/decisions/home.md): on, the Home
 * box connects to Whombat's relay itself and gets its own address, where the person's apps and their Whombats elsewhere
 * reach it. The phone keeps what the Home box says of it, so it opens the next session straight there when it isn't
 * home and no Whombat carries one.
 */
import { homeAppErrorText, homeOwnLinkView, ownHomeBoxWithLink } from '@whombat/client/home-box-app';
import { useHomeOwnLink, useHomeOwnLinkSet } from '@whombat/client/home-box-app/react';
import { useEffect, useState } from 'react';
import { Switch, View } from 'react-native';
import { useI18n } from '../i18n';
import { ErrorLine } from '../managed/ui';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { switchColors } from '../ui/switchColors';
import { useHomeDevice } from './device';
import type { HomeBoxHere } from './here';

export function OwnLinkPart({ here, first = false }: { here: HomeBoxHere; first?: boolean }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const device = useHomeDevice();
  const read = useHomeOwnLink(here.app, here.state.phase === 'open');
  const set = useHomeOwnLinkSet(here.app);
  const [problem, setProblem] = useState<string | null>(null);
  const view = homeOwnLinkView(read.data, rawLocale);
  const own = device?.own ?? null;
  const { box, entry } = here;
  const data = read.data;
  useEffect(() => {
    // The Home box as the phone's list has it (from its own record or a Whombat that links it).
    if (!own || !data || !entry) return;
    const next = ownHomeBoxWithLink(own.list().find((b) => b.box === box) ?? null, entry, data);
    if (next) own.put(next);
  }, [own, box, entry, data]);
  // While the change goes, the switch stands where it was put.
  const on = set.isPending && set.variables ? set.variables.on : view.on;
  const change = (next: boolean) => {
    setProblem(null);
    set.mutate({ on: next }, { onError: (e) => setProblem(homeAppErrorText(e, { locale: rawLocale })) });
  };
  return (
    <View
      testID="homebox-own-link"
      style={{
        paddingHorizontal: 16,
        paddingVertical: 13,
        gap: 4,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <Text size={14} weight={600} accessibilityRole="header">
        {view.label}
      </Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ flex: 1, gap: 2 }} accessibilityLiveRegion="polite">
          <Text size={14} lh={1.5} color={theme.colors.ink2}>
            <Text size={14} lh={1.5} weight={600} color={theme.colors.ink}>
              {view.lead}
            </Text>
            {` ${view.text}`}
          </Text>
          {view.note ? (
            <Text size={13} lh={1.4} color={theme.colors.mut} testID="homebox-own-link-state">
              {view.note}
            </Text>
          ) : null}
          {view.finish ? (
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {view.finish}
            </Text>
          ) : null}
        </View>
        <Switch
          value={on}
          onValueChange={change}
          disabled={!read.data || set.isPending}
          accessibilityLabel={view.label}
          accessibilityRole="switch"
          {...switchColors(theme, on)}
          style={{ minHeight: 44 }}
        />
      </View>
      <ErrorLine text={problem} />
    </View>
  );
}
