/**
 * Connectors: what is connected, “Add a device”, and each connector with its steps. Where the person is is in the page's
 * own address (`connect/place.ts`), so a reload and the browser's back work. What Home answers belongs to this visit and
 * this open session.
 */
import { Link, useLocation, useNavigate } from '@tanstack/react-router';
import { homeBoxWords } from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import {
  connectorDirectoryWords,
  connectorPageWords,
  type HomeConnectorDraft,
  type HomeTeaching,
} from '@whombat/client/home-box-app';
import {
  type ConnectorDirectory,
  useConnectorDirectory,
  useConnectorInventory,
  useConnectorManage,
  useHomeTeaching,
} from '@whombat/client/home-box-app/react';
import { ArrowLeft, Info, RefreshCw } from 'lucide-react';
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import { DiscoveryPage } from '../homeBox/HomeDiscovery';
import ds from '../homeBox/HomeDiscovery.module.css';
import { TeachingStage } from '../homeBox/HomeTeaching';
import { BackLink, homePath } from '../homeBox/homeParts';
import { useHouseholdOptions } from '../homeBox/householdParts';
import { AddDevice } from './connect/AddDevice';
import s from './connect/Connect.module.css';
import { ConnectorScreen } from './connect/ConnectorScreen';
import { type Connect, placeOfAction } from './connect/connect';
import { Busy, Button, LinkButton, Note, StepCard } from './connect/frame';
import { HeldConnections } from './connect/Held';
import { Inventory } from './connect/Inventory';
import { parentPlace, useConnectPlace } from './connect/place';
import { SourceSettings } from './connect/SourceSettings';
import type { ConnectSearch } from './connect/search';
import { type HomeBoxHere, useHomeBoxHere } from './context';
import { useHomeConnectorChatDraft } from './HomeConnectorChatDraft';
import frame from './HomePeoplePage.module.css';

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

function SettingsLink({ base }: { base: string }) {
  const { t } = useWebI18n();
  return (
    <Link className={s.link} to={`${base}/settings` as never} data-settings-back="">
      <Icon icon={ArrowLeft} size={16} />
      {t('homeSettings.back')}
    </Link>
  );
}

