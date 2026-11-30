/**
 * An update on its way, step by step, at the top of This Whombat → Updates: what it is doing now in plain words, four
 * steps (Download, Prepare, Install, Check), “Whombat is restarting” while the box is away during the install, and
 * “Update installed” with See what’s new once it runs the new version. The steps are the manager's own journal states,
 * read from the status the screen already asks for (`followUpdate` in `@whombat/client/managed`).
 */
import {
  followUpdate,
  type UpdateFollow,
  type UpdateStatus,
  updateProgressView,
  whatsNewText,
} from '@whombat/client/managed';
import type { ApplianceSession } from '@whombat/client/session';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Check } from '../ui/icons';
import { Button } from '../ui/primitives';
import { openSignInPage } from './openSignInPage';
import { WHATS_NEW_URL } from './whatsNew';

/** Whether the box's session is open now. */
function useSessionOpen(session: ApplianceSession): boolean {
  const subscribe = useCallback((change: () => void) => session.onState(change), [session]);
  return useSyncExternalStore(subscribe, () => session.state().status === 'open');
}

/** The update this screen follows, from its latest status and whether the box is reachable now. */
export function useUpdateFollow(
  update: UpdateStatus | null | undefined,
  session: ApplianceSession,
): UpdateFollow | null {
  const open = useSessionOpen(session);
  const [follow, setFollow] = useState<UpdateFollow | null>(() => followUpdate(null, update, open));
  useEffect(() => {
    setFollow((prev) => followUpdate(prev, update, open));
  }, [update, open]);
  return follow;
}

export function UpdateProgressRow({ follow }: { follow: UpdateFollow }) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const view = updateProgressView(follow, rawLocale);
  const news = whatsNewText(rawLocale);
  return (
    <View accessibilityLiveRegion="polite" style={{ paddingVertical: 14, paddingHorizontal: 16, gap: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        {view.done ? (
          <View
            style={{
              width: 20,
              height: 20,
              borderRadius: 10,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: theme.colors.ok,
            }}
          >
            <Check size={13} color={theme.colors.bg} strokeWidth={2.5} />
          </View>
        ) : (
          <ActivityIndicator size="small" color={theme.colors.brand} />
        )}
        <View style={{ flex: 1, gap: 3 }}>
          <Text
            size={15}
            weight={500}
            lh={1.35}
            accessibilityLabel={view.stepLabel ? `${view.title}. ${view.stepLabel}` : view.title}
          >
            {view.title}
          </Text>
          <Text size={13} lh={1.4} color={theme.colors.mut}>
            {view.meta}
          </Text>
        </View>
        {view.done ? (
          <Button label={news.link} variant="secondary" onPress={() => void openSignInPage(WHATS_NEW_URL)} />
        ) : null}
      </View>
      <View
        accessible={false}
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
        style={{ flexDirection: 'row', gap: 6 }}
      >
        {view.steps.map((s) => (
          <View key={s.label} style={{ flex: 1, gap: 6 }}>
            <View
              style={{
                height: 4,
                borderRadius: theme.radii.pill,
                backgroundColor:
                  s.state === 'done'
                    ? theme.colors.ok
                    : s.state === 'at'
                      ? theme.colors.brand
                      : theme.colors.sf2,
              }}
            />
            <Text
              size={11.5}
              lh={1.3}
              weight={s.state === 'at' ? 500 : 400}
              color={s.state === 'todo' ? theme.colors.mut : theme.colors.ink2}
              numberOfLines={1}
            >
              {s.label}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}
