import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { WhombatLogo } from '@whombat/brand/logo';
import { homeBoxAppWords } from '@whombat/client/home-box-app';
import {
  ADD_PAGE_PATH,
  accountSiteUrl,
  boxHasAccount,
  boxMenuRows,
  readReach,
  showsSwitcher,
  switcherRows,
} from '@whombat/client/managed';
import { sessionOps } from '@whombat/client/session';
import { shortCount, unifiedSwitchMenu, unifiedWords } from '@whombat/client/unified';
import { ArrowUpRight, Check, ChevronDown, CreditCard, LayoutGrid, Plus } from 'lucide-react';
import { type KeyboardEvent, lazy, Suspense, useId, useMemo, useState, useSyncExternalStore } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { StatusDot } from '../../components/StatusDot';
import { useHomeFrameSwitch, useHomeHub, useOpenHomeBox } from '../../features/homeBoxApp/context';
import { HomeBoxMenuRows, useHomeRows } from '../../features/homeBoxApp/HomeBoxMenuRows';
import type { HomeBoxHub } from '../../features/homeBoxApp/hub';
import type { UnifiedSwitch } from '../../features/unified/unifiedSwitch';
import { labelWithAgent, markAgentOf, WhombatMark } from '../../features/unified/WhombatMark';
import { BOX_MENU_TEXT, SWITCHER_COPY } from '../../i18n/clientWords/managed';
import { useWebI18n } from '../../i18n/provider';
import { useAppServices, useManaged } from '../providers';
import styles from './AssistantSidebar.module.css';

/** The directory changes rarely; the menu asks again each time it opens. */
const WHOMBATS_FRESH_MS = 60_000;

/**
 * The burrow at the top of the sidebar (whombat-switcher.md AP-3080…AP-3083). With another Whombat in the organization
 * it is a button with a chevron that opens YOUR WHOMBATS: the open one first and ticked, the others with the list's
 * words, “All Whombats” (the list) and “Claim a Whombat”. Opening one works as the list's Open
 * (AP-64): straight in where this browser is let in, else Set up this device. Alone, or not on a managed Whombat, it
 * is the name as before.
 */
export function WhombatSwitcher({
  burrowName,
  homeBox = null,
}: {
  /** The open Whombat's name, or the open Home box's. */
  burrowName: string;
  /** The shared Home box open now (its pages have the same menu); null on a Whombat's pages. */
  homeBox?: string | null;
}) {
  const managed = useManaged();
  const hub = useHomeHub();
  const frameSwitch = useHomeFrameSwitch();
  // A Home box's own pages on app.whombat.com: the person's Whombats and homes, none of them open.
  if (frameSwitch && homeBox !== null)
    return <UnifiedSwitcher unified={frameSwitch} current={null} burrowName={burrowName} homeBox={homeBox} />;
  // app.whombat.com with several Whombats: All Whombats and each Whombat, with what waits there.
  if (managed?.unified && managed.page?.kind !== 'box')
    return (
      <UnifiedSwitcher
        unified={managed.unified}
        current={managed.applianceId}
        burrowName={burrowName}
        homeBox={homeBox}
      />
    );
  // In a Home box, or with Home boxes where the app holds one Whombat: this Whombat and the Home boxes.
  if (hub && (homeBox !== null || !managed))
    return <HomeBoxesMenu hub={hub} burrowName={burrowName} homeBox={homeBox} />;
  // The box's own page has no organization behind it: its menu is the account's Whombats, through the box.
  if (managed?.page?.kind === 'box') return <BoxWhombatMenu burrowName={burrowName} />;
  return <OrgSwitcher burrowName={burrowName} />;
}

/** “Add a box”: a Whombat or a Whombat Home, loaded when it opens. */
const AddBoxDialog = lazy(() =>
  import('../../features/homeBoxApp/AddBoxDialog').then((m) => ({ default: m.AddBoxDialog })),
);

/**
 * The name's menu where the app holds one Whombat and the person has Home boxes (or one is open): the Whombat, the
 * Home boxes, and Add a box.
 */