function Directory({ here, advanced, banner }: { here: HomeBoxHere; advanced: boolean; banner: ReactNode }) {
  const { tag } = useWebI18n();
  const draft = useHomeConnectorChatDraft(here);
  const d = useConnectorDirectory(here, tag, draft);
  const w = connectorDirectoryWords(tag);
  const session = here.connection.session();
  const { state } = here;
  const who = state.phase === 'open' ? state.you.person : null;
  // A session can be replaced without an intervening render of the disconnected state.
  const [scope, setScope] = useState({ session, who, role: here.role, key: 0 });
  if (scope.session !== session || scope.who !== who || scope.role !== here.role)
    setScope({ session, who, role: here.role, key: scope.key + 1 });
  if (d.access !== 'ready' || state.phase !== 'open') {
    const old = homeBoxWords(tag);
    return (
      <div className={s.page}>
        {advanced ? (
          <BackLink target={{ kind: 'tab', tab: 'devices' }} label={old.section.backToDevices} />
        ) : (
          <SettingsLink base={here.base} />
        )}
        <h1>{w.title}</h1>
        {d.access === 'loading' ? (
          <Skeleton label={w.access.loading} />
        ) : (
          <p role="status" className={s.soft}>
            {advanced && d.access === 'forbidden' ? old.page.loadError : w.access[d.access]}
          </p>
        )}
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

/** The page's own shape while Home answers, so nothing jumps when it does. */
function Skeleton({ label }: { label: string }) {
  return (
    <div role="status" aria-label={label} className={s.skeleton}>
      {[0, 1, 2, 3, 4, 5].map((i) => (
        <span key={i} />
      ))}
    </div>
  );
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
  const { tag } = useWebI18n();
  const o = useHouseholdOptions();
  const w = connectorDirectoryWords(tag);
  const words = connectorPageWords(tag);
  const navigate = useNavigate();
  const place = useConnectPlace(here.base);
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

  // A suggestion confirmed in Chat opens its connector, until the person goes anywhere themselves.
  const blank = !Object.keys(place.at).length;
  const hint = blank && draft && d.suggestion?.kind === 'family' ? d.suggestion : null;
  const searched = blank && draft && d.suggestion?.kind === 'search';
  const at: ConnectSearch = hint ? { connector: hint.family } : place.at;
  const inventory = useConnectorInventory(here, d, tag, false, {
    group: at.of ?? null,
    device: at.device ?? null,
  });
  // Nothing connected yet, or an older box that can't say what is: there is only something to add.
  const list = d.legacy || !inventory.groups.length;
  const isAdd = !at.connector && !at.all && !at.sources && !at.of && (!!at.add || list || !!searched);

  const manager = useConnectorManage(here, tag);
  const teaching = availableTeaching(here, useHomeTeaching(here.app, here.state, tag, true));
  const overview = useHomeOverview(here.api);
  const rooms = useMemo(
    () => (overview.data?.floors ?? []).flatMap((f) => f.rooms.map((r) => ({ id: r.id, name: r.name }))),
    [overview.data],
  );
  const panel = !!manager?.panel || !!teaching?.panel;
  const hadPanel = useRef(false);
  const { refresh } = d;
  const refreshing = useRef(refresh);
  refreshing.current = refresh;
  useEffect(() => {
    if (hadPanel.current && !panel) refreshing.current();
    hadPanel.current = panel;
  }, [panel]);
  // Coming back from a setup: what it changed shows at once.
  const { way } = at;
  const hadWay = useRef(way);
  useEffect(() => {
    if (hadWay.current && !way) {
      setButton(null);
      refreshing.current();
    }
    hadWay.current = way;
  }, [way]);

  const enabled: Connect['enabled'] = (action) => {
    if (action.kind === 'manage' || action.kind === 'install') return !!manager;
    if (action.kind === 'teach' || action.kind === 'learning') return !!teaching;
    return true;
  };
  const openLink = () =>
    void navigate({ to: `${here.base}/settings` as never, search: { section: 'connections' } as never });
  const choose: Connect['choose'] = (action, family = null, more = {}) => {
    if (document.hidden || here.state !== here.connection.state() || !enabled(action)) return;
    switch (action.kind) {
      case 'link':
        return openLink();
      case 'teach':
        return teaching?.ask(action.item);
      case 'learning':
        return teaching?.settings.run();
      case 'found':
        d.setQuery('');
        d.setCategory('all');
        return place.go({ add: true });
      case 'sources':
        if (!family) return place.go({ sources: true });
        break;
      case 'push':
        if (!family && !action.family)
          return void navigate({ to: `${here.base}/channels` as never, search: { push: true } as never });
        break;
      case 'discovery':
        // Everything Home heard, including downloads whose connector isn't here yet.
        if (!action.item && !action.maker) {
          d.setQuery('');
          d.setCategory('all');
          return place.go({ all: true });
        }
    }
    const to = placeOfAction(action, family);
    if (to) place.go({ connector: to.connector, way: to.way }, { ...to.ref, ...more });
  };
  const connect: Connect = {
    here,
    d,
    o,
    place: hint ? { ...place, at } : place,
    rooms,
    manager,
    draft,
    choose,
    enabled,
    openDevice: (device) => void navigate(homePath({ kind: 'device', device }, here.base) as never),
    openLink,
  };

  /* Where the page starts ------------------------------------------------------------------------------------------ */

  const root = useRef<HTMLDivElement>(null);
  const checking = blank && !panel && d.checkingDraft;
  const page =
    checking || panel
      ? null
      : JSON.stringify([at.connector, way, at.of, at.device, isAdd, at.all, at.sources]);
  const scrolls = useRef(new Map<string, number>());
  const last = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (page === null) return;
    const first = last.current === null;
    last.current = page;
    const scroller = root.current?.closest(`.${frame.scroll}`) ?? null;
    const heading = way
      ? root.current?.querySelector<HTMLElement>('[data-connect-card] :is(h1, h2)')
      : root.current?.querySelector<HTMLElement>('h1');
    heading?.focus({ preventScroll: true });
    const kept = scrolls.current.get(page);
    // A step starts at its card, and a list where the person left it.
    if (way && !first) root.current?.scrollIntoView?.({ block: 'start' });
    else if (scroller) scroller.scrollTop = kept ?? 0;
    const map = scrolls.current;
    const keep = () => scroller && map.set(page, scroller.scrollTop);
    scroller?.addEventListener('scroll', keep, { passive: true });
    return () => scroller?.removeEventListener('scroll', keep);
  }, [page, way]);

  const parent = parentPlace(at, place.ref);
  const group = parent?.of ? inventory.groups.find((g) => g.key === parent.of) : null;
  const family = at.connector ? d.families.find((f) => f.id === at.connector) : null;
  const toDevices = (
    <BackLink target={{ kind: 'tab', tab: 'devices' }} label={homeBoxWords(tag).section.backToDevices} />
  );
  const back =
    advanced || (isAdd && adding) ? (
      toDevices
    ) : isAdd && list ? (
      <SettingsLink base={here.base} />
    ) : !parent ? (
      <SettingsLink base={here.base} />
    ) : (
      <div>
        <LinkButton
          icon={ArrowLeft}
          data-home-connector-back=""
          onClick={() => (hint ? place.go({ add: true }) : place.up())}
        >
          {way
            ? (family?.title ?? words.add.title)
            : parent.add
              ? words.add.title
              : group
                ? group.title
                : w.title}
        </LinkButton>
      </div>
    );
  const note = (
    <>
      <HeldConnections here={here} d={d} />
      {blank && d.staleDraft ? (
        <Note icon={Info} role="status">
          {w.stale}
        </Note>
      ) : null}
    </>
  );

  let content: ReactNode;
  if (checking) content = <Busy>{w.access.loading}</Busy>;
  else if (at.connector)
    content = (
      <ConnectorScreen
        key={at.connector}
        {...connect}
        id={at.connector}
        back={back}
        suggested={hint?.discovery ?? (hint?.action?.kind === 'resume' ? hint.action.setup : null)}
        button={button}
        learning={teaching ? () => teaching.settings.run() : null}
      />
    );
  else if (advanced || at.all)
    content = (
      <DiscoveryPage
        here={here}
        d={d}
        teaching={teaching}
        choose={(action) => choose(action, familyOf(d, action))}
        rooms={rooms}
        o={o}
        banner={banner}
        back={back}
      />
    );
  else if (at.sources)
    content = (
      <div className={s.page}>
        {back}
        <h1 tabIndex={-1}>{w.action.sources}</h1>
        <StepCard id="sources" title={w.requires} step="page" steps={false}>
          <SourceSettings here={here} maker={null} refresh={d.refresh} />
        </StepCard>
      </div>
    );
  else if (isAdd || d.staleDraft) content = <AddDevice {...connect} back={back} note={note} />;
  else content = <Inventory {...connect} inventory={inventory} back={back} note={note} />;
  return (
    <div ref={root}>
      <TeachingStage teaching={teaching} rooms={rooms} banner={banner}>
        {content}
      </TeachingStage>
    </div>
  );
}

/** The connector an action of the long list is for, by the row it is on. */
function familyOf(d: ConnectorDirectory, action: Parameters<Connect['choose']>[0]): string | null {
  if (action.kind === 'install' || action.kind === 'discovery' || action.kind === 'device') {
    const id = action.item?.id;
    const own = d.families.find((f) => [...f.found, ...f.maybe].some((x) => x.item.id === id));
    if (own) return own.id;
  }
  return d.families.find((f) => f.actions.includes(action))?.id ?? null;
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
