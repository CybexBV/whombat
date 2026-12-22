/** The choice, its exact equipment and any Chat review belong only to this visit and this open session. */
import { Link, useLocation, useNavigate } from '@tanstack/react-router';
import { HOME_SOURCE_MAKERS, homeBoxSettingsRows, homeBoxWords } from '@whombat/client/home-box';
import { useHomeBoxSettings, useHomeDevices, useHomeOverview } from '@whombat/client/home-box/react';
import {
  type ConnectorDirectoryAction as Action,
  addressMovedTo,
  connectionScreens,
  connectorDirectoryWords,
  connectorMove,
  type ConnectorDirectoryFamily as Family,
  type HomeConnectorDraft,
  type HomeTeaching,
  homeChannelsWords,
  homeDeviceSetupSpoken,
  homeDiscoveryWords,
  type KnxButtonStart,
} from '@whombat/client/home-box-app';
import {
  type ConnectorDirectory,
  useConnectorDirectory,
  useConnectorInventory,
  useConnectorManage,
  useHomeTeaching,
} from '@whombat/client/home-box-app/react';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import { DeviceSetupDialog } from '../homeBox/HomeAddDevice';
import hb from '../homeBox/HomeBox.module.css';
import { SourcesRow } from '../homeBox/HomeBoxSetup';
import { DiscoveryPage, DiscoveryReview, ManualAddForm } from '../homeBox/HomeDiscovery';
import ds from '../homeBox/HomeDiscovery.module.css';
import { TeachingStage } from '../homeBox/HomeTeaching';
import { BackLink, homePath } from '../homeBox/homeParts';
import { Button, useHouseholdOptions } from '../homeBox/householdParts';
import { type HomeBoxHere, useHomeBoxHere } from './context';
import { HomeConnection, HomeConnectionsAttention } from './HomeConnection';
import { type ConnectionNext, HomeConnectionGuide } from './HomeConnectionGuide';
import { HomeConnectorAddress } from './HomeConnectorAddress';
import { useHomeConnectorChatDraft } from './HomeConnectorChatDraft';
import { ConnectorDetail, ConnectorIndex, Equipment } from './HomeConnectorDirectory';
import { HomeConnectorInventory } from './HomeConnectorInventory';
import { HomeConnectorManage } from './HomeConnectorManage';
import s from './HomeConnectors.module.css';
import { HomeHueGuide, useHuePageExit } from './HomeHueGuide';
import { HomeKnxSetup } from './HomeKnxSetup';
import { useHomeMoveSourcesNote } from './HomeMigrateParts';
import frame from './HomePeoplePage.module.css';
import { PushSetup } from './HomePushSetup';
import settings from './HomeSettingsDirectory.module.css';

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** Add devices opens the catalogue. Settings opens the installed brands. */
    addHomeDevice?: boolean;
    /** Home’s empty Cameras and Players go straight to what brings them. */
    addHomeMedia?: boolean;
    /** Camera access opens its form with this camera filled in. */
    homeCameraAccess?: string;
    /** A wall button Home heard but doesn’t know: KNX setup opens on its form. */
    addKnxButton?: KnxButtonStart;
  }
}

interface Entry {
  /** Old links to Find devices keep their Rooms frame, pause notice and way back to Devices. */
  discovery?: { banner: ReactNode };
}

export function HomeConnectorsPage({ discovery }: Entry = {}) {
  const here = useHomeBoxHere();
  const { tag } = useWebI18n();
  if (!here) return discovery ? <UnavailableDiscovery message={homeBoxWords(tag).page.loadError} /> : null;
  const content = <Directory here={here} advanced={!!discovery} banner={discovery?.banner} />;
  return discovery ? (
    content
  ) : (
    <div className={frame.scroll}>
      <div className={cx(frame.page, frame.pageWide)} data-home-connectors="">
        {content}
      </div>
    </div>
  );
}

function UnavailableDiscovery({ message }: { message: string }) {
  const { tag } = useWebI18n();
  return (
    <>
      <BackLink target={{ kind: 'tab', tab: 'devices' }} label={homeBoxWords(tag).section.backToDevices} />
      <p className={ds.muted}>{message}</p>
    </>
  );
}

