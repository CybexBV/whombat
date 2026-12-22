/** A connector choice belongs to this visit and this open session. Only the picker has an address. */
import { StackActions, useIsFocused, usePreventRemove } from '@react-navigation/native';
import type { HomeViewOptions } from '@whombat/client/home-box';
import { useHomeDevices, useHomeOverview } from '@whombat/client/home-box/react';
import {
  addressMovedTo,
  type ConnectorDirectoryAction,
  type ConnectorDirectoryFamily,
  connectionScreens,
  connectorDirectoryWords,
  connectorMove,
  homeChannelsWords,
  homeDeviceSetupWords,
  type KnxButtonStart,
  knxSetupWords,
} from '@whombat/client/home-box-app';
import {
  type ConnectorDirectory,
  useConnectorDirectory,
  useConnectorInventory,
  useConnectorManage,
  useHomeTeaching,
} from '@whombat/client/home-box-app/react';
import { useEffect, useRef, useState } from 'react';
import { AppState, View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { useForeground } from '../lib/useForeground';
import { useAppNavigation } from '../navigation/appNavigation';
import { AddDeviceFlow, type AddFlow } from '../screens/homeBox/HomeAddDevice';
import { HomeDiscoverySheet, ManualAddPanel, ReviewDiscovery } from '../screens/homeBox/HomeDiscoverySheet';
import { HomeTeachingPanel } from '../screens/homeBox/HomeTeaching';
import { HomeCard } from '../screens/homeBox/parts';
import { SettingsPage } from '../settings/SettingsPageFrame';
import { useSettingsScroll } from '../settings/settingsScroll';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button } from '../ui/primitives';
import { HomeConnectionLine } from './ConnectionLine';
import { HomeConnection, HomeConnectionsAttention } from './HomeConnection';
import { type ConnectionNext, HomeConnectionGuide } from './HomeConnectionGuide';
import { HomeConnectorAddress } from './HomeConnectorAddress';
import { HomeConnectorInventory } from './HomeConnectorInventory';
import { ConnectorDetail, ConnectorPicker, type DirectoryControls } from './HomeConnectorList';
import { HomeConnectorManage } from './HomeConnectorManage';
import { HomeConnectorSources } from './HomeConnectorSources';
import { HomeHueGuide } from './HomeHueGuide';
import { HomeKnxSetup } from './HomeKnxSetup';
import type { HomeBoxHere } from './here';
import { PushSetup } from './PushSetupParts';

type Action = ConnectorDirectoryAction;
type Family = ConnectorDirectoryFamily;
type Form =
  | { action: Extract<Action, { kind: 'hue' | 'resume' }>; family: Family }
  | {
      action: Extract<
        Action,
        { kind: 'knx' | 'discovery' | 'sources' | 'device' | 'push' | 'connection' | 'address' }
      >;
      family?: never;
    };

type Props = {
  here: HomeBoxHere;
  back: string;
  addHomeDevice?: boolean | undefined;
  addHomeMedia?: boolean | undefined;
  /** A wall button Home heard but doesn't know: KNX setup opens on its form. */
  addKnxButton?: KnxButtonStart | undefined;
};