function HomeBoxesMenu({
  hub,
  burrowName,
  homeBox,
}: {
  hub: HomeBoxHub;
  burrowName: string;
  homeBox: string | null;
}) {
  const { tag: locale } = useWebI18n();
  const managed = useManaged();
  const openHomeBox = useOpenHomeBox();
  const navigate = useNavigate();
  const words = homeBoxAppWords(locale);
  const w = words.menu;
  const whombat = managed?.applianceName ?? hub.whombats()[0]?.name ?? burrowName;
  // No Whombat at all (the Home-only pages): no Whombat row, and the way back to the person's Whombats instead.
  const homeOnly = !managed && hub.whombats().length === 0;
  // In a Home box the Whombat that carries it isn't the open page: it says its state instead of “This Whombat”.
  const inHome = homeBox !== null;
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const menuId = useId();
  const choose = (go: () => void) => () => {
    setOpen(false);
    go();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: closes the menu on Esc from inside it
    <div
      className={styles.switcher}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        type="button"
        className={cx(styles.brand, styles.brandButton, open && styles.brandOpen)}
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={SWITCHER_COPY.label(burrowName)}
        onClick={() => setOpen((v) => !v)}
        data-whombat-switcher=""
      >
        {homeBox ? (
          <WhombatMark name={burrowName} home small />
        ) : (
          <WhombatLogo height={24} className={styles.logo} />
        )}
        <span className={styles.burrow}>{burrowName}</span>
        <Icon icon={ChevronDown} size={15} className={styles.brandChevron} />
      </button>
      {open && (
        <div id={menuId} className={cx(styles.whombats, styles.whombatsWide)}>
          {homeOnly ? null : <h2 className={styles.whombatsKicker}>{SWITCHER_COPY.kicker}</h2>}
          {homeOnly ? null : (
            <ul className={styles.whombatsList} aria-label="Whombats">
              <li>
                <button
                  type="button"
                  className={cx(styles.whombat, homeBox === null && styles.whombatHere)}
                  aria-current={homeBox === null ? 'true' : undefined}
                  data-whombat={managed?.applianceId ?? 'this'}
                  onClick={choose(() => {
                    if (homeBox !== null) void navigate({ to: '/' });
                  })}
                >
                  <WhombatMark name={whombat} online />
                  <span className={styles.whombatText}>
                    <b>{whombat}</b>
                    <small>{inHome ? unifiedWords(locale).switcher.online : BOX_MENU_TEXT.here}</small>
                  </span>
                  {homeBox === null ? <Icon icon={Check} size={15} className={styles.whombatTick} /> : null}
                </button>
              </li>
            </ul>
          )}
          <HomeBoxMenuRows
            current={homeBox}
            prefer={managed?.applianceId ?? null}
            onChoose={(box) => {
              setOpen(false);
              if (box !== homeBox) openHomeBox(box);
            }}
          />
          <hr className={styles.menuDivider} />
          <button type="button" className={styles.whombatAction} onClick={choose(() => setAdding(true))}>
            <Icon icon={Plus} size={15} />
            {w.add}
          </button>
          {homeOnly ? (
            <button
              type="button"
              className={styles.whombatAction}
              onClick={choose(() => void navigate({ to: '/' }))}
              data-home-only-whombats=""
            >
              <Icon icon={LayoutGrid} size={15} />
              {words.session.openWhombats}
            </button>
          ) : null}
        </div>
      )}
      {adding ? (
        <Suspense fallback={null}>
          <AddBoxDialog
            open
            onClose={() => setAdding(false)}
            // This page holds one Whombat: another one is added on the account site, as the box's own menu does.
            onAddWhombat={() => window.location.assign(accountSiteUrl(ADD_PAGE_PATH))}
          />
        </Suspense>
      ) : null}
    </div>
  );
}

/**
 * The name's menu while the app holds several Whombats (app.whombat.com, unified-app.md): the open Whombat's name (or
 * All Whombats) with a red count of what waits in the others, and a menu of All Whombats first, then each Whombat with
 * its letter, its state and what waits there for the person, the open one ticked; then adding one, the list and the
 * account. Choosing one opens it in this tab.
 */