function Directory({ here, advanced, banner }: { here: HomeBoxHere; advanced: boolean; banner: ReactNode }) {
  const { tag, t } = useWebI18n();
  const draft = useHomeConnectorChatDraft(here);
  const d = useConnectorDirectory(here, tag, draft);
  const w = connectorDirectoryWords(tag);
  const session = here.connection.session();
  const state = here.state;
  const who = state.phase === 'open' ? state.you.person : null;
  // A session can be replaced without an intervening render of the disconnected state.
  const [scope, setScope] = useState({ session, who, role: here.role, key: 0 });
  if (scope.session !== session || scope.who !== who || scope.role !== here.role)
    setScope({ session, who, role: here.role, key: scope.key + 1 });
  if (d.access !== 'ready' || state.phase !== 'open') {
    const old = homeBoxWords(tag);
    return (
      <div className={s.stack}>
        {advanced ? (
          <BackLink target={{ kind: 'tab', tab: 'devices' }} label={old.section.backToDevices} />
        ) : (
          <Link className={settings.back} to={`${here.base}/settings` as never}>
            <Icon icon={ArrowLeft} size={17} />
            {t('homeSettings.back')}
          </Link>
        )}
        <h1 className={frame.title}>{w.title}</h1>
        <p role="status">{advanced && d.access === 'forbidden' ? old.page.loadError : w.access[d.access]}</p>
        {d.access === 'failed' && (
          <div>
            <Button icon={RefreshCw} disabled={d.refreshing} onClick={d.refresh}>
              {w.refresh}
            </Button>
          </div>
        )}
      </div>
    );
  }
  if (advanced && !d.canScan) return <UnavailableDiscovery message={w.note.update} />;
  return <Ready key={scope.key} here={here} d={d} draft={draft} advanced={advanced} banner={banner} />;
}

type FormAction = Extract<
  Action,
  {
    kind: 'hue' | 'resume' | 'knx' | 'push' | 'connection' | 'address' | 'device' | 'sources' | 'discovery';
  }
>;
interface Choice {
  action: FormAction;
  /** A Hue start replaces the discovery with a pending setup. Keep the actual choice until the guide closes. */
  family: Family | null;
  /** A validated room review was explicitly opened. Only the live handoff can supply its contents. */
  placement: boolean;
  key: number;
}

