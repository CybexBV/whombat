/**
 * Connecting devices on the phone: what is connected, Add a device, a connector's page, and each setup in that page. It
 * holds where the person is and nothing they typed. A choice belongs to this visit and this open session. When the same
 * person's session comes back after the app was away, they are on the same connector again, and a setup by address or
 * login starts with the address it had. A login is never kept.
 */
import { StackActions, useIsFocused, usePreventRemove } from '@react-navigation/native';
import {
  type ConnectorDirectoryAction as Action,
  connectorAdd,
  connectorDirectoryWords,
  connectorPage,
  connectorPageWords,
  type ConnectorDirectoryFamily as Family,
  type KnxButtonStart,
} from '@whombat/client/home-box-app';
import {
  type ConnectorDirectory,
  useConnectorDirectory,
  useConnectorInventory,
  useConnectorManage,
  useHomeTeaching,
} from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { AppState, View } from 'react-native';
import { useI18n } from '../i18n';
import { useForeground } from '../lib/useForeground';
import { useAppNavigation } from '../navigation/appNavigation';
import { HomeDiscoverySheet } from '../screens/homeBox/HomeDiscoverySheet';
import { HomeTeachingPanel } from '../screens/homeBox/HomeTeaching';
import { SettingsPage } from '../settings/SettingsPageFrame';
import { useSettingsScroll } from '../settings/settingsScroll';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button } from '../ui/primitives';
import { useAddTogether } from './addTogether';
import { HomeConnectionLine } from './ConnectionLine';
import type { DirectoryControls } from './connectorControls';
import { ConnectorHero } from './connectorLook';
import { ConnectorStage } from './connectorStage';
import { HomeConnectionsAttention } from './HomeConnection';
import { HomeConnectorAdd } from './HomeConnectorAdd';
import { HomeConnectorInventory } from './HomeConnectorInventory';
import { HomeConnectorManage } from './HomeConnectorManage';
import { HomeConnectorPage } from './HomeConnectorPage';
import { HomeConnectorSetup, type SetupAction } from './HomeConnectorSetup';
import { useHomeAsk } from './HomeQuestion';
import type { HomeBoxHere } from './here';