export function UnifiedSwitcher({
  unified,
  current,
  burrowName,
  homeBox = null,
}: {
  unified: UnifiedSwitch;
  /** The open Whombat's device; null in All Whombats. */
  current: string | null;
  /** The open Whombat's name as its own page knows it (the open Home box's in a Home box). */
  burrowName?: string;
  /** The shared Home box open now; null on a Whombat's pages and in All Whombats. */
  homeBox?: string | null;
}) {
  const { tag: locale } = useWebI18n();
  const hub = useHomeHub();
  const [adding, setAdding] = useState(false);
  const inHome = homeBox !== null;
  const boxes = useSyncExternalStore(unified.subscribe, unified.snapshots, unified.snapshots);
  const menu = useMemo(() => unifiedSwitchMenu(boxes, current, locale), [boxes, current, locale]);
  // In a Home box the Whombat that carries it says its state (“Online”), as any other Whombat row does.
  const lines = useMemo(
    () => (inHome ? new Map(unifiedSwitchMenu(boxes, null, locale).rows.map((r) => [r.device, r])) : null),
    [inHome, boxes, locale],
  );
  const w = unifiedWords(locale).switcher;
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const name = inHome
    ? (burrowName ?? '')
    : current === null
      ? menu.all.label
      : (burrowName ?? menu.rows.find((r) => r.here)?.name ?? '');
  // In a Home box neither All Whombats nor a Whombat is the open page.
  const allHere = menu.all.here && !inHome;
  const buttonLabel = !inHome
    ? menu.buttonLabel
    : menu.elsewhere > 0
      ? `${w.label(name)} ${w.elsewhere(menu.elsewhere)}`
      : w.label(name);
  const choose = (go: () => void) => () => {
    setOpen(false);
    go();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  };
  const count = (n: number) =>
    n > 0 ? (
      <span className={cx(styles.count, styles.badge)} aria-hidden="true">
        {shortCount(n)}
      </span>
    ) : null;
  const tick = <Icon icon={Check} size={15} className={styles.whombatTick} />;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: closes the menu on Esc from inside it
    <div
      className={styles.switcher}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        type="button"
        className={cx(styles.brand, styles.brandButton, open && styles.brandOpen)}
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={buttonLabel}
        onClick={() => setOpen((v) => !v)}
        data-whombat-switcher=""
      >
        {inHome ? (
          <WhombatMark name={name} home small />
        ) : (
          <WhombatLogo height={24} className={styles.logo} />
        )}
        <span className={styles.burrow}>{name}</span>
        {menu.elsewhere > 0 ? (
          <span className={cx(styles.count, styles.badge)} aria-hidden="true" data-whombat-elsewhere="">
            {shortCount(menu.elsewhere)}
          </span>
        ) : null}
        <Icon icon={ChevronDown} size={15} className={styles.brandChevron} />
      </button>
      {open && (
        <div id={menuId} className={cx(styles.whombats, styles.whombatsWide)}>
          <h2 className={styles.whombatsKicker}>{w.kicker}</h2>
          <ul className={styles.whombatsList} aria-label={w.yourWhombats}>
            <li>
              <button
                type="button"
                className={cx(styles.whombat, allHere && styles.whombatHere)}
                aria-current={allHere ? 'true' : undefined}
                aria-label={menu.all.spoken}
                data-whombat="all"
                onClick={choose(() => {
                  if (!allHere) unified.openAll();
                })}
              >
                <WhombatMark name={menu.all.label} all />
                <span className={styles.whombatText}>
                  <b>{menu.all.label}</b>
                  <small>{menu.all.line}</small>
                </span>
                {allHere ? tick : count(menu.all.waiting)}
              </button>
            </li>
            {menu.rows.map((r) => {
              // Each Whombat's agent on its mark, so several Whombats' agents can be told apart.
              const agent = markAgentOf(boxes.find((b) => b.device === r.device));
              // In a Home box no Whombat is the open page, though one of them carries it.
              const here = r.here && !inHome;
              const line = lines?.get(r.device) ?? r;
              return (
                <li key={r.device}>
                  <button
                    type="button"
                    className={cx(styles.whombat, here && styles.whombatHere)}
                    aria-current={here ? 'true' : undefined}
                    aria-label={labelWithAgent(line.label, r.name, agent)}
                    data-whombat={r.device}
                    onClick={choose(() => {
                      if (here) return;
                      // Back from a Home box to the Whombat that carries it: its first page.
                      if (r.here) unified.open(r.device, '/');
                      else unified.open(r.device);
                    })}
                  >
                    <WhombatMark
                      name={r.name}
                      accent={r.accent}
                      online={r.online}
                      health={r.health}
                      agent={agent}
                    />
                    <span className={styles.whombatText}>
                      <b>{r.name}</b>
                      <small>{line.line}</small>
                    </span>
                    {here ? tick : count(r.waiting)}
                  </button>
                </li>
              );
            })}
          </ul>
          {hub ? (
            <HomeBoxMenuRows
              current={homeBox}
              prefer={current}
              onChoose={(box) => {
                setOpen(false);
                if (box !== homeBox) hub.open(box);
              }}
            />
          ) : null}
          {unified.add || hub || unified.manage || unified.account ? (
            <hr className={styles.menuDivider} />
          ) : null}
          {hub ? (
            // One way to add any box: a Whombat or a Whombat Home.
            <button type="button" className={styles.whombatAction} onClick={choose(() => setAdding(true))}>
              <Icon icon={Plus} size={15} />
              {homeBoxAppWords(locale).menu.add}
            </button>
          ) : unified.add ? (
            <button type="button" className={styles.whombatAction} onClick={choose(unified.add)}>
              <Icon icon={Plus} size={15} />
              {w.add}
            </button>
          ) : null}
          {unified.manage ? (
            <button type="button" className={styles.whombatAction} onClick={choose(unified.manage)}>
              <Icon icon={LayoutGrid} size={15} />
              {w.manage}
            </button>
          ) : null}
          {unified.account ? (
            <button type="button" className={styles.whombatAction} onClick={choose(unified.account)}>
              <Icon icon={CreditCard} size={15} />
              {w.account}
            </button>
          ) : null}
        </div>
      )}
      {adding ? (
        <Suspense fallback={null}>
          <AddBoxDialog
            open
            onClose={() => setAdding(false)}
            {...(unified.add && { onAddWhombat: unified.add })}
          />
        </Suspense>
      ) : null}
    </div>
  );
}