function Ready({
  here,
  d,
  draft,
  advanced,
  banner,
}: {
  here: HomeBoxHere;
  d: ConnectorDirectory;
  draft: HomeConnectorDraft | null;
  advanced: boolean;
  banner: ReactNode;
}) {
  const { tag, t } = useWebI18n();
  const o = useHouseholdOptions();
  const w = connectorDirectoryWords(tag);
  const navigate = useNavigate();
  const adding = useLocation({ select: (location) => location.state.addHomeDevice === true });
  const media = useLocation({ select: (location) => location.state.addHomeMedia === true });
  const heard = useLocation({ select: (location) => location.state.addKnxButton });
  // Once the person leaves that form it stays closed for this visit.
  const [button, setButton] = useState(heard ?? null);
  const { setCategory } = d;
  const wanted = useRef(media);
  useEffect(() => {
    if (wanted.current) setCategory('media');
    wanted.current = false;
  }, [setCategory]);
  const inventory = useConnectorInventory(here, d, tag, adding);
  const manager = useConnectorManage(here, tag);
  const teaching = availableTeaching(here, useHomeTeaching(here.app, here.state, tag, true));
  const overview = useHomeOverview(here.api);
  const rooms = (overview.data?.floors ?? []).flatMap((f) =>
    f.rooms.map((r) => ({ id: r.id, name: r.name })),
  );
  const [advancedOpen, setAdvanced] = useState(advanced);
  // Undefined follows a live Chat suggestion. A manual selection (including Back) takes precedence.
  const [selected, select] = useState<string | null | undefined>();
  const hint = selected === undefined && draft && d.suggestion?.kind === 'family' ? d.suggestion : null;
  const family = d.families.find((f) => f.id === (hint?.family ?? selected)) ?? null;
  const [choice, setChoice] = useState<Choice | null>(
    heard
      ? {
          action: { kind: 'knx', discovery: null, label: w.action.knx },
          family: d.families.find((f) => f.maker === 'knx') ?? null,
          placement: false,
          key: 0,
        }
      : null,
  );
  const next = useRef(0);
  const root = useRef<HTMLDivElement>(null);
  const focusFound = useRef(false);
  const panel = !!manager?.panel || !!teaching?.panel;
  const hadPanel = useRef(false);
  useEffect(() => {
    if (hadPanel.current && !panel) d.refresh();
    hadPanel.current = panel;
  }, [panel, d]);
  const openDevice = (device: string) =>
    void navigate(homePath({ kind: 'device', device }, here.base) as never);
  const linkSettings = () =>
    void navigate({ to: `${here.base}/settings` as never, search: { section: 'connections' } as never });
  const close = () => {
    setButton(null);
    setChoice(null);
    d.refresh();
  };
  const enabled = (action: Action) => {
    if (action.kind === 'manage' || action.kind === 'install') return !!manager;
    if (action.kind === 'teach' || action.kind === 'learning') return !!teaching;
    return true;
  };
  function choose(action: Action, from?: Family | null) {
    if (document.hidden || here.state !== here.connection.state() || !enabled(action)) return;
    switch (action.kind) {
      case 'found':
        inventory.add();
        focusFound.current = true;
        select(null);
        d.setQuery('');
        d.setCategory('all');
        return;
      case 'manage':
        void manager?.manage(action.connector);
        return;
      case 'link':
        linkSettings();
        return;
      case 'install':
        manager?.install(action.item);
        return;
      case 'teach':
        teaching?.ask(action.item);
        return;
      case 'learning':
        teaching?.settings.run();
        return;
      case 'discovery':
        if (!action.item && !action.maker) {
          // Advanced discovery lists all equipment, including downloads with no assigned family.
          d.setQuery('');
          d.setCategory('all');
          setAdvanced(true);
          return;
        }
    }
    const picked =
      from ??
      (action.kind === 'hue' || action.kind === 'resume' ? d.families.find((f) => f.maker === 'hue') : null);
    const placement =
      draft?.intent === 'place' &&
      action.kind === 'resume' &&
      hint?.action?.kind === 'resume' &&
      hint.action.setup === action.setup &&
      picked?.id === hint.family;
    // The destination is now the person's own choice. Finishing the guide removes its pending row and
    // invalidates the directory hint. Keep the final confirmation visible until they leave the guide.
    if (hint) select(hint.family);
    setChoice({ action, family: picked ?? null, placement, key: ++next.current });
  }

  const action = choice?.action;
  const inDialog = action?.kind === 'device';
  // Older boxes pair in the device dialog. The guided flow knows when pairing has finished.
  useHuePageExit(inDialog && action.maker === 'hue' ? close : null);
  const page =
    choice && !inDialog
      ? choice.key
      : advancedOpen
        ? 'discovery'
        : (family?.id ?? (inventory.active ? inventory.page : 'index'));
  const checking = !panel && !choice && !advancedOpen && selected === undefined && d.checkingDraft;
  useLayoutEffect(() => {
    if (checking || panel) return;
    const target =
      page === 'index' && focusFound.current
        ? (root.current?.querySelector<HTMLElement>('[data-home-connector-list="found"] h2') ??
          root.current?.querySelector<HTMLElement>('[data-home-connector-scan]'))
        : null;
    focusFound.current = false;
    const heading = target ?? root.current?.querySelector<HTMLElement>('h1');
    heading?.focus({ preventScroll: true });
    (target ?? root.current)?.scrollIntoView?.({ block: 'start' });
  }, [page, checking, panel]);
  const previous = advancedOpen ? homeDiscoveryWords(tag).foundTitle : family?.title;
  function backToParent(run: () => void, name?: string) {
    return (
      <button type="button" className={cx(settings.back, s.back)} data-home-connector-back="" onClick={run}>
        <Icon icon={ArrowLeft} size={17} />
        {name ? t('homeSettings.backToFamily', { name }) : w.back}
      </button>
    );
  }

  const back =
    choice && !inDialog ? (
      backToParent(close, previous)
    ) : family ? (
      backToParent(() => select(null), inventory.group?.title)
    ) : adding ? (
      <BackLink target={{ kind: 'tab', tab: 'devices' }} label={homeBoxWords(tag).section.backToDevices} />
    ) : inventory.inspected || inventory.group || inventory.adding ? (
      backToParent(inventory.back, inventory.inspected ? inventory.group?.title : undefined)
    ) : (
      <Link className={settings.back} to={`${here.base}/settings` as never} data-settings-back="">
        <Icon icon={ArrowLeft} size={17} />
        {t('homeSettings.back')}
      </Link>
    );
  const dispatch = { choose, enabled };
  const source = choice?.family;
  const place =
    choice?.placement && draft?.intent === 'place' && source?.id === draft.familyId ? draft : null;
  let content: ReactNode;
  if (checking) content = <p role="status">{w.access.loading}</p>;
  else if (manager?.panel) {
    content = (
      <HomeConnectorManage
        manager={manager}
        openDevice={openDevice}
        learning={teaching ? () => teaching.settings.run() : null}
        settings={linkSettings}
      />
    );
  } else if (choice && action && action.kind !== 'device') {
    content = (
      <>
        {back}
        <h1 tabIndex={-1} className={frame.title}>
          {source?.title ?? action.label}
        </h1>
        <div key={choice.key} className={s.form} data-home-connector-form={action.kind}>
          {action.kind === 'hue' || action.kind === 'resume' ? (
            source ? (
              <HomeHueGuide here={here} action={action} family={source} draft={place} close={close} />
            ) : (
              <p role="alert">{w.note.update}</p>
            )
          ) : action.kind === 'knx' ? (
            <HomeKnxSetup here={here} discovery={action.discovery} button={button} openDevice={openDevice} />
          ) : action.kind === 'push' ? (
            <PushSetup family={action.family} ctx={{ here, o, cw: homeChannelsWords(tag) }} />
          ) : action.kind === 'connection' ? (
            <Connect
              key={choice.key}
              here={here}
              d={d}
              action={action}
              rooms={rooms}
              close={close}
              choose={choose}
            />
          ) : action.kind === 'address' ? (
            <HomeConnectorAddress
              here={here}
              target={action.target}
              where={action.where}
              rooms={rooms}
              close={close}
              next={{
                openDevice,
                settings: linkSettings,
                actions: (connector) => {
                  close();
                  void manager?.manage(connector);
                },
                move: (device) => {
                  const known = connectorMove(d.families, device, tag);
                  const own = known?.action.target.device;
                  return known && own
                    ? (typed) =>
                        choose({ ...known.action, where: addressMovedTo(typed, own.at) }, known.family)
                    : null;
                },
                setup: (setup, name, where) => {
                  setChoice(null);
                  manager?.resume(setup, name, () => choose({ ...action, where }, source));
                },
              }}
            />
          ) : action.kind === 'sources' ? (
            <Sources here={here} maker={action.maker} refresh={d.refresh} />
          ) : action.item ? (
            <DiscoveryReview here={here} item={action.item} o={o} rooms={rooms} close={close} />
          ) : (
            action.maker && (
              <section className={ds.card}>
                <ManualAddForm
                  appApi={here.app}
                  only={action.maker}
                  rooms={rooms}
                  locale={tag}
                  knxGuided={d.families.some((f) => f.actions.some((a) => a.kind === 'knx'))}
                  homeWizard={homeDeviceSetupSpoken(here.version)}
                  saved={close}
                />
              </section>
            )
          )}
        </div>
      </>
    );
  } else if (advancedOpen) {
    content = (
      <DiscoveryPage
        here={here}
        d={d}
        teaching={teaching}
        choose={choose}
        rooms={rooms}
        o={o}
        banner={banner}
        back={
          advanced ? (
            <BackLink
              target={{ kind: 'tab', tab: 'devices' }}
              label={homeBoxWords(tag).section.backToDevices}
            />
          ) : (
            backToParent(() => {
              setAdvanced(false);
              d.refresh();
            }, family?.title)
          )
        }
      />
    );
  } else {
    content = (
      <>
        {back}
        {family || inventory.inspected ? null : (
          <HomeConnectionsAttention here={here} summary={d.connections ?? null} />
        )}
        {selected === undefined && d.staleDraft && (
          <p className={s.notice} role="status">
            {w.stale}
          </p>
        )}
        {family ? (
          <ConnectorDetail
            key={family.id}
            here={here}
            family={family}
            hint={hint}
            d={d}
            o={o}
            {...dispatch}
          />
        ) : inventory.active && !d.staleDraft ? (
          <HomeConnectorInventory
            pending={<Equipment d={{ ...d, connected: [], found: [] }} o={o} {...dispatch} />}
            inventory={inventory}
            choose={choose}
            here={here}
            o={o}
            open={(f) => select(f.id)}
          />
        ) : (
          <ConnectorIndex d={d} o={o} open={(f) => select(f.id)} {...dispatch} />
        )}
      </>
    );
  }
  return (
    <div ref={root} className={s.stack}>
      <TeachingStage teaching={teaching} rooms={rooms} banner={banner}>
        {content}
        {action?.kind === 'device' && (
          <DeviceSetupDialog here={here} rooms={rooms} o={o} action={action} close={close} />
        )}
      </TeachingStage>
    </div>
  );
}

