/**
 * Our tabs: along the bottom on an Android phone, or down the side (`SideBar`) where the system keeps its own vertical
 * bar (the iPhone Duo) and on wide windows (docs/app/decisions/iphone-duo.md). An iPhone has iOS's own tab bar instead
 * (`GlassTabs`, native-feel.md), with these badges.
 *
 * The bottom tab bar (mock 4; one-whombat-mobile.md AP-1350, AP-1375; chat-channel.md AP-2450, AP-2452;
 * connections-page.md AP-2550, AP-2552; one-layout-android.md AP-2640; needs-you-list.md NYL-05; automations-tab.md
 * AP-6310, AP-6311): **Chat · Inbox · Automations · Settings** (a speech bubble, an inbox, a lightning bolt, a gear) on
 * `bg`, 24dp icons over 11/500 words (600 on the open tab, `tabBarFit` on the narrowest phones); ink
 * when open, mut otherwise. Automations has no badge: what waits there counts on the Inbox.
 *
 * Badges: the Inbox counts what needs the viewer, the one count (the app icon follows it), Chat what is unread in Chat
 * and Feedback — an `ink` pill with a mono count; the Inbox's `warn`, `bad` only when something isn't working — ringed
 * in the bar's background so it reads over the icon. Settings has a dot in `warn`/`bad` when AI or This Whombat needs
 * the viewer, else in `ok` while a newer app is ready.
 */
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { useQuery } from '@tanstack/react-query';
import { chatRoomsOf } from '@whombat/client';
import { useWhombat } from '@whombat/client/react';
import { api, type ChannelsListResponse, type ChatsListResponse, type HomeOverview } from '@whombat/core';
import * as Notifications from 'expo-notifications';
import { useEffect, useMemo } from 'react';
import { Keyboard, ScrollView, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAllCounts } from '../all/dataContext';
import { useAllOn } from '../all/host';
import { tabsIn } from '../all/model';
import { useBurrowBase } from '../data/BurrowProvider';
import { chatTabCount } from '../data/chatRoom';
import { badgeText, tabBadgeLabel } from '../data/inbox';
import { tabsFor } from '../data/memberApp';
import { needsYouTabBadge } from '../data/needsYou';
import { useRole } from '../data/role';
import { chatTabTotal } from '../data/rooms';
import type { ScreenShape } from '../data/screenShape';
import { tabWords } from '../data/shell';
import { useI18n } from '../i18n';
import { useManaged } from '../managed/context';
import { useElsewhere } from '../push/elsewhereStore';
import { settingsText } from '../settings/list';
import { useSettingsTabDot } from '../settings/useSettingsFacts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Inbox, type LucideIcon, MessageCircle, Settings as SettingsIcon, Zap } from '../ui/icons';
import { tabBarBottomPadding } from '../ui/insets';
import { useScreenShape } from '../ui/screenShape';
import { Touchable } from '../ui/Touchable';
import type { TabParamList } from './routes';
import type { TabBadge } from './systemTabs';
import { tabPressedAgain } from './tabAgain';
import { tabBarFit } from './tabBarFit';

type TabSpec = { name: keyof TabParamList; icon: LucideIcon };

/** The bar's tabs (`data/shell.ts` `TABS`), with their icons. */
const TAB_SPECS: readonly TabSpec[] = [
  { name: 'ChatRoom', icon: MessageCircle },
  { name: 'NeedsYou', icon: Inbox },
  { name: 'Automations', icon: Zap },
  { name: 'Settings', icon: SettingsIcon },
];

/** The tabs the viewer has, with their icons: a member's Chat and Settings (members-channels.md). */
function useTabSpecs(): readonly TabSpec[] {
  const { role } = useRole();
  const all = useAllOn();
  return useMemo(() => {
    const tabs: readonly string[] = tabsIn(all, tabsFor(role));
    return TAB_SPECS.filter((t) => tabs.includes(t.name));
  }, [role, all]);
}

/** What the Needs you badge needs of Home's overview: the bar draws again only when it changes. */
const needsYouBadgeOf = (overview: HomeOverview) => needsYouTabBadge(overview);
/** What the Chat badge needs of the chats list. */
const chatCountOf = (list: ChatsListResponse) => chatTabCount(chatRoomsOf(list.chats));
/** What the Chat badge needs of the channels: their own list, the one Chat's rooms read. */
const channelsOf = (list: ChannelsListResponse) => list.channels;

/**
 * The badges: the same reads as Needs you and Chat (one fetch each, live by `home.changed` and the rooms' messages); iOS's
 * own bar shows them too (`GlassTabs`). Only the counts are taken from them, so a refetch that changes something else
 * in Home doesn't draw the bar again, and the same object comes back until a badge changes. They stay live while a page
 * covers the tabs (TanStack Query's own hook, not a screen's): the app icon's count follows Needs you, plus what the
 * person's other boxes sent.
 */
