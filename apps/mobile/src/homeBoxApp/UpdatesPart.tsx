/**
 * A Home box's updates in its Settings on the phone (docs/decisions/home.md HOM-109): how they stand and which channel
 * they come from, Production or Beta. The owner chooses the channel, as This Whombat's own “Updates from” offers it;
 * an admin reads which it is. Moving to Production never installs an older version.
 */
import {
  homeBoxChannelChoice,
  homeBoxSettingsRows,
  homeBoxWords,
  homeMaintenanceSpoken,
  homeUpdateChannelSpoken,
} from '@whombat/client/home-box';
import { useHomeBoxSettings } from '@whombat/client/home-box/react';
import { homeAppErrorText } from '@whombat/client/home-box-app';
import { useHomeInternetUpdates, useHomeUpdatesChannelSet } from '@whombat/client/home-box-app/react';
import { useState } from 'react';
import { Switch, View } from 'react-native';
import { useI18n } from '../i18n';
import { Card, ErrorLine } from '../managed/ui';
import { showNotice } from '../screens/feedback';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Segmented } from '../ui/Segmented';
import { switchColors } from '../ui/switchColors';
import type { HomeBoxHere } from './here';

export function UpdatesPart({ here }: { here: HomeBoxHere }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const open = here.state.phase === 'open';
  // The Home box's own settings are an admin's: a member never asks for them.
  const settings = useHomeBoxSettings(here.api, here.powers.setUp && open);
  const set = useHomeUpdatesChannelSet(here.app);
  const maintenance =
    here.powers.decide && here.state.phase === 'open' && homeMaintenanceSpoken(here.state.api);
  const internet = useHomeInternetUpdates(here.app, maintenance);
  const on = internet.read.data?.on ?? false;
  const [problem, setProblem] = useState<string | null>(null);
  if (!here.powers.setUp || !settings.data) return null;
  const words = homeBoxWords(rawLocale).box;
  const rows = homeBoxSettingsRows(settings.data, { locale: rawLocale });
  const choice = homeBoxChannelChoice({ locale: rawLocale });
  const choose = here.powers.decide && here.state.phase === 'open' && homeUpdateChannelSpoken(here.state.api);
  // While the change goes, the choice stands where it was put.
  const channel = set.isPending && set.variables ? set.variables.channel : rows.channel;
  const change = (next: 'stable' | 'beta') => {
    if (next === rows.channel) return;
    setProblem(null);
    set.mutate(
      { channel: next },
      {
        onSuccess: (u) => showNotice(choice.switched(u.channel)),
        onError: (e) => setProblem(homeAppErrorText(e, { locale: rawLocale })),
      },
    );
  };
  return (
    <Card label={words.updates}>
      <View testID="homebox-updates" style={{ padding: 16, gap: 10 }} accessibilityLiveRegion="polite">
        <Text size={14} lh={1.5} color={theme.colors.ink2}>
          {choose ? rows.updatesState : rows.updates}
        </Text>
        {choose ? (
          <>
            <Segmented
              label={choice.label}
              disabled={set.isPending}
              value={channel}
              onChange={change}
              options={choice.options}
            />
            <Text size={13} lh={1.4} color={theme.colors.mut} testID="homebox-channel-note">
              {choice.note}
            </Text>
            <ErrorLine text={problem} />
          </>
        ) : null}
        {maintenance && (internet.read.data?.available || internet.read.isError) ? (
          <View style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <View style={{ flex: 1, gap: 4 }}>
                <Text size={14} lh={1.5}>
                  {words.internetUpdates}
                </Text>
                <Text size={13} lh={1.4} color={theme.colors.mut}>
                  {words.internetNote}
                </Text>
              </View>
              <Switch
                value={on}
                onValueChange={(next) => internet.set.mutate({ on: next })}
                disabled={
                  !internet.read.data?.available || internet.set.isPending || internet.read.isFetching
                }
                testID="homebox-internet-updates"
                accessibilityLabel={words.internetUpdates}
                accessibilityRole="switch"
                {...switchColors(theme, on)}
                style={{ minHeight: 44 }}
              />
            </View>
            <ErrorLine text={internet.set.isError || internet.read.isError ? words.channelFailed : null} />
          </View>
        ) : null}
      </View>
    </Card>
  );
}