function OrgSwitcher({ burrowName }: { burrowName: string }) {
  const managed = useManaged();
  const whombats = managed?.whombats ?? null;
  const { tag: locale } = useWebI18n();
  // The person's homes show here too, after the organization's Whombats, and Add a box adds either kind.
  const hub = useHomeHub();
  const homes = useHomeRows(null, managed?.applianceId ?? null);
  const openHomeBox = useOpenHomeBox();
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const menuId = useId();
  const directory = useQuery({
    queryKey: ['managed', 'whombats', managed?.orgId ?? null],
    queryFn: () => (whombats ? whombats.list() : Promise.resolve([])),
    enabled: whombats !== null,
    staleTime: WHOMBATS_FRESH_MS,
  });
  const rows =
    whombats && managed && directory.data
      ? switcherRows(directory.data, { current: managed.applianceId, known: (d) => whombats.known(d) })
      : [];

  const brand = (
    <>
      <WhombatLogo height={24} className={styles.logo} />
      <span className={styles.burrow}>{burrowName}</span>
    </>
  );
  if (!whombats || !managed || (!showsSwitcher(rows) && homes.length === 0))
    return <div className={styles.brand}>{brand}</div>;

  const toggle = () => {
    if (!open) void directory.refetch();
    setOpen((v) => !v);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: closes the menu on Esc from inside it
    <div
      className={styles.switcher}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        type="button"
        className={cx(styles.brand, styles.brandButton, open && styles.brandOpen)}
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={SWITCHER_COPY.label(burrowName)}
        onClick={toggle}
        data-whombat-switcher=""
      >
        {brand}
        <Icon icon={ChevronDown} size={15} className={styles.brandChevron} />
      </button>
      {open && (
        <div id={menuId} className={styles.whombats}>
          <h2 className={styles.whombatsKicker}>{SWITCHER_COPY.kicker}</h2>
          <ul className={styles.whombatsList} aria-label="Whombats">
            {rows.map((r) => (
              <li key={r.device}>
                <button
                  type="button"
                  className={cx(styles.whombat, r.here && styles.whombatHere)}
                  aria-current={r.here ? 'true' : undefined}
                  data-whombat={r.device}
                  onClick={() => {
                    setOpen(false);
                    if (!r.here) whombats.open(r.appliance);
                  }}
                >
                  {r.setUp ? (
                    <span className={cx(styles.dot, styles.dotNew)} aria-hidden="true" />
                  ) : (
                    <StatusDot tone={r.online ? 'ok' : 'mut'} size={8} label={null} />
                  )}
                  <span className={styles.whombatText}>
                    <b>{r.name}</b>
                    <small>{r.meta}</small>
                  </span>
                  {r.here && <Icon icon={Check} size={15} className={styles.whombatTick} />}
                </button>
              </li>
            ))}
          </ul>
          {hub ? (
            <HomeBoxMenuRows
              current={null}
              prefer={managed.applianceId}
              onChoose={(box) => {
                setOpen(false);
                openHomeBox(box);
              }}
            />
          ) : null}
          <hr className={styles.menuDivider} />
          <button
            type="button"
            className={styles.whombatAction}
            onClick={() => {
              setOpen(false);
              managed.switchAppliance();
            }}
          >
            <Icon icon={LayoutGrid} size={15} />
            {SWITCHER_COPY.all}
          </button>
          <button
            type="button"
            className={styles.whombatAction}
            onClick={() => {
              setOpen(false);
              if (hub) setAdding(true);
              else whombats.claim();
            }}
          >
            <Icon icon={Plus} size={15} />
            {hub ? homeBoxAppWords(locale).menu.add : SWITCHER_COPY.claim}
          </button>
        </div>
      )}
      {adding ? (
        <Suspense fallback={null}>
          <AddBoxDialog open onClose={() => setAdding(false)} onAddWhombat={() => whombats.claim()} />
        </Suspense>
      ) : null}
    </div>
  );
}