export function HomeConnectorDirectory({ here, back, addHomeDevice, addHomeMedia, addKnxButton }: Props) {
  // Once the person leaves that form it stays closed, also when this screen comes back into view.
  const [button, setButton] = useState(addKnxButton);
  const focused = useIsFocused();
  const { rawLocale } = useI18n();
  const w = connectorDirectoryWords(rawLocale);
  const theme = useTheme();
  const d = useConnectorDirectory(focused ? here : null, rawLocale);
  const session = here.connection.session();
  // A new connection can already have a warm query when a screen is retained. Reset synchronously, including
  // on a change of person or role within a session. No key contains a person, address or equipment identifier.
  const { state, connection, role, box } = here;
  const [visit, setVisit] = useState({
    session,
    state,
    connection,
    role,
    box,
    key: 0,
    detail: null as string | null,
  });
  if (
    visit.session !== session ||
    visit.state !== state ||
    visit.connection !== connection ||
    visit.role !== role ||
    visit.box !== box
  ) {
    setVisit({ session, state, connection, role, box, key: visit.key + 1, detail: null });
  }
  if (!focused) return null;
  if (d.access === 'ready' && here.state.phase === 'open' && here.powers.setUp)
    return (
      <DirectoryVisit
        key={visit.key}
        addHomeDevice={addHomeDevice}
        addHomeMedia={addHomeMedia}
        addKnxButton={button}
        buttonDone={() => setButton(undefined)}
        here={here}
        back={back}
        d={d}
        detail={visit.detail}
        setDetail={(detail) =>
          setVisit((current) => (current.key === visit.key ? { ...current, detail } : current))
        }
      />
    );
  return (
    <SettingsPage title={w.title} back={back}>
      <HomeConnectionLine here={here} />
      <Text accessibilityLiveRegion="polite" size={15} lh={1.45} color={theme.colors.ink2}>
        {d.access === 'ready' ? w.access.forbidden : w.access[d.access]}
      </Text>
      {d.access === 'failed' ? <Button label={w.refresh} onPress={d.refresh} /> : null}
    </SettingsPage>
  );
}

