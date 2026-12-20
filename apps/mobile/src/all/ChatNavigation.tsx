import { chatWords } from '@whombat/client';
import { channelGroupWords } from '@whombat/client/unified';
import { lazy, type ReactNode, Suspense, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Keyboard, View } from 'react-native';
import { useIsOwner } from '../data/role';
import { chatPageShape } from '../data/screenShape';
import { useI18n, useMobileT } from '../i18n';
import { useAppNavigation } from '../navigation/hooks';
import { ListToggleContext, useBeside } from '../navigation/panes';
import { useTheme } from '../theme/theme';
import { Menu } from '../ui/icons';
import { focusRowSoon, registerRowFocus } from '../ui/rowFocus';
import { PageInsetContext, useScreenShape } from '../ui/screenShape';
import { Touchable } from '../ui/Touchable';
import { TabTop } from '../ui/topRow';
import type { ChatBox } from './ChatDestination';
import { DrawerContext, useAllData, waitingForPrivateChat } from './dataContext';
import { usePrivateChat } from './privateChat';

// A phone only needs the channel rows and their controls once the person opens the drawer.
const ChannelPanel = lazy(() => import('./ChatNavigationPanel'));

const OPENER = 'chat-channels-opener';

/** The same control in the list and an open channel, including a channel that is no longer available. */
export function ChannelButton() {
  const drawer = useContext(DrawerContext);
  const { t } = useMobileT();
  const { colors, radii } = useTheme();
  const ref = useRef<View>(null);
  useEffect(() => registerRowFocus(OPENER, ref), []);
  if (!drawer?.show) return null;
  return (
    <Touchable
      ref={ref}
      onPress={() => {
        registerRowFocus(OPENER, ref);
        drawer.show?.();
      }}
      accessibilityLabel={t('all.openChannels')}
      accessibilityState={{ expanded: drawer.expanded }}
      feedback="wash"
      ringRadius={radii.pill}
      style={{ minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' }}
    >
      <Menu size={22} color={colors.ink2} strokeWidth={1.75} />
    </Touchable>
  );
}

export function AllChatHeader() {
  const { rawLocale } = useI18n();
  const drawer = useContext(DrawerContext);
  const data = useAllData();
  const words = channelGroupWords(rawLocale);
  const owner = useIsOwner();
  const scope = drawer?.privateBox
    ? words.privateOn(drawer.privateBox)
    : owner || waitingForPrivateChat(data) || data?.groups.groups.some((group) => group.privateRow)
      ? words.allPrivateChats
      : words.channels;
  return (
    <TabTop
      title={chatWords(rawLocale).chat}
      leading={drawer?.show ? <ChannelButton /> : null}
      subtitle={scope}
      lined
    />
  );
}

/** The channel menu sits beside both layers of Chat's list so an open channel never covers the sidebar. */
export function ChatNavigation({
  box,
  channel,
  children,
}: {
  box: ChatBox | null;
  channel: string | null;
  children: ReactNode;
}) {
  const { colors } = useTheme();
  const shape = useScreenShape();
  const sidebar = chatPageShape(shape).content.left - shape.content.left;
  const { device, select } = usePrivateChat();
  const beside = useBeside();
  const hidden = useContext(ListToggleContext)?.hidden;
  const [drawer, setDrawer] = useState<{
    channel: string | null;
    device: string | null;
    beside: typeof beside;
  } | null>(null);
  const close = useCallback(() => setDrawer(null), []);
  const navigation = useAppNavigation();
  useEffect(() => navigation.addListener('blur', close), [navigation, close]);
  const expanded =
    !!drawer &&
    !sidebar &&
    !hidden &&
    drawer.channel === channel &&
    drawer.device === device &&
    drawer.beside === beside;
  useEffect(() => {
    if (drawer && !expanded) close();
  }, [drawer, expanded, close]);
  const show = () => {
    Keyboard.dismiss();
    setDrawer({ channel, device, beside });
  };
  const dismiss = useCallback(() => {
    close();
    focusRowSoon(OPENER, 0);
  }, [close]);
  const panel = (
    <Suspense fallback={null}>
      <ChannelPanel
        box={box}
        dismiss={expanded ? dismiss : null}
        channel={channel}
        device={device}
        selectPrivate={(next) => {
          close();
          select(next);
        }}
        opened={close}
      />
    </Suspense>
  );
  return (
    <DrawerContext.Provider
      value={{ expanded, show: sidebar ? null : show, privateBox: device ? (box?.name ?? null) : null }}
    >
      <View style={{ flex: 1, flexDirection: 'row' }}>
        {sidebar ? (
          <View
            style={{
              width: sidebar,
              backgroundColor: colors.side,
              borderRightWidth: 1,
              borderRightColor: colors.line,
            }}
          >
            {panel}
          </View>
        ) : null}
        <PageInsetContext.Provider value={sidebar}>
          <View style={{ flex: 1, overflow: sidebar ? 'hidden' : 'visible' }}>{children}</View>
        </PageInsetContext.Provider>
      </View>
      {expanded ? panel : null}
    </DrawerContext.Provider>
  );
}
