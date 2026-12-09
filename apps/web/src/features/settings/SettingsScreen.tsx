import { Link, useLocation } from '@tanstack/react-router';
import {
  hasLooksAhead,
  type SettingsDetail,
  type SettingsPageId,
  settingsDetailsHere,
  settingsDetailWords,
  settingsListWords,
  settingsPagesHere,
  settingsPageWords,
} from '@whombat/client';
import { financeSettingsShown } from '@whombat/client/finance';
import { homeBoxSettingsShown } from '@whombat/client/home-box';
import {
  placeNewsShown,
  useHostInfo,
  useMyRole,
  useSessionProtocol,
  useTheAgent,
} from '@whombat/client/react';
import { CHANNEL_ACCESS_MINOR, MEMBERS_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { lazy, type ReactNode, Suspense, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useAppServices } from '../../app/providers';
import { cx } from '../../components/cx';
import { SkeletonRows } from '../../components/ListState';
import { useWebI18n } from '../../i18n/provider';
import { useLocaleWords } from '../../i18n/words';
import type { ScreenPart } from '../desk/screenTab';
import { BackLabel } from './Place';
import l from './SettingsLayout.module.css';
import { SettingsList } from './SettingsList';
import { SettingsPageBody } from './SettingsPages';
import { useScreenPart } from './screenPart';
import { settingsChunks } from './settingsChunks';

/** Usage, a place of its own at Settings' address: its code only once it is opened. */
const UsageScreen = lazy(() => settingsChunks.usage().then((m) => ({ default: m.UsageScreen })));

/** Phone app's line under its title: what the app is for (on a phone's own screen, getting it there first). */
const PhoneAppIntro = lazy(() =>
  settingsChunks.phone().then(({ PhoneAppSub, usePhoneAppSources }) => ({
    default: function PhoneAppIntro() {
      const { signIn } = usePhoneAppSources();
      return <PhoneAppSub qr={signIn !== null} />;
    },
  })),
);

export interface SettingsScreenProps {
  burrow: string;
  /** `?tab=`: the open page; null for `/settings` alone (Profile beside the list on a wide screen, the list on a phone). */
  page: SettingsPageId | null;
  /** `&part=`: a detail page of the open page, or a Screens part. */
  part?: string | undefined;
  /** What {Name} may do: the key row to show (`&key=`, a skill's “Turn on …” link). */
  agentKey?: string | undefined;
  /** Screens: a screen's own page (`&screen=`); the list without. */
  screen?: string | undefined;
  /** Usage's address (`?tab=advanced&part=spend`): a place of its own, without the list. */
  usage?: boolean;
  /** Opens another part of Screens (replaces `&part=`). */
  onScreenPartChange?: (part: ScreenPart) => void;
  /** Opens a screen's page, or the list (`undefined`). */
  onScreenChange?: (screen: string | undefined) => void;
  /** *Edit layout*: opens the editor's page. */
  onEditLayout?: (screen: string) => void;
}

/** A phone's width: the app's own breakpoint, where the list and the page take turns. */
const PHONE = '(max-width: 720px)';

const phoneQuery = () =>
  typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(PHONE) : null;

function usePhoneWidth(): boolean {
  const [phone, setPhone] = useState(() => phoneQuery()?.matches ?? false);
  useEffect(() => {
    const query = phoneQuery();
    if (!query) return;
    const change = () => setPhone(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return phone;
}

/** How long a link's `#anchor` is looked for while its section loads (`#passkeys`, `#set-up`). */
const ANCHOR_WAIT_MS = 4_000;

/**
 * Scrolls to the address's `#anchor` once its section is on the page — sections load after the page, so it is looked
 * for a little while (a MutationObserver, then given up) — and again whenever the hash or the page changes.
 */
function useAnchorScroll(place: string) {
  const hash = useLocation({ select: (loc) => loc.hash });
  // biome-ignore lint/correctness/useExhaustiveDependencies: a redirect lands on a new page with its hash: scroll then too
  useEffect(() => {
    const id = hash.replace(/^#/, '');
    if (!id) return;
    const scroll = () => {
      const el = document.getElementById(id);
      if (!el) return false;
      el.scrollIntoView?.({ block: 'start' });
      return true;
    };
    if (scroll()) return;
    const observer = new MutationObserver(() => {
      if (scroll()) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const timer = setTimeout(() => observer.disconnect(), ANCHOR_WAIT_MS);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [hash, place]);
}

/** Which pages and details this Whombat has: Shared links on a box, News and weather and Screens where they apply. */
export function useSettingsHere(burrow: string, asked: SettingsPageId | null) {
  const { managed } = useAppServices();
  const protocol = useSessionProtocol();
  // A member has their own pages only; the owner has People on a Whombat with members.
  const role = useMyRole(burrow);
  const member = role.role === 'member';
  // People: the owner's on a Whombat with members; an admin's too where the Whombat knows admins.
  const admin = member && role.admin && protocolAtLeast(protocol, CHANNEL_ACCESS_MINOR);
  const people =
    role.known && (!member || admin) && managed !== null && protocolAtLeast(protocol, MEMBERS_MINOR);
  const screens = useScreenPart(burrow, asked === 'screens', !member);
  const host = useHostInfo(member ? null : { params: { burrow } });
  const news = placeNewsShown(protocol);
  const looksAhead = hasLooksAhead(protocol);
  const services = host.data ? !!host.data.services : undefined;
  // Settings → Finance: the owner's, on or off, on a box that speaks Finance (it is where Finance is turned on).
  const isOwner = role.known && role.role === 'owner';
  const finance = financeSettingsShown({ protocol, owner: isOwner });
  // Settings → Whombat Home: the owner's, paired or not, on a box that speaks it (it is where a Home box is paired).
  const homeBox = homeBoxSettingsShown({ protocol, owner: isOwner });
  return useMemo(
    () => ({
      pages: settingsPagesHere({
        managed: managed !== null,
        news,
        screens: screens.shown,
        people,
        member,
        admin,
        finance,
        software: isOwner,
        homeBox,
      }),
      details: (page: SettingsPageId) => settingsDetailsHere(page, { looksAhead, services, member }),
      screens: screens.screens,
      member,
    }),
    [
      managed,
      news,
      screens.shown,
      screens.screens,
      looksAhead,
      services,
      people,
      member,
      admin,
      finance,
      isOwner,
      homeBox,
    ],
  );
}

/**
 * Settings (docs/decisions/settings-pages.md): one list of pages under four headings — You, the assistant by its name,
 * Connected and This Whombat — each setting on one of them. On a wide content area the list sits beside the open page
 * (`/settings` alone opens Profile, marked current); at a phone's width `/settings` is the list and a page has “Back to
 * Settings”. A detail page (`&part=`, opened from a row with a chevron) has “Back to” its page. A page this Whombat
 * doesn't have (News and weather where it isn't answered) opens the list, as `/settings` does. Usage keeps its address
 * here and is a place of its own. Every action is a signed event through the commit-pipeline API, never a direct write.
 */
export function SettingsScreen({
  burrow,
  page,
  part,
  agentKey,
  screen,
  usage = false,
  onScreenPartChange,
  onScreenChange,
  onEditLayout,
}: SettingsScreenProps) {
  const phone = usePhoneWidth();
  const here = useSettingsHere(burrow, page);
  const open = page && here.pages.includes(page) ? page : null;
  const shown: SettingsPageId | null = open ?? (phone ? null : 'profile');
  const detail =
    shown && shown !== 'screens' && part && (here.details(shown) as readonly string[]).includes(part)
      ? (part as SettingsDetail)
      : undefined;
  useAnchorScroll(`${shown}:${detail ?? ''}`);
  if (usage)
    return (
      <Suspense fallback={<PageLoading />}>
        <UsageScreen burrow={burrow} />
      </Suspense>
    );
  return (
    <div className={l.split} data-screen="settings" data-settings-page={shown ?? 'list'}>
      {phone && shown ? null : (
        <SettingsList burrow={burrow} pages={here.pages} current={shown} member={here.member} />
      )}
      {shown ? (
        <PagePane burrow={burrow} page={shown} detail={detail} phone={phone}>
          <SettingsPageBody
            burrow={burrow}
            page={shown}
            detail={detail}
            details={here.details(shown)}
            screens={here.screens}
            agentKey={agentKey}
            screenPart={shown === 'screens' ? part : undefined}
            screen={screen}
            onScreenPartChange={onScreenPartChange}
            onScreenChange={onScreenChange}
            onEditLayout={onEditLayout}
          />
        </PagePane>
      ) : null}
    </div>
  );
}

/**
 * The open page: its way back (to Settings at a phone's width, to its page from a detail page), its title and line,
 * then its sections. Opening another page moves the focus to its title, so a keyboard or a screen reader starts there.
 */
function PagePane({
  burrow,
  page,
  detail,
  phone,
  children,
}: {
  burrow: string;
  page: SettingsPageId;
  detail: SettingsDetail | undefined;
  phone: boolean;
  children: ReactNode;
}) {
  const { tag } = useWebI18n();
  const { words } = useTheAgent(burrow);
  const member = useMyRole(burrow).role === 'member';
  const pages = useMemo(() => settingsPageWords(words.name, tag, member), [words.name, tag, member]);
  const details = useMemo(() => settingsDetailWords(words.name, tag), [words.name, tag]);
  const list = useLocaleWords(settingsListWords);
  const titleId = useId();
  const title = detail ? details[detail].title : pages[page].title;
  const line: ReactNode =
    detail === 'phone' ? (
      <Suspense fallback={null}>
        <PhoneAppIntro />
      </Suspense>
    ) : detail ? (
      details[detail].line
    ) : (
      pages[page].line
    );
  const heading = useRef<HTMLHeadingElement>(null);
  const opened = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another page or detail moves the focus, not the first one
  useEffect(() => {
    if (opened.current) heading.current?.focus({ preventScroll: true });
    opened.current = true;
  }, [page, detail]);
  return (
    <section className={l.pane} aria-labelledby={titleId} data-settings-pane={page}>
      <div className={cx(l.page, page === 'screens' && l.pageWide)}>
        <div className={l.head}>
          {detail ? (
            <Link to="/settings" search={{ tab: page } as never} className={l.back} data-settings-back="page">
              <BackLabel>{list.backTo(pages[page].title)}</BackLabel>
            </Link>
          ) : phone ? (
            <Link to="/settings" className={l.back} data-settings-back="list">
              <BackLabel>{list.backTo(list.title)}</BackLabel>
            </Link>
          ) : null}
          <h1 id={titleId} ref={heading} tabIndex={-1} className={l.title}>
            {title}
          </h1>
          {line ? <p className={l.line}>{line}</p> : null}
        </div>
        {/* A page in a chunk not fetched yet: its title stays, its sections wait under a quiet skeleton. */}
        <Suspense fallback={<PageLoading />}>{children}</Suspense>
      </div>
    </section>
  );
}

/** A page's sections while its chunk is on its way. */
function PageLoading() {
  return (
    <div aria-busy="true" data-settings-loading="">
      <SkeletonRows count={4} lines={2} />
    </div>
  );
}
