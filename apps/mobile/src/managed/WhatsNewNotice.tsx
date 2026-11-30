/**
 * The one-time “Whombat updated” notice in the strip under the status bar, under the passkey nudge when that shows
 * too: once per update of this Whombat, one slim line that opens What's new (the web app's page in the in-app browser)
 * with a small close button.
 * The release is kept as seen once the notice is drawn with the app in front; it stays until one of the two is tapped. It reads the status
 * the Settings list already asks for (same query), again whenever the session opens after a drop and every few
 * seconds while an update is being installed; no poll of its own otherwise.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { whatsNewRefetchInterval, whatsNewText } from '@whombat/client/managed';
import type { ApplianceSession } from '@whombat/client/session';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Pressable, View } from 'react-native';
import { useI18n } from '../i18n';
import { secureStore } from '../lib/storage';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { ChevronRight, Sparkles, X } from '../ui/icons';
import { openSignInPage } from './openSignInPage';
import { applianceStatusQuery } from './useApplianceStatus';
import {
  markWhatsNewTold,
  markWhenOnScreen,
  WHATS_NEW_URL,
  watchStatusOnReopen,
  whatsNewWatcher,
} from './whatsNew';

export interface WhatsNewNoticeState {
  see: () => void;
  dismiss: () => void;
  /** The notice is drawn in front of the person: it counts as told. */
  onScreen: () => void;
}

export function useWhatsNewNotice({
  session,
  cacheScope,
  whombat,
  open,
}: {
  session: ApplianceSession;
  cacheScope: string;
  /** The Whombat's own id (its device id): what this phone saw is kept per Whombat. */
  whombat: string;
  /** The session is open: asked before, a failed read would keep the notice away until Settings asks again. */
  open: boolean;
}): WhatsNewNoticeState | null {
  const queryClient = useQueryClient();
  // When the session last opened again: for a short while after, a status without update facts is asked again.
  const backAt = useRef<() => number>(() => 0);
  // While an update is being installed its last update changes when it is done: ask until then.
  const status = useQuery({
    ...applianceStatusQuery({ session, cacheScope }),
    enabled: open,
    refetchInterval: whatsNewRefetchInterval(() => backAt.current()),
  }).data;
  // The box comes back after a drop (an update restarts it): ask again at once, however fresh the last answer.
  useEffect(() => {
    const watch = watchStatusOnReopen(
      session,
      queryClient,
      applianceStatusQuery({ session, cacheScope }).queryKey,
    );
    backAt.current = watch.backAt;
    return watch.stop;
  }, [session, queryClient, cacheScope]);
  const [shown, setShown] = useState<{ whombat: string; release: string } | null>(null);
  // One watcher per Whombat: a refreshed answer doesn't cancel the notice an earlier one is about to show.
  const watcher = useRef<ReturnType<typeof whatsNewWatcher> | null>(null);
  useEffect(() => {
    const watch = whatsNewWatcher(secureStore, whombat, (release) => setShown({ whombat, release }));
    watcher.current = watch;
    return () => {
      watch.stop();
      if (watcher.current === watch) watcher.current = null;
    };
  }, [whombat]);
  // A later read says nothing (the release is kept already): what shows stays until it is tapped.
  useEffect(() => {
    watcher.current?.see(status);
  }, [status]);
  const release = shown?.whombat === whombat ? shown.release : null;
  return useMemo(() => {
    if (!release) return null;
    const close = () => setShown(null);
    return {
      // Drawn in front of the person: told, so it doesn't come back (`WhatsNewNoticeView`).
      onScreen: () => void markWhatsNewTold(secureStore, whombat, release),
      see: () => {
        close();
        void openSignInPage(WHATS_NEW_URL);
      },
      dismiss: close,
    };
  }, [release, whombat]);
}

/**
 * One slim line under the status bar: a spark, “Whombat updated”, “What’s new ›” and a small close button. The whole
 * line opens What's new; the close button only closes it.
 */
export function WhatsNewNoticeView({ notice }: { notice: WhatsNewNoticeState }) {
  const { rawLocale } = useI18n();
  const whatsNewTextHere = whatsNewText(rawLocale);
  const theme = useTheme();
  // Told only once it is drawn with the app in front: not while the app is still loading or in the background.
  const { onScreen } = notice;
  useEffect(() => markWhenOnScreen(AppState, onScreen), [onScreen]);
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        marginTop: 4,
        marginHorizontal: 12,
        flexDirection: 'row',
        alignItems: 'center',
        minHeight: 44,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
        overflow: 'hidden',
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${whatsNewTextHere.notice}. ${whatsNewTextHere.see}`}
        onPress={notice.see}
        style={({ pressed }) => ({
          flex: 1,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          minHeight: 44,
          paddingLeft: 14,
          paddingRight: 6,
          backgroundColor: pressed ? theme.colors.sel : 'transparent',
        })}
      >
        <Sparkles size={16} color={theme.colors.brand} strokeWidth={1.75} />
        <Text
          size={14}
          weight={500}
          lh={1.3}
          color={theme.colors.ink}
          numberOfLines={1}
          style={{ flexShrink: 1 }}
        >
          {whatsNewTextHere.notice}
        </Text>
        <View style={{ flex: 1 }} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
          <Text size={14} weight={500} lh={1.3} color={theme.colors.brand} numberOfLines={1}>
            {whatsNewTextHere.link}
          </Text>
          <ChevronRight size={16} color={theme.colors.brand} strokeWidth={1.75} />
        </View>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={whatsNewTextHere.dismiss}
        hitSlop={4}
        onPress={notice.dismiss}
        style={({ pressed }) => ({
          width: 44,
          height: 44,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: pressed ? theme.colors.sel : 'transparent',
        })}
      >
        <X size={16} color={theme.colors.mut} strokeWidth={1.75} />
      </Pressable>
    </View>
  );
}