interface Form {
  action: SetupAction;
  /** Its connector, as it was when the person chose. */
  family: Family | null;
  /** The person already said which one: the first look needs no second press. */
  go: boolean;
}
/** Enough to open the same setup again: its connector and the address in its action. */
type Kept = { action: Extract<Action, { kind: 'connection' | 'address' }>; family: string };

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
  const { state, connection, role, box } = here;
  const person = state.phase === 'open' ? state.you.person : null;
  // A new connection can already have a warm query when a screen is retained, so this is settled while drawing, never
  // an effect later. The place is kept only for the same person in the same role at the same box.
  const [visit, setVisit] = useState({
    session,
    state,
    connection,
    role,
    box,
    person,
    key: 0,
    detail: null as string | null,
    kept: null as Kept | null,
  });
  const other =
    visit.box !== box ||
    visit.connection !== connection ||
    (!!role && !!visit.role && visit.role !== role) ||
    (!!person && !!visit.person && visit.person !== person);
  if (other || visit.session !== session || visit.state !== state || visit.role !== role) {
    setVisit({
      session,
      state,
      connection,
      role: role ?? (other ? null : visit.role),
      box,
      person: person ?? (other ? null : visit.person),
      key: visit.key + 1,
      detail: other ? null : visit.detail,
      kept: other ? null : visit.kept,
    });
  } else if (!focused && visit.kept) {
    // Another screen over this one closes a setup. Only the connector's page is still there on the way back.
    setVisit({ ...visit, kept: null });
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
        kept={visit.kept}
        put={(place) =>
          setVisit((current) => (current.key === visit.key ? { ...current, ...place } : current))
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

/** The setup to open first: KNX for a wall button heard elsewhere, or the one the session was cut off in. */
function firstForm(
  d: ConnectorDirectory,
  button: KnxButtonStart | undefined,
  kept: Kept | null,
  knx: string,
) {
  if (button)
    return {
      action: { kind: 'knx', discovery: null, label: knx },
      family: d.families.find((f) => f.maker === 'knx') ?? null,
      go: false,
    } satisfies Form;
  const family = kept && d.families.find((f) => f.id === kept.family);
  if (!kept || !family) return null;
  // Without a target the guide takes what was filled in, the address too, from where it was cut off.
  const action = kept.action.kind === 'connection' ? { ...kept.action, target: null } : kept.action;
  return { action, family, go: true } satisfies Form;
}

function DirectoryVisit({
  addHomeDevice,
  addHomeMedia,
  addKnxButton,
  buttonDone,
  here,
  back,
  d,
  detail,
  kept,
  put,
}: Props & {
  buttonDone: () => void;
  d: ConnectorDirectory;
  detail: string | null;
  kept: Kept | null;
  put: (place: { detail?: string | null; kept?: Kept | null }) => void;
}) {
  const { rawLocale: locale } = useI18n();
  const w = connectorDirectoryWords(locale);
  const pw = connectorPageWords(locale);
  const navigation = useAppNavigation();
  const scroll = useSettingsScroll();
  const inventory = useConnectorInventory(here, d, locale, addHomeDevice);
  const { setCategory } = d;
  const media = useRef(addHomeMedia);
  useEffect(() => {
    if (media.current) setCategory('media');
    media.current = false;
  }, [setCategory]);
  const [form, setForm] = useState<Form | null>(() => firstForm(d, addKnxButton, kept, w.action.knx));
  const [choice, setChoice] = useState(0);
  // Only the two neutral lists can open another setup. Returning to them must never restore form fields.
  const [origin, setOrigin] = useState<Extract<Action, { kind: 'discovery' | 'sources' }> | null>(null);
  const filter = useRef<Pick<ConnectorDirectory, 'query' | 'category'> | null>(null);
  // Legacy Hue only pairs. The guide knows when pairing has ended and room review can stay open.
  const foreground = useForeground();
  const pairing = form?.action.kind === 'device' && form.action.maker === 'hue';
  useEffect(() => {
    if (!foreground && pairing) {
      setForm(origin ? { action: origin, family: null, go: false } : null);
      setOrigin(null);
      d.refresh();
    }
  }, [foreground, pairing, origin, d]);
  const manager = useConnectorManage(here, locale);
  // The connector a download or its settings belong to. The panel itself knows only a title.
  const [managed, setManaged] = useState<string | null>(null);
  const teaching = useHomeTeaching(here.app, here.state, locale, true);
  const together = useAddTogether(here, d.refresh);
  const panel = manager?.panel;
  const lesson = teaching?.panel;
  const action = form?.action;
  const o = { locale };
  const restore = useRef(0);
  const goingBack = useRef(false);
  const stepBack = useRef<(() => boolean) | null>(null);
  const reviewing = !!(panel || lesson);
  const wasReviewing = useRef(false);
  useEffect(() => {
    if (wasReviewing.current && !reviewing) d.refresh();
    wasReviewing.current = reviewing;
  }, [reviewing, d]);

  const tools =
    (action?.kind === 'discovery' && !action.maker && !action.item) ||
    (action?.kind === 'sources' && !action.maker)
      ? action
      : null;
  const advanced = tools?.kind === 'discovery';
  // Which connector the screen is about: the setup's or the panel's own, else the page that is open.
  const about = lesson || tools ? null : panel ? managed : (form?.family?.id ?? (form ? null : detail));
  const family = d.families.find((f) => f.id === about) ?? (about ? form?.family : null) ?? null;
  const page = family ? connectorPage({ view: d, family: family.id, ...o }) : null;
  const ask = useHomeAsk(page ? d.question(page.family, 'compatibility') : null);

  const openDevice = (device: string) =>
    navigation.dispatch(StackActions.push('HomeDevice', { homeBox: here.box, device, back: w.title }));
  const devices = () =>
    navigation.navigate({ name: 'HomeBox', params: { box: here.box, tab: 'devices' }, merge: true });
  const settings = () =>
    navigation.dispatch(
      StackActions.push('HomeBoxSettings', { box: here.box, section: 'connections', back: w.title }),
    );
  const close = () => {
    buttonDone();
    put({ kept: null });
    setForm(origin ? { action: origin, family: null, go: false } : null);
    setOrigin(null);
    if (!detail) goingBack.current = true;
    if (!origin && filter.current) {
      d.setQuery(filter.current.query);
      d.setCategory(filter.current.category);
      filter.current = null;
    }
    d.refresh();
  };
  // Native swipe, Android's Back and the bar at the top all go one step back.
  const inside = !!(inventory.inspected || inventory.group || (inventory.adding && !addHomeDevice));
  usePreventRemove(!!(panel || lesson || form || detail || inside), ({ data }) => {
    if (data.action.type !== 'GO_BACK' && data.action.type !== 'POP') navigation.dispatch(data.action);
    else if (panel) manager.close();
    else if (lesson && teaching) {
      if (!teaching.busy && !teaching.close.disabled) (teaching.exit ?? teaching.close).run();
    } else if (form) {
      if (!stepBack.current?.()) close();
    } else if (detail) {
      goingBack.current = true;
      put({ detail: null });
    } else inventory.back();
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
  function open(next: SetupAction, source: Family | null, go: boolean) {
    if (!detail && !form) restore.current = scroll.y.current;
    setChoice((n) => n + 1);
    setOrigin(tools);
    setForm({ action: next, family: source, go });
    const kept = source && (next.kind === 'connection' || next.kind === 'address');
    const saved = kept && next.kind === 'connection' && next.target && 'connection' in next.target;
    put({ kept: kept && !saved ? { action: next, family: source.id } : null });
  }
  function show(f: Family) {
    if (!form && !detail) restore.current = scroll.y.current;
    setForm(null);
    setOrigin(null);
    put({ detail: f.id });
  }
  function choose(next: Action, given?: Family, go = false) {
    if (!available(next) || panel || lesson || here.connection.state() !== here.state) return;
    const source = given ?? null;
    switch (next.kind) {
      case 'hue':
      case 'resume':
        if (source && AppState.currentState === 'active') open(next, source, go);
        return;
      case 'address':
        // Its page has the field for the address, and says what to do at the device first.
        if (!next.where && !next.target.device && source) show(source);
        else open(next, source, go);
        return;
      case 'connection':
        if (!next.target && next.family !== 'home_screen' && source && source.id !== detail) show(source);
        else open(next, source, go);
        return;
      case 'discovery':
        if (!next.item && !next.maker) {
          // The advanced list includes unmatched and signed devices even after a narrow search.
          filter.current = { query: d.query, category: d.category };
          d.setQuery('');
          d.setCategory('all');
        }
        open(next, source, go);
        return;
      case 'knx':
      case 'device':
      case 'sources':
      case 'push':
        open(next, source, go);
        return;
      case 'install':
        setManaged(source?.id ?? null);
        manager?.install(next.item);
        return;
      case 'manage':
        setManaged(source?.id ?? next.connector);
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
        // Its own page looks for it, and shows what Home found.
        if (source) show(source);
        return;
    }
  }
  const controls: DirectoryControls = { d, w, o, available, choose, openDevice, devices, show };
  const toTop = () => scroll.view.current?.scrollTo({ y: 0, animated: false });

  const listing = !page && !form && !reviewing;
  const adding = listing && !inventory.active;
  const add = adding ? connectorAdd({ view: d, locale }) : null;
  const list = inventory.active ? (inventory.group?.title ?? w.title) : pw.add.title;
  const title =
    page?.name ??
    (listing
      ? (add?.title ?? inventory.inspected?.name ?? inventory.group?.title ?? w.title)
      : tools && !advanced
        ? tools.label
        : w.title);
  const parent = reviewing
    ? (tools?.label ?? (detail && page ? page.name : list))
    : form
      ? (origin?.label ?? (detail && page ? page.name : list))
      : detail
        ? list
        : inventory.inspected
          ? (inventory.group?.title ?? w.title)
          : inside
            ? w.title
            : back;
  // A connector's page and its steps are one page: its help stays open to where the person was. What is on it changes,
  // so it starts at the top again.
  const key = page
    ? `connector-${page.family}`
    : panel
      ? 'manage'
      : lesson
        ? 'teaching'
        : form
          ? `form-${choice}`
          : inventory.page;
  const shown = panel ? 'panel' : form ? `form-${choice}` : 'page';
  const before = useRef(shown);
  useEffect(() => {
    if (before.current === shown) return;
    before.current = shown;
    scroll.view.current?.scrollTo({ y: 0, animated: false });
  }, [shown, scroll]);
  const setup = form && !tools && !reviewing;
  const content = (
    <>
      {/* On a connector's page it is one more fact nobody needs: without the home there is no page. */}
      {page ? null : <HomeConnectionLine here={here} />}
      {listing && !inventory.inspected && !inventory.group ? (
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
      ) : form ? (
        <HomeConnectorSetup
          key={choice}
          here={here}
          controls={controls}
          action={form.action}
          family={form.family}
          go={form.go}
          manager={manager}
          button={addKnxButton}
          toTop={toTop}
          settings={settings}
          onDone={() => put({ kept: null })}
          close={close}
        />
      ) : page && family ? (
        <HomeConnectorPage here={here} controls={controls} family={family} page={page} together={together} />
      ) : (
        <Restored
          at={() => (goingBack.current ? restore.current : null)}
          done={() => {
            goingBack.current = false;
          }}
          scrollTo={(y) => {
            scroll.y.current = y;
            scroll.view.current?.scrollTo({ y, animated: false });
          }}
        >
          {inventory.active ? (
            <HomeConnectorInventory here={here} controls={controls} inventory={inventory} />
          ) : add ? (
            <HomeConnectorAdd
              add={add}
              controls={controls}
              together={together}
              current={teaching?.current ?? null}
              learningHint={teaching?.hint}
              learningBusy={!!(teaching?.busy || teaching?.settings.disabled)}
            />
          ) : null}
        </Restored>
      )}
    </>
  );
  return (
    <SettingsPage
      key={key}
      title={title}
      back={parent}
      scroll={scroll}
      // It speaks about the whole list, so not while part of it shows.
      {...(add && !d.query.trim() && { lead: add.lead })}
      {...(page && { head: <ConnectorHero page={page} small={!!setup || !!panel} /> })}
      {...(listing || (page && !form && !panel)
        ? { onRefresh: inventory.active ? inventory.refresh : d.refresh, refreshing: d.refreshing }
        : {})}
    >
      {page ? (
        <ConnectorStage key={page.family} page={page} here={here} back={stepBack} toTop={toTop} ask={ask}>
          {content}
        </ConnectorStage>
      ) : (
        content
      )}
    </SettingsPage>
  );
}

/** A list as the person left it: back from something on it, it is scrolled to where it was. */
function Restored({
  at,
  done,
  scrollTo,
  children,
}: {
  at: () => number | null;
  done: () => void;
  scrollTo: (y: number) => void;
  children: ReactNode;
}) {
  return (
    <View
      testID="connector-list"
      style={{ gap: 18 }}
      onLayout={() => {
        const y = at();
        if (y === null) return;
        done();
        scrollTo(y);
      }}
    >
      {children}
    </View>
  );
}