// Keep only the family page when a device opens above Settings. Reviews never survive a blur.
function DirectoryVisit({
  addHomeDevice,
  addHomeMedia,
  addKnxButton,
  buttonDone,
  here,
  back,
  d,
  detail,
  setDetail,
}: Props & {
  buttonDone: () => void;
  d: ConnectorDirectory;
  detail: string | null;
  setDetail: (detail: string | null) => void;
}) {
  const { rawLocale: locale } = useI18n();
  const { t } = useMobileT();
  const w = connectorDirectoryWords(locale);
  const navigation = useAppNavigation();
  const scroll = useSettingsScroll();
  const inventory = useConnectorInventory(here, d, locale, addHomeDevice);
  const { setCategory } = d;
  const media = useRef(addHomeMedia);
  useEffect(() => {
    if (media.current) setCategory('media');
    media.current = false;
  }, [setCategory]);
  const family = d.families.find((f) => f.id === detail);
  const [form, setForm] = useState<Form | null>(
    addKnxButton ? { action: { kind: 'knx', discovery: null, label: w.action.knx } } : null,
  );
  const [choice, setChoice] = useState(0);
  // Only the two neutral lists can open another review. Returning to them must never restore form fields.
  const [origin, setOrigin] = useState<Extract<Action, { kind: 'discovery' | 'sources' }> | null>(null);
  const filter = useRef<Pick<ConnectorDirectory, 'query' | 'category'> | null>(null);
  // Legacy Hue only pairs. The guide knows when pairing has ended and room review can stay open.
  const foreground = useForeground();
  const pairing = form?.action.kind === 'device' && form.action.maker === 'hue';
  useEffect(() => {
    if (!foreground && pairing) {
      setForm(origin ? { action: origin } : null);
      setOrigin(null);
      d.refresh();
    }
  }, [foreground, pairing, origin, d]);
  const manager = useConnectorManage(here, locale);
  const teaching = useHomeTeaching(here.app, here.state, locale, true);
  const panel = manager?.panel;
  const lesson = teaching?.panel;
  const action = form?.action;
  const o = { locale };
  const restore = useRef(0);
  const jump = useRef<'found' | 'back' | null>(null);
  const key = panel ? 'manage' : lesson ? 'teaching' : (action?.kind ?? (family ? 'family' : inventory.page));
  const reviewing = !!(panel || lesson);
  const wasReviewing = useRef(false);
  useEffect(() => {
    if (wasReviewing.current && !reviewing) d.refresh();
    wasReviewing.current = reviewing;
  }, [reviewing, d]);

  const openDevice = (device: string) =>
    navigation.dispatch(
      StackActions.push('HomeDevice', {
        homeBox: here.box,
        device,
        back: w.title,
      }),
    );
  const devices = () =>
    navigation.navigate({ name: 'HomeBox', params: { box: here.box, tab: 'devices' }, merge: true });
  const settings = () =>
    navigation.dispatch(
      StackActions.push('HomeBoxSettings', {
        box: here.box,
        section: 'connections',
        back: w.title,
      }),
    );
  const close = () => {
    buttonDone();
    setForm(origin ? { action: origin } : null);
    setOrigin(null);
    if (!origin && filter.current) {
      d.setQuery(filter.current.query);
      d.setCategory(filter.current.category);
      filter.current = null;
    }
    d.refresh();
  };
  // Native swipe, Android Back and the Settings back bar all leave one local review at a time.
  const inside = !!(inventory.inspected || inventory.group || (inventory.adding && !addHomeDevice));
  usePreventRemove(!!(panel || lesson || form || family || inside), ({ data }) => {
    if (data.action.type !== 'GO_BACK' && data.action.type !== 'POP') {
      navigation.dispatch(data.action);
    } else if (panel) manager.close();
    else if (lesson && teaching) {
      if (!teaching.busy && !teaching.close.disabled) (teaching.exit ?? teaching.close).run();
    } else if (form) close();
    else if (!family && inside) inventory.back();
    else {
      jump.current = 'back';
      setDetail(null);
    }
  });

  function available(next: Action) {
    switch (next.kind) {
      case 'hue':
      case 'resume':
        return d.families.some((family) => family.maker === 'hue');
      case 'install':
      case 'manage':
        return !!manager;
      case 'learning':
      case 'teach':
        return !!teaching;
      default:
        return true;
    }
  }
  const tools =
    (action?.kind === 'discovery' && !action.maker && !action.item) ||
    (action?.kind === 'sources' && !action.maker)
      ? action
      : null;
  function choose(next: Action, source?: Family) {
    if (!available(next) || panel || lesson || here.connection.state() !== here.state) return;
    switch (next.kind) {
      case 'hue':
      case 'resume':
        // Hold the exact choice. The first successful guide read may remove this discovery from the directory.
        if (source && AppState.currentState === 'active') {
          setChoice((n) => n + 1);
          setOrigin(tools);
          setForm({ action: next, family: source });
        }
        return;
      case 'knx':
      case 'discovery':
      case 'device':
      case 'sources':
      case 'push':
      case 'connection':
      case 'address':
        if (next.kind === 'address') setChoice((n) => n + 1);
        if (next.kind === 'discovery' && !next.item && !next.maker) {
          // The advanced list includes unmatched and signed devices even after a narrow search.
          filter.current = { query: d.query, category: d.category };
          d.setQuery('');
          d.setCategory('all');
        }
        setOrigin(tools);
        setForm({ action: next });
        return;
      case 'install':
        manager?.install(next.item);
        return;
      case 'manage':
        void manager?.manage(next.connector);
        return;
      case 'link':
        settings();
        return;
      case 'teach':
        teaching?.ask(next.item);
        return;
      case 'learning':
        teaching?.settings.run();
        return;
      case 'found':
        inventory.add();
        jump.current = 'found';
        setDetail(null);
        setForm(null);
        d.setQuery('');
        d.setCategory('all');
        return;
    }
  }
  const controls: DirectoryControls = {
    d,
    w,
    o,
    available,
    choose,
    openDevice,
    devices,
    show: (f) => {
      restore.current = scroll.y.current;
      setDetail(f.id);
    },
  };
  const advanced = tools?.kind === 'discovery';
  const title =
    panel || lesson
      ? w.title
      : action?.kind === 'knx'
        ? knxSetupWords(locale).title
        : action?.kind === 'discovery'
          ? advanced
            ? w.title
            : action.label
          : action?.kind === 'device'
            ? homeDeviceSetupWords(locale)[action.maker].title
            : action?.kind === 'address'
              ? action.target.title
              : action?.kind === 'push' || action?.kind === 'connection' || action?.kind === 'sources'
                ? action.label
                : (form?.family?.title ??
                  family?.title ??
                  (inventory.adding ? w.inventory.addConnector : null) ??
                  inventory.inspected?.name ??
                  inventory.group?.title ??
                  w.title);
  const parent =
    (reviewing ? tools?.label : origin?.label) ??
    (reviewing || action
      ? (family?.title ?? w.title)
      : family || inventory.inspected
        ? (inventory.group?.title ?? w.title)
        : inside
          ? w.title
          : back);
  const picker = !family && !form && !reviewing;
  return (
    <SettingsPage
      key={key}
      title={title}
      back={parent}
      scroll={scroll}
      {...(picker
        ? { onRefresh: inventory.active ? inventory.refresh : d.refresh, refreshing: d.refreshing }
        : {})}
    >
      <HomeConnectionLine here={here} />
      {!inside && !family && !form && !reviewing ? (
        <HomeConnectionsAttention here={here} summary={d.connections ?? null} o={o} />
      ) : null}
      {panel && manager ? (
        <HomeConnectorManage
          manager={manager}
          learning={teaching ? () => teaching.settings.run() : null}
          settings={settings}
          openDevice={openDevice}
        />
      ) : lesson && teaching ? (
        <HomeTeachingPanel
          key={`${lesson.kind}-${lesson.key}`}
          here={here}
          teaching={teaching}
          panel={lesson}
        />
      ) : (action?.kind === 'hue' || action?.kind === 'resume') && form?.family ? (
        <HomeHueGuide key={choice} here={here} action={action} family={form.family} close={close} />
      ) : action?.kind === 'knx' ? (
        <HomeKnxSetup
          here={here}
          discovery={action.discovery}
          openDevice={openDevice}
          button={addKnxButton}
          toTop={() => scroll.view.current?.scrollTo({ y: 0, animated: false })}
        />
      ) : action?.kind === 'device' ? (
        <DeviceSetup here={here} action={action} o={o} close={close} />
      ) : action?.kind === 'sources' ? (
        <HomeConnectorSources here={here} maker={action.maker} close={close} />
      ) : action?.kind === 'connection' ? (
        <Connect key={choice} here={here} d={d} action={action} o={o} close={close} choose={choose} />
      ) : action?.kind === 'address' ? (
        <Address
          key={choice}
          here={here}
          d={d}
          action={action}
          o={o}
          close={close}
          choose={choose}
          openDevice={openDevice}
          settings={settings}
          manager={manager}
        />
      ) : action?.kind === 'push' ? (
        <PushSetup ctx={{ here, o, cw: homeChannelsWords(locale) }} family={action.family} />
      ) : action?.kind === 'discovery' && action.item ? (
        <ReviewDiscovery here={here} item={action.item} o={o} onAdded={close} />
      ) : action?.kind === 'discovery' && action.maker ? (
        <HomeCard>
          <ManualAddPanel here={here} locale={locale} only={action.maker} onAdded={close} />
        </HomeCard>
      ) : advanced ? (
        <HomeDiscoverySheet
          visible
          here={here}
          o={o}
          onClose={close}
          directory={controls}
          teaching={teaching}
          onBringIn={() =>
            navigation.dispatch(StackActions.push('HomeBoxMigrate', { box: here.box, back: w.title }))
          }
          {...(d.families.some((f) => f.actions.some((a) => a.kind === 'push')) ||
          d.shortcuts.some((a) => a.kind === 'push')
            ? {
                onPush: () =>
                  navigation.dispatch(
                    StackActions.push('HomeBoxChannels', { box: here.box, push: true, back: w.title }),
                  ),
              }
            : {})}
        />
      ) : family ? (
        <ConnectorDetail controls={controls} family={family} />
      ) : inventory.active ? (
        <HomeConnectorInventory here={here} controls={controls} inventory={inventory} />
      ) : (
        <ConnectorPicker
          controls={controls}
          restore={(y) => {
            if (!jump.current) return false;
            const found = jump.current === 'found';
            scroll.y.current = found ? y : restore.current;
            scroll.view.current?.scrollTo({ y: scroll.y.current, animated: false });
            jump.current = null;
            return found;
          }}
          current={teaching?.current ?? null}
          learningHint={teaching?.hint}
          learningBusy={!!(teaching?.busy || teaching?.settings.disabled)}
          tools={t('homeSettings.connectorTools')}
        />
      )}
    </SettingsPage>
  );
}