/** A new connection opens its guide, a saved one its page. Both go on to where people use it. */
function Connect({
  here,
  d,
  action,
  rooms,
  close,
  choose,
}: {
  here: HomeBoxHere;
  d: ConnectorDirectory;
  action: Extract<Action, { kind: 'connection' }>;
  rooms: { id: string; name: string }[];
  close: () => void;
  choose: (action: Action) => void;
}) {
  const navigate = useNavigate();
  const { family, target } = action;
  const devices = useHomeDevices(here.api, { limit: 200 }, family === 'home_screen');
  const choices = {
    rooms,
    screens: connectionScreens(devices.data?.rows ?? []),
    brokers: d.connections?.connections.filter((c) => c.family === 'mqtt') ?? [],
  };
  const go = (to: string, more?: { search?: object; state?: object }) =>
    void navigate({ to: `${here.base}${to}`, ...more } as never);
  const next: ConnectionNext = {
    access: (camera) =>
      go('/settings', {
        search: { section: 'security' },
        ...(camera && { state: { homeCameraAccess: camera } }),
      }),
    routine: () => go('/automations'),
    player: () => go(''),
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
      close={close}
    />
  );
}

// Learning settings remain readable over a Whombat. Repair and rollback need a direct route.
function availableTeaching(here: HomeBoxHere, teaching: HomeTeaching | null) {
  const panel = teaching?.panel;
  if (!teaching || !panel?.groups || here.state.phase !== 'open' || here.state.route !== 'whombat')
    return teaching;
  const groups = panel.groups.map((group) => ({
    ...group,
    rows: group.rows.map(({ open: _open, ...row }) => row),
  }));
  return { ...teaching, panel: { ...panel, groups } };
}

function Sources({
  here,
  maker,
  refresh,
}: {
  here: HomeBoxHere;
  maker: Extract<Action, { kind: 'sources' }>['maker'];
  refresh: () => void;
}) {
  const { tag } = useWebI18n();
  const w = connectorDirectoryWords(tag);
  const settings = useHomeBoxSettings(here.api, true);
  const move = useHomeMoveSourcesNote(here);
  const rows = settings.data && homeBoxSettingsRows(settings.data, { locale: tag }, move.spoken);
  if (!rows)
    return settings.isError ? (
      <div role="alert">
        {w.access.failed} <Button onClick={() => void settings.refetch()}>{w.refresh}</Button>
      </div>
    ) : (
      <p role="status">{w.access.loading}</p>
    );
  return (
    <div className={hb.card}>
      <dl className={hb.rows}>
        <SourcesRow
          maker={HOME_SOURCE_MAKERS.find((m) => m === maker) ?? null}
          saved={refresh}
          reads={rows.reads}
          readsNote={move.note ?? rows.readsNote}
        />
      </dl>
    </div>
  );
}
