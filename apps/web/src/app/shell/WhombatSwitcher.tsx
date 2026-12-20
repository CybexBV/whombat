import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { WhombatLogo } from '@whombat/brand/logo';
import {
  ADD_PAGE_PATH,
  accountSiteUrl,
  boxHasAccount,
  boxMenuRows,
  readReach,
  switcherRows,
} from '@whombat/client/managed';
import { sessionOps } from '@whombat/client/session';
import {
  type BoxMenuInput,
  boxMenu,
  listedWhombat,
  type MenuPlace,
  showsSwitchHint,
  unifiedWords,
  type WhombatPoolSnapshot,
  whombatNames,
} from '@whombat/client/unified';
import type { BurrowAccent } from '@whombat/core';
import { LayoutGrid, Plus } from 'lucide-react';
import { useContext, useMemo, useState, useSyncExternalStore } from 'react';
import { useHomeFrameAccount } from '../../features/homeBoxApp/frameAccount';
import {
  useHomeBoxEntries,
  useHomeFrameSwitch,
  useHomeHub,
  useHomeSeen,
  useHomeWaiting,
  useOpenHomeBox,
} from '../../features/homeBoxApp/homeHubContext';
import { HOME_ADD_PATH } from '../../features/homeBoxApp/homeOnlyPath';
import type { UnifiedSwitch } from '../../features/unified/unifiedSwitch';
import { markAgentOf, WhombatMark } from '../../features/unified/WhombatMark';
import {
  distinguishWhombats,
  useOrgWhombatNames,
  useWhombatNames,
  WhombatNames,
} from '../../features/unified/whombatIdentity';
import { BOX_MENU_TEXT, SWITCHER_COPY } from '../../i18n/clientWords/managed';
import { useWebI18n } from '../../i18n/provider';
import { useAppServices, useManaged } from '../appServicesContext';
import styles from './AssistantSidebar.module.css';
import { useAppBadge } from './appBadge';
import { type MenuAct, NameMenu } from './NameMenu';

/** The directory changes rarely; the menu asks again each time it opens. */
const WHOMBATS_FRESH_MS = 60_000;

/**
 * The name at the top of the sidebar (docs/decisions/multi-box.md, whombat-switcher.md): one model (`boxMenu`) and one
 * drawing (`NameMenu`) in every place. What differs is where the boxes come from: the app's session pool on
 * app.whombat.com (a Whombat, All Whombats, a home's own pages), the organization's directory, the box's own list of its
 * account's Whombats on its own page, or only this browser's homes (a page holding one Whombat, a Home-only person).
 */
export function WhombatSwitcher({
  burrowName,
  homeBox = null,
  accent,
}: {
  /** The open Whombat's name, or the open home's. */
  burrowName: string;
  accent?: BurrowAccent | undefined;
  /** The home open now (its pages have the same menu); null on a Whombat's pages. */
  homeBox?: string | null;
}) {
  const managed = useManaged();
  const hub = useHomeHub();
  const frameSwitch = useHomeFrameSwitch();
  // A home's own pages on app.whombat.com: the person's Whombats and homes, the home ticked.
  if (frameSwitch && homeBox !== null)
    return (
      <UnifiedSwitcher unified={frameSwitch} place={{ kind: 'home', box: homeBox }} burrowName={burrowName} />
    );
  // app.whombat.com: All Whombats and each Whombat, with what waits there.
  if (managed?.unified && managed.page?.kind !== 'box')
    return (
      <UnifiedSwitcher
        unified={managed.unified}
        place={
          homeBox !== null ? { kind: 'home', box: homeBox } : { kind: 'whombat', device: managed.applianceId }
        }
        burrowName={burrowName}
      />
    );
  // A page holding one Whombat, or a Home-only person: this Whombat (if any) and this browser's homes.
  if (hub && (homeBox !== null || !managed))
    return <OneWhombatMenu burrowName={burrowName} homeBox={homeBox} />;
  // The box's own page has no organization behind it: its menu is the account's Whombats, through the box.
  if (managed?.page?.kind === 'box') return <BoxPageMenu burrowName={burrowName} accent={accent} />;
  return <OrgMenu burrowName={burrowName} accent={accent} />;
}

/**
 * The homes part of the model's input: this browser's homes, what it just saw of each, what waits on each (the
 * notifications they sent that still show), Add a box.
 */