/** A new connection opens its guide, a saved one its page. Both go on to where people use it. */
function Connect({
  here,
  d,
  action,
  o,
  close,
  choose,
}: {
  here: HomeBoxHere;
  d: ConnectorDirectory;
  action: Extract<Action, { kind: 'connection' }>;
  o: HomeViewOptions;
  close: () => void;
  choose: (next: Action) => void;
}) {
  const navigation = useAppNavigation();
  const { family, target } = action;
  const overview = useHomeOverview(here.api);
  const devices = useHomeDevices(here.api, { limit: 200 }, family === 'home_screen');
  const choices = {
    rooms: (overview.data?.floors ?? []).flatMap((f) => f.rooms.map((r) => ({ id: r.id, name: r.name }))),
    screens: connectionScreens(devices.data?.rows ?? []),
    brokers: d.connections?.connections.filter((c) => c.family === 'mqtt') ?? [],
  };
  const tab = (tab?: string) =>
    navigation.navigate({ name: 'HomeBox', params: { box: here.box, ...(tab && { tab }) }, merge: true });
  const next: ConnectionNext = {
    access: (camera) =>
      navigation.dispatch(
        StackActions.push('HomeBoxSettings', {
          box: here.box,
          section: 'security',
          back: action.label,
          ...(camera && { cameraAccess: camera }),
        }),
      ),
    routine: () => tab('automations'),
    player: () => tab(),
    devices: (push) => choose({ kind: 'push', family: push, label: action.label }),
    broker: () => choose({ kind: 'connection', family: 'mqtt', target: null, label: action.label }),
  };
  if (target && 'connection' in target)
    return (
      <HomeConnection
        here={here}
        connection={target.connection}
        choices={choices}
        next={next}
        o={o}
        close={close}
      />
    );
  return (
    <HomeConnectionGuide
      here={here}
      family={family}
      start={{ kind: 'add', ...(target && { address: target.address }) }}
      choices={choices}
      next={next}
      o={o}
      close={close}
    />
  );
}