export function useBadges(): Partial<Record<keyof TabParamList, TabBadge>> {
  const { rawLocale } = useI18n();
  const settingsTextHere = settingsText(rawLocale);

  const { slug } = useBurrowBase();
  const { queries } = useWhombat();
  // A member's Chat counts the channels only; the Inbox and Settings' dot are the owner's (members-channels.md).
  const owner = useRole().role === 'owner';
  const params = { params: { burrow: slug } };
  const needs =
    useQuery({
      ...queries.endpoint(api.home.overview, params),
      retry: false,
      select: needsYouBadgeOf,
      enabled: owner,
    }).data ?? NO_NEEDS;
  const ownChats =
    useQuery({
      ...queries.endpoint(api.chats.list, params),
      retry: false,
      select: chatCountOf,
      enabled: owner,
    }).data ?? 0;
  const channels =
    useQuery({
      ...queries.endpoint(api.channels.list, { params: { burrow: slug }, query: {} }),
      retry: false,
      select: channelsOf,
    }).data ?? null;
  // With All Whombats on, the tabs count every Whombat's: what they show.
  const together = useAllCounts();
  const chatCount = together ? together.chat : chatTabTotal(owner ? 'owner' : 'member', ownChats, channels);
  // The one count (needs-you-list.md NYL-04): amber, red only when something that needs the person isn't working.
  const needsYou = together ? together.inbox.count : needs.count;
  // The app icon counts every box (multi-box.md): the open one's Inbox (All Whombats': every Whombat's), and what the
  // others sent that waits in the shade, homes included.
  const managed = useManaged();
  const elsewhere = useElsewhere(managed?.applianceId ?? null);
  const iconCount = needsYou + (together ? elsewhere.homes : elsewhere.total);
  useEffect(() => {
    Notifications.setBadgeCountAsync(iconCount).catch(() => {});
  }, [iconCount]);
  const settingsDot = useSettingsTabDot();
  const settings = owner ? settingsDot : null;
  const tone = together ? together.inbox.tone : needs.tone;
  return useMemo(
    () => ({
      NeedsYou: {
        count: needsYou,
        dot: false,
        ...(tone === 'bad' || tone === 'warn' ? { tone } : {}),
      },
      ChatRoom: { count: chatCount, dot: false },
      Settings: settings
        ? {
            count: 0,
            dot: true,
            tone: settings,
            spoken: settings === 'ok' ? settingsTextHere.updateReady : settingsTextHere.needsYou,
          }
        : { count: 0, dot: false },
    }),
    [needsYou, tone, chatCount, settings, settingsTextHere.updateReady, settingsTextHere.needsYou],
  );
}

const NO_NEEDS = needsYouTabBadge(undefined);

/**
 * The count (or dot) over a tab's icon, in the tokens' colours: Chat's unread `ink`, the Inbox's `warn`, `bad` only when
 * something isn't working; TalkBack hears it in the tab's label instead. iPhone's bar draws its badges in the unread pill's colours (`GlassTabs`).
 */
function Badge({ badge, under, left = 13 }: { badge: TabBadge | undefined; under: string; left?: number }) {
  const theme = useTheme();
  if (!badge || (badge.count === 0 && !badge.dot)) return null;
  const fill = badge?.tone ? theme.colors[badge.tone] : theme.colors.ink;
  const ring = { borderWidth: 2, borderColor: under, backgroundColor: fill };
  if (badge.count === 0)
    return (
      <View
        importantForAccessibility="no-hide-descendants"
        accessibilityElementsHidden
        style={{ position: 'absolute', top: -2, right: -5, width: 12, height: 12, borderRadius: 6, ...ring }}
      />
    );
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{
        position: 'absolute',
        top: -6,
        left,
        minWidth: 20,
        minHeight: 20,
        paddingHorizontal: 5,
        borderRadius: 999,
        alignItems: 'center',
        justifyContent: 'center',
        ...ring,
      }}
    >
      {/* The badge sits on the tab's icon: it grows a little with large text, not over the tab's word. */}
      <Text size={11} weight={500} mono color={theme.colors.btnfg} maxFontSizeMultiplier={1.3}>
        {badgeText(badge.count)}
      </Text>
    </View>
  );
}

export function TabBar(props: BottomTabBarProps) {
  const shape = useScreenShape();
  // With the tabs down the side a tab's screen runs on to the window's bottom, under the home indicator, and pads
  // its own end (`useBottomRoom`), so nothing opaque cuts the list off there.
  return shape.tabs === 'bottom' ? <BottomBar {...props} /> : null;
}

function BottomBar(props: BottomTabBarProps) {
  return <Bar {...props} badges={useBadges()} />;
}

/**
 * The tabs down one side: in the strip under the clock on the iPhone Duo, where iOS keeps its own buttons, and on the
 * left of a wide window. The bottom bar's icons, badges and words, stacked in the middle of the space below the clock.
 */