function useHomesInput(): Pick<BoxMenuInput, 'homes' | 'seen' | 'app' | 'homeWaiting'> & {
  look: () => void;
  any: boolean;
} {
  const hub = useHomeHub();
  const homes = useHomeBoxEntries(hub);
  const seen = useHomeSeen(hub);
  const waiting = useHomeWaiting(hub);
  useAppBadge(
    'homes',
    homes.reduce((n, h) => (h.state === 'ready' ? n + waiting.waiting(h.box) : n), 0),
  );
  return {
    homes,
    seen,
    homeWaiting: waiting.waiting,
    app: 'web',
    look: () => {
      hub?.look?.();
      waiting.look();
    },
    any: hub !== null,
  };
}

const HINT_KEY = 'whombat:switch-hint-seen';

/** Whether the hint under the name was shown and put away already, in this browser. */
function useHintSeen(): [boolean, () => void] {
  const [seen, setSeen] = useState(() => {
    try {
      return window.localStorage.getItem(HINT_KEY) === '1';
    } catch {
      return true;
    }
  });
  const done = () => {
    setSeen(true);
    try {
      window.localStorage.setItem(HINT_KEY, '1');
    } catch {
      // Not kept: it may show once more in another tab.
    }
  };
  return [seen, done];
}

/**
 * The menu while the app holds several Whombats (app.whombat.com, unified-app.md): the pool's live Whombats, this
 * browser's homes, the open place ticked. Choosing one opens it in this tab.
 */
export function UnifiedSwitcher({
  unified,
  place,
  burrowName,
  under = null,
}: {
  unified: UnifiedSwitch;
  place: MenuPlace;
  /** The open box's name as its own page knows it. */
  burrowName?: string;
  /** The Whombat whose pages are under the open home: going back to it opens its first page. */
  under?: string | null;
}) {
  const { tag: locale } = useWebI18n();
  const hub = useHomeHub();
  const boxes = useSyncExternalStore(unified.subscribe, unified.snapshots, unified.snapshots);
  const names = useContext(WhombatNames);
  const here = place.kind === 'whombat' ? names.get(place.device) : undefined;
  const buttonName = here && here.label !== here.name ? here.label : burrowName;
  const homes = useHomesInput();
  const [hintSeen, hintDone] = useHintSeen();
  const menu = useMemo(
    () =>
      boxMenu({
        whombats: boxes,
        homes: homes.homes,
        place,
        app: 'web',
        seen: homes.seen,
        homeWaiting: homes.homeWaiting,
        allAvailable: true,
        can: {
          add: !!unified.add,
          addHome: homes.any,
          manage: !!unified.manage,
          account: !!unified.account,
        },
        name: place.kind === 'all' ? null : (buttonName ?? null),
        locale,
      }),
    [boxes, homes.homes, homes.seen, homes.homeWaiting, homes.any, place, unified, buttonName, locale],
  );
  const w = unifiedWords(locale).switcher;
  const hint = showsSwitchHint({ whombats: boxes.length, place, seen: hintSeen })
    ? { text: w.switchHint, close: w.switchHintClose, onClose: hintDone }
    : null;
  return (
    <NameMenu
      menu={menu}
      onOpen={homes.look}
      whombat={(r) => ({
        // Name the assistant in the row's spoken label.
        agent: markAgentOf(boxes.find((b) => b.device === r.device)),
        // From a home back to the Whombat under it: its first page, which its own router then hears.
        open: () => (r.device === under ? unified.open(r.device, '/') : unified.open(r.device)),
      })}
      onAll={unified.openAll}
      onHome={(box) => hub?.open(box)}
      actions={{
        ...(unified.add && { add: unified.add }),
        ...(unified.manage && { manage: unified.manage }),
        ...(unified.account && { account: unified.account }),
      }}
      hint={hint}
    />
  );
}

/** Goes to a page of the account site from a page inside it: the site's own address change, which it follows. */
function openSitePage(path: string): void {
  window.history.pushState(null, '', path);
  window.dispatchEvent(new Event('whombat:navigate'));
}

/**
 * A page that holds one Whombat, with this browser's homes (or one of them open), and a Home-only person's pages: this
 * Whombat, the homes, Add a box. A Home-only person has a way to the page that lists their Whombats instead. On the
 * account site, a Home-only person's Add is Whombat Home's own Add a home, on this site, never Whombat's.
 */