/** The box's Link state and its account's other Whombats change rarely; the menu asks again each time it opens. */
const BOX_MENU_FRESH_MS = 60_000;

/**
 * The name at the top of the sidebar on a box's own page (docs/app/decisions/account-home.md): while the box has
 * Whombat Link it opens YOUR WHOMBATS, this one ticked, the account's other Whombats (each opens at its own address,
 * in this tab), “All Whombats” and “Add a Whombat” on the account site. Without Link it is the name as before: there
 * is no account to go back to.
 */
function BoxWhombatMenu({ burrowName }: { burrowName: string }) {
  const { session } = useAppServices();
  const [open, setOpen] = useState(false);
  const menuId = useId();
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
  const rows = boxMenuRows(others.data ?? []);

  const brand = (
    <>
      <WhombatLogo height={24} className={styles.logo} />
      <span className={styles.burrow}>{burrowName}</span>
    </>
  );
  if (!linked) return <div className={styles.brand}>{brand}</div>;

  const toggle = () => {
    if (!open) void others.refetch();
    setOpen((v) => !v);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: closes the menu on Esc from inside it
    <div
      className={styles.switcher}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        type="button"
        className={cx(styles.brand, styles.brandButton, open && styles.brandOpen)}
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={BOX_MENU_TEXT.label(burrowName)}
        onClick={toggle}
        data-whombat-switcher=""
      >
        {brand}
        <Icon icon={ChevronDown} size={15} className={styles.brandChevron} />
      </button>
      {open && (
        <div id={menuId} className={styles.whombats}>
          <h2 className={styles.whombatsKicker}>{BOX_MENU_TEXT.kicker}</h2>
          <ul className={styles.whombatsList} aria-label="Whombats">
            <li>
              <span className={cx(styles.whombat, styles.whombatHere)} aria-current="true">
                <StatusDot tone="ok" size={8} label={null} />
                <span className={styles.whombatText}>
                  <b>{burrowName}</b>
                  <small>{BOX_MENU_TEXT.here}</small>
                </span>
                <Icon icon={Check} size={15} className={styles.whombatTick} />
              </span>
            </li>
            {rows.map((r) => (
              <li key={r.device}>
                {r.url ? (
                  <a
                    className={styles.whombat}
                    href={r.url}
                    data-whombat={r.device}
                    aria-label={BOX_MENU_TEXT.opensElsewhere(r.name)}
                  >
                    <StatusDot tone={r.tone} size={8} label={null} />
                    <span className={styles.whombatText}>
                      <b>{r.name}</b>
                      <small>{r.text}</small>
                    </span>
                    <Icon icon={ArrowUpRight} size={15} className={styles.whombatOut} />
                  </a>
                ) : (
                  <span className={cx(styles.whombat, styles.whombatOff)} data-whombat={r.device}>
                    <StatusDot tone={r.tone} size={8} label={null} />
                    <span className={styles.whombatText}>
                      <b>{r.name}</b>
                      <small>{r.text}</small>
                    </span>
                  </span>
                )}
              </li>
            ))}
          </ul>
          <hr className={styles.menuDivider} />
          <a className={styles.whombatAction} href={accountSiteUrl('/')}>
            <Icon icon={LayoutGrid} size={15} />
            {BOX_MENU_TEXT.all}
            <Icon icon={ArrowUpRight} size={15} className={styles.whombatOut} />
          </a>
          <a className={styles.whombatAction} href={accountSiteUrl(ADD_PAGE_PATH)}>
            <Icon icon={Plus} size={15} />
            {BOX_MENU_TEXT.add}
            <Icon icon={ArrowUpRight} size={15} className={styles.whombatOut} />
          </a>
        </div>
      )}
    </div>
  );
}