export function SideBar({
  shape,
  active,
  onSelect,
}: {
  shape: ScreenShape;
  active: keyof TabParamList;
  onSelect: (tab: keyof TabParamList) => void;
}) {
  const { rawLocale } = useI18n();
  const labels = tabWords(rawLocale);
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const badges = useBadges();
  const specs = useTabSpecs();
  return (
    <View
      style={{
        width: shape.barWidth,
        backgroundColor: theme.colors.bg,
        borderColor: theme.colors.line,
        ...(shape.tabs === 'right' ? { borderLeftWidth: 1 } : { borderRightWidth: 1 }),
      }}
    >
      {/* In a short window (split screen) the tabs scroll, so the last stays in reach; when they fit, nothing moves. */}
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{
          flexGrow: 1,
          paddingTop: shape.barTop + 8,
          paddingBottom: insets.bottom + 8,
          justifyContent: 'center',
        }}
        showsVerticalScrollIndicator={false}
        alwaysBounceVertical={false}
        overScrollMode="never"
        // A tab tapped with the keyboard up switches tabs, not only closes the keyboard.
        keyboardShouldPersistTaps="handled"
      >
        {/* The tab list holds the tabs itself, so TalkBack counts them (“Tab 2 of 5”). */}
        <View accessibilityRole="tablist" style={{ gap: 6 }}>
          {specs.map((tab) => {
            const selected = tab.name === active;
            const color = selected ? theme.colors.ink : theme.colors.mut;
            const Icon = tab.icon;
            const badge = badges[tab.name];
            return (
              <Touchable
                key={tab.name}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                accessibilityLabel={
                  badge?.dot && badge.spoken
                    ? `${labels[tab.name]}, ${badge.spoken}`
                    : tabBadgeLabel(labels[tab.name], badge?.count ?? 0, badge?.dot, rawLocale)
                }
                feedback="fade"
                ringRadius={12}
                onPress={() => onSelect(tab.name)}
                style={{
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 4,
                  minHeight: 60,
                  paddingHorizontal: 2,
                }}
              >
                <View>
                  <Icon size={24} color={color} strokeWidth={selected ? 2 : 1.7} />
                  <Badge badge={badge} under={theme.colors.bg} left={17} />
                </View>
                {/* “Automations” has 72 points; larger text shrinks it to fit instead of cutting it off. */}
                <Text
                  size={11}
                  weight={selected ? 600 : 500}
                  color={color}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.6}
                  maxFontSizeMultiplier={1.6}
                >
                  {labels[tab.name]}
                </Text>
              </Touchable>
            );
          })}
        </View>
      </ScrollView>
    </View>
  );
}

function Bar({
  state,
  navigation,
  badges,
}: BottomTabBarProps & { badges: Partial<Record<keyof TabParamList, TabBadge>> }) {
  const { rawLocale } = useI18n();
  const labels = tabWords(rawLocale);
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const specs = useTabSpecs();
  const fit = tabBarFit(width, specs.length);
  const active = state.routes[state.index]?.name;
  return (
    <View
      accessibilityRole="tablist"
      style={{
        flexDirection: 'row',
        // The Connections mockup's bar (`.ptabs`: 9 10 14 on `bg`), clear of the system's area below (AP-2750).
        paddingTop: 9,
        paddingHorizontal: fit.margin,
        paddingBottom: tabBarBottomPadding(insets.bottom),
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
        backgroundColor: theme.colors.bg,
      }}
    >
      {specs.map((tab) => {
        const selected = tab.name === active;
        const color = selected ? theme.colors.ink : theme.colors.mut;
        const Icon = tab.icon;
        const route = state.routes.find((r) => r.name === tab.name);
        const badge = badges[tab.name];
        return (
          <Touchable
            key={tab.name}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            accessibilityLabel={
              badge?.dot && badge.spoken
                ? `${labels[tab.name]}, ${badge.spoken}`
                : tabBadgeLabel(labels[tab.name], badge?.count ?? 0, badge?.dot, rawLocale)
            }
            feedback="fade"
            ringRadius={12}
            onPress={() => {
              const event = navigation.emit({
                type: 'tabPress',
                target: route?.key ?? '',
                canPreventDefault: true,
              });
              if (selected) tabPressedAgain(tab.name);
              if (selected || event.defaultPrevented) return;
              // The box with the cursor would get it back when its tab shows again: the keyboard goes with the tab.
              Keyboard.dismiss();
              navigation.navigate(tab.name);
            }}
            // 48dp, Android's smallest target (phone-shell-final.md).
            style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 4, minHeight: 48 }}
          >
            <View>
              <Icon size={24} color={color} strokeWidth={selected ? 2 : 1.7} />
              <Badge badge={badge} under={theme.colors.bg} left={17} />
            </View>
            <Text
              size={fit.size}
              weight={selected ? 600 : 500}
              color={color}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.6}
            >
              {labels[tab.name]}
            </Text>
          </Touchable>
        );
      })}
    </View>
  );
}