function OneWhombatMenu({ burrowName, homeBox }: { burrowName: string; homeBox: string | null }) {
  const { t, tag: locale } = useWebI18n();
  const managed = useManaged();
  const openHomeBox = useOpenHomeBox();
  const navigate = useNavigate();
  const homes = useHomesInput();
  const siteAccount = useHomeFrameAccount();
  const homeSite = !managed && siteAccount !== null;
  const whombat = managed?.applianceName ?? burrowName;
  const device = managed?.applianceId ?? 'this';
  const whombats: WhombatPoolSnapshot[] = useMemo(
    () => (managed ? [listedWhombat({ device, name: whombat, status: 'open' })] : []),
    [managed, device, whombat],
  );
  const place: MenuPlace = homeBox !== null ? { kind: 'home', box: homeBox } : { kind: 'whombat', device };
  const menu = boxMenu({
    whombats,
    homes: homes.homes,
    place,
    app: 'web',
    seen: homes.seen,
    homeWaiting: homes.homeWaiting,
    // Without the account's frame, Manage is the way back to the person's list: the model words it for what they have.
    can: { add: !homeSite, addHome: true, manage: !managed },
    name: burrowName,
    locale,
  });
  return (
    <NameMenu
      menu={menu}
      onOpen={homes.look}
      whombat={() => ({ open: () => void navigate({ to: '/' }) })}
      onHome={openHomeBox}
      actions={{ add: { href: accountSiteUrl(ADD_PAGE_PATH) } }}
      extra={
        managed
          ? []
          : [
              ...(homeSite
                ? [
                    {
                      label: t('pe.home.add'),
                      icon: Plus,
                      act: () => openSitePage(HOME_ADD_PATH),
                      hook: 'menu-add',
                    },
                  ]
                : []),
              {
                label: menu.actions.manage ?? unifiedWords(locale).switcher.manageHomes,
                icon: LayoutGrid,
                act: () => void navigate({ to: '/' }),
                hook: 'home-only-whombats',
              },
            ]
      }
    />
  );
}

/**
 * The organization's menu (whombat-switcher.md AP-3080…AP-3083): its Whombats from the directory, read when the shell
 * mounts and each time the menu opens, with this browser's homes after them; the list and Claim at its foot. Alone,
 * with no other Whombat and no home, the name is just the name.
 */
function OrgMenu({ burrowName, accent }: { burrowName: string; accent: BurrowAccent | undefined }) {
  const managed = useManaged();
  const synced = useOrgWhombatNames(managed, burrowName);
  const here = managed && synced.get(managed.applianceId);
  const whombats = managed?.whombats ?? null;
  const { tag: locale } = useWebI18n();
  const hub = useHomeHub();
  const homes = useHomesInput();
  const openHomeBox = useOpenHomeBox();
  const directory = useQuery({
    queryKey: ['managed', 'whombats', managed?.orgId ?? null],
    queryFn: () => (whombats ? whombats.list() : Promise.resolve([])),
    enabled: whombats !== null,
    staleTime: WHOMBATS_FRESH_MS,
  });
  const rows = useMemo(
    () =>
      whombats && managed && directory.data
        ? switcherRows(directory.data, {
            current: managed.applianceId,
            known: (d) => whombats.known(d),
            locale,
          })
        : [],
    [whombats, managed, directory.data, locale],
  );
  const listed = useMemo(() => {
    const boxes = rows.map((r) => {
      const known = whombats?.known(r.device);
      const peerId =
        known && known.peerId === r.appliance.contentPeerId && known.orgId === r.appliance.orgId
          ? known.peerId
          : undefined;
      const registered = synced.get(r.device);
      const saved = peerId && registered?.peerId === peerId ? registered : undefined;
      return {
        ...listedWhombat({
          device: r.device,
          name: saved?.name ?? r.name,
          status: r.setUp ? 'unenrolled' : r.online || r.here ? 'open' : 'offline',
          line: r.meta,
          purpose: known?.purpose ?? null,
          accent: (r.here && accent) || known?.accent || null,
        }),
        peerId,
        saved,
        here: r.here,
      };
    });
    // Keep the open box first and alphabetize the others by their synced names.
    return boxes.sort((a, b) => Number(b.here) - Number(a.here) || a.name.localeCompare(b.name));
  }, [rows, whombats, accent, synced]);
  const names = useMemo(() => {
    // A row still to set up can need a code too, but it can't change an enrolled Whombat's label.
    const labels = new Map(whombatNames(listed));
    for (const { device, saved } of listed) if (saved) labels.set(device, saved);
    return labels;
  }, [listed]);
  if (!whombats || !managed || (!rows.some((r) => !r.here) && homes.homes.length === 0))
    return (
      <div className={styles.brand}>
        {managed ? (
          <WhombatMark small device={managed.applianceId} name={here?.name ?? burrowName} accent={accent} />
        ) : (
          <WhombatLogo height={24} className={styles.logo} />
        )}
        <span className={styles.burrow}>{here?.label ?? burrowName}</span>
      </div>
    );
  const menu = boxMenu({
    whombats: distinguishWhombats(listed, names),
    homes: homes.homes,
    place: { kind: 'whombat', device: managed.applianceId },
    app: 'web',
    seen: homes.seen,
    homeWaiting: homes.homeWaiting,
    can: { add: true, addHome: hub !== null },
    name: names.get(managed.applianceId)?.label ?? here?.label ?? burrowName,
    locale,
  });
  const byDevice = new Map(rows.map((r) => [r.device, r]));
  const switcher = (
    <NameMenu
      menu={menu}
      onOpen={() => {
        void directory.refetch();
        homes.look();
      }}
      whombat={(r) => {
        const row = byDevice.get(r.device);
        return {
          setUp: row?.setUp === true,
          ...(row && { open: () => whombats.open(row.appliance) }),
        };
      }}
      onHome={(box) => openHomeBox(box)}
      // The organization's list is where its Whombats are opened, set up and claimed.
      extra={[
        {
          label: SWITCHER_COPY.all,
          icon: LayoutGrid,
          act: () => managed.switchAppliance(),
          hook: 'menu-list',
        },
      ]}
      actions={{ add: () => whombats.claim() }}
    />
  );
  return <WhombatNames.Provider value={names}>{switcher}</WhombatNames.Provider>;
}