/** A device by its address. Every way on closes this form first, or opens another one in its place. */
function Address({
  here,
  d,
  action,
  o,
  close,
  choose,
  openDevice,
  settings,
  manager,
}: {
  here: HomeBoxHere;
  d: ConnectorDirectory;
  action: Extract<Action, { kind: 'address' }>;
  o: HomeViewOptions;
  close: () => void;
  choose: (next: Action) => void;
  openDevice: (device: string) => void;
  settings: () => void;
  manager: ReturnType<typeof useConnectorManage>;
}) {
  const overview = useHomeOverview(here.api);
  const rooms = (overview.data?.floors ?? []).flatMap((f) =>
    f.rooms.map((r) => ({ id: r.id, name: r.name })),
  );
  return (
    <HomeConnectorAddress
      here={here}
      target={action.target}
      where={action.where}
      rooms={rooms}
      o={o}
      close={close}
      next={{
        openDevice,
        settings,
        actions: (connector) => {
          close();
          void manager?.manage(connector);
        },
        move: (device) => {
          const known = connectorMove(d.families, device, o.locale)?.action;
          const own = known?.target.device;
          return known && own ? (typed) => choose({ ...known, where: addressMovedTo(typed, own.at) }) : null;
        },
        setup: (setup, name, where) => {
          close();
          manager?.resume(setup, name, () => choose({ ...action, where }));
        },
      }}
    />
  );
}

function DeviceSetup({
  here,
  action,
  o,
  close,
}: {
  here: HomeBoxHere;
  action: Extract<Action, { kind: 'device' }>;
  o: HomeViewOptions;
  close: () => void;
}) {
  const { item, maker } = action;
  const flow: AddFlow =
    maker === 'hue'
      ? {
          kind: maker,
          ...(item ? { address: item.address } : {}),
          ...(item?.hardwareId && /^[A-Fa-f0-9]{12,16}$/.test(item.hardwareId)
            ? { bridgeId: item.hardwareId }
            : {}),
        }
      : { kind: maker };
  return (
    <View style={{ gap: 12 }}>
      {item ? <Text size={14}>{[item.name, item.address].filter(Boolean).join(' · ')}</Text> : null}
      <AddDeviceFlow embedded here={here} o={o} flow={flow} onBack={close} />
    </View>
  );
}