/** The box's Link state and its account's other Whombats change rarely; the menu asks again each time it opens. */
const BOX_MENU_FRESH_MS = 60_000;

/**
 * The name on a box's own page (docs/app/decisions/account-home.md): while the box has Whombat Link it opens YOUR
 * WHOMBATS, this one ticked, the account's other Whombats (each opens at its own address, in this tab), “All Whombats”
 * and “Add a Whombat” on the account site. Without Link it is the name as before: there is no account to go back to.
 */
function BoxPageMenu({ burrowName, accent }: { burrowName: string; accent: BurrowAccent | undefined }) {
  const { session, managed } = useAppServices();
  const device = managed?.applianceId ?? 'this';
  const { tag: locale } = useWebI18n();
  const reach = useQuery({
    queryKey: ['box-menu', 'reach'],
    queryFn: () => readReach(session).catch(() => null),
    staleTime: BOX_MENU_FRESH_MS,
  });
  const linked = boxHasAccount(reach.data?.link?.state);
  const others = useQuery({
    queryKey: ['box-menu', 'whombats'],
    queryFn: () =>
      sessionOps.linkWhombats(session).then(
        (out) => out.whombats,
        // A box from before the list, or one that can't tell: only the way to the account site.
        () => [],
      ),
    enabled: linked,
    staleTime: BOX_MENU_FRESH_MS,
  });
  const rows = useMemo(() => boxMenuRows(others.data ?? [], Date.now(), locale), [others.data, locale]);
  const names = useWhombatNames([{ device, name: burrowName, peerId: managed?.appliancePeerId }, ...rows]);
  if (!linked)
    return (
      <div className={styles.brand}>
        <WhombatMark small device={device} name={burrowName} accent={accent} />
        <span className={styles.burrow}>{burrowName}</span>
      </div>
    );
  const here = listedWhombat({
    device,
    name: burrowName,
    accent: accent ?? null,
    status: 'open',
    line: BOX_MENU_TEXT.here,
  });
  const menu = boxMenu({
    whombats: distinguishWhombats(
      [
        here,
        ...rows.map((r) =>
          listedWhombat({
            device: r.device,
            name: r.name,
            status: r.tone === 'ok' ? 'open' : 'offline',
            line: r.text,
          }),
        ),
      ],
      names,
    ),
    homes: [],
    place: { kind: 'whombat', device },
    app: 'web',
    name: names.get(device)?.label ?? burrowName,
    locale,
  });
  const urls = new Map(rows.map((r) => [r.device, r.url]));
  const out = (href: string): MenuAct => ({ href, external: true });
  const switcher = (
    <NameMenu
      menu={menu}
      onOpen={() => void others.refetch()}
      whombat={(r) => {
        const url = urls.get(r.device);
        return url ? { open: out(url) } : {};
      }}
      extra={[
        { label: BOX_MENU_TEXT.all, icon: LayoutGrid, act: out(accountSiteUrl('/')), hook: 'menu-all' },
        { label: BOX_MENU_TEXT.add, icon: Plus, act: out(accountSiteUrl(ADD_PAGE_PATH)), hook: 'menu-add' },
      ]}
    />
  );
  return <WhombatNames.Provider value={names}>{switcher}</WhombatNames.Provider>;
}
