/**
 * Settings' list (docs/decisions/settings-pages.md): its title, “Search settings” filtering the rows as you type (a
 * page's name, its line and its own search terms, the older names among them), what needs you above the headings (one
 * row each, the worst first, opening the page that fixes it), then the four headings with their pages: an icon tile,
 * the page's name, one line on what it holds, and a chevron where the page doesn't sit beside the list.
 */
import { Link } from '@tanstack/react-router';
import {
  matchSettingsPages,
  SETTINGS_HEADINGS,
  SETTINGS_PAGE_LIST,
  type SettingsPageId,
  settingsHeadingWords,
  settingsListWords,
  settingsPageWords,
} from '@whombat/client';
import { type WhombatAction, type WhombatPart, whombatOverview } from '@whombat/client/managed';
import { useTheAgent } from '@whombat/client/react';
import { ChevronRight, Search } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { useAppServices } from '../../app/providers';
import { intentHandlers } from '../../app/routing/prefetch';
import { Icon } from '../../components/Icon';
import { Input } from '../../components/Input';
import { SectionLabel } from '../../components/SectionLabel';
import { StatusDot } from '../../components/StatusDot';
import { DESK_TEXT } from '../../i18n/clientWords';
import { currentLocale, useWebI18n } from '../../i18n/provider';
import { useLocaleWords } from '../../i18n/words';
import { useBackupPasskeyTap } from '../../managed/backupPasskey';
import { useDeskUnlockHere } from '../desk/useDeskHere';
import { useApplianceStatus } from './applianceStatus';
import l from './SettingsLayout.module.css';
import { preloadSettingsPage } from './settingsChunks';
import { SETTINGS_PAGE_ICONS } from './settingsIcons';

/** A place in Settings: a page, and a place on it. */
export interface SettingsTarget {
  page: SettingsPageId;
  hash?: string;
}

/** Where the older This Whombat's parts are now, for what needs you and At a glance. */
export function whombatPartPage(part: WhombatPart): SettingsPageId {
  switch (part) {
    case 'backups':
      return 'backups';
    case 'devices':
      return 'security';
    case 'access':
      return 'may';
    case 'about':
      return 'updates';
    default:
      return 'status';
  }
}

/** The page (and place) that fixes a thing that needs you, by its button on the Overview before. */
export function needTarget(action: WhombatAction | undefined, part: WhombatPart): SettingsTarget {
  switch (action) {
    case 'setUpBackups':
      return { page: 'backups', hash: 'set-up' };
    case 'openBackups':
    case 'saveKit':
      return { page: 'backups' };
    case 'openDevices':
      return { page: 'security' };
    case 'setUpPasskey':
      return { page: 'security', hash: 'passkeys' };
    default:
      return { page: whombatPartPage(part) };
  }
}

interface NeedsItem {
  key: string;
  dot: 'bad' | 'warn' | 'mut' | 'ok';
  title: string;
  target: SettingsTarget;
}

/**
 * What needs you, as This Whombat's Overview listed it under NEEDS YOU, worst first: the screen asking to unlock
 * first, then backups that aren't set up or are failing and the passkey to set up. Nothing while the box hasn't
 * answered yet, so rows come in once.
 */
function useSettingsNeeds(burrow: string, agent: string): NeedsItem[] {
  const { managed } = useAppServices();
  const appliance = useApplianceStatus();
  const passkey = useBackupPasskeyTap();
  const passkeys = passkey?.view ?? null;
  const asking = useDeskUnlockHere(burrow).request !== null;
  return useMemo(() => {
    const desk: NeedsItem[] = asking
      ? [{ key: 'desk', dot: 'warn', title: DESK_TEXT.unlock.title, target: { page: 'status' } }]
      : [];
    if (!managed) return desk;
    const overview = whombatOverview({
      status: appliance.status,
      devices: null,
      passkeys,
      access: null,
      agent,
      locale: currentLocale(),
    });
    return [
      ...desk,
      ...overview.needsYou.map((item) => ({
        key: item.key,
        dot: item.dot,
        title: item.title,
        target: needTarget(item.action, item.part),
      })),
    ];
  }, [managed, appliance.status, passkeys, asking, agent]);
}

interface SettingsListProps {
  burrow: string;
  /** The pages this Whombat has, in order. */
  pages: readonly SettingsPageId[];
  /** The page beside the list, marked current; null at a phone's width with the list alone. */
  current: SettingsPageId | null;
  /** A member's list: their own pages, each line saying what it holds for them, and nothing about the box. */
  member?: boolean;
}

const NO_NEEDS: NeedsItem[] = [];

export function SettingsList(props: SettingsListProps) {
  return props.member ? <SettingsListView {...props} needs={NO_NEEDS} /> : <OwnerSettingsList {...props} />;
}

/** The owner's list, with what needs them on top (the box's status, the screen's unlock, the passkey). */
function OwnerSettingsList(props: SettingsListProps) {
  const { words } = useTheAgent(props.burrow);
  const needs = useSettingsNeeds(props.burrow, words.name);
  return <SettingsListView {...props} needs={needs} />;
}

function SettingsListView({
  burrow,
  pages,
  current,
  member = false,
  needs,
}: SettingsListProps & { needs: NeedsItem[] }) {
  const { tag } = useWebI18n();
  const { words } = useTheAgent(burrow);
  const list = useLocaleWords(settingsListWords);
  const headings = useMemo(() => settingsHeadingWords(words.name, tag), [words.name, tag]);
  const pageWords = useMemo(() => settingsPageWords(words.name, tag, member), [words.name, tag, member]);
  const [query, setQuery] = useState('');
  const ids = useId();
  const matched = matchSettingsPages(pages, pageWords, query);
  const searching = query.trim() !== '';
  // The list's title is the page's heading only while no page sits beside it.
  const Title = current ? 'p' : 'h1';
  return (
    <nav className={l.list} aria-label={list.pagesLabel} data-settings-list="">
      <Title className={l.listTitle}>{list.title}</Title>
      <div className={l.search}>
        <span className={l.searchIcon} aria-hidden="true">
          <Icon icon={Search} size={16} />
        </span>
        <Input
          type="search"
          className={l.searchField}
          aria-label={list.search}
          placeholder={list.search}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          data-settings-search=""
        />
      </div>
      {needs.length > 0 && !searching ? (
        <ul className={l.needs} data-settings-needs="">
          {needs.map((item) => (
            <li key={item.key}>
              <Link
                to="/settings"
                search={{ tab: item.target.page } as never}
                hash={item.target.hash}
                className={l.need}
                data-settings-need={item.key}
                {...intentHandlers(`settings:${item.target.page}`, () =>
                  preloadSettingsPage(item.target.page),
                )}
              >
                <StatusDot tone={item.dot} size={8} label={null} />
                <span className={l.needText}>{item.title}</span>
                <Icon icon={ChevronRight} size={15} />
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {searching && matched.length === 0 ? (
        <p className={l.empty} role="status">
          {list.noMatch(query.trim())}
        </p>
      ) : null}
      {SETTINGS_HEADINGS.map((heading) => {
        const rows = SETTINGS_PAGE_LIST.filter((p) => p.heading === heading && matched.includes(p.id));
        if (rows.length === 0) return null;
        return (
          <section key={heading} aria-labelledby={`${ids}-${heading}`}>
            <SectionLabel as="h2" size="sm" id={`${ids}-${heading}`} className={l.heading}>
              {headings[heading]}
            </SectionLabel>
            <ul className={l.group}>
              {rows.map(({ id }) => (
                <li key={id}>
                  <Link
                    to="/settings"
                    search={{ tab: id } as never}
                    className={l.row}
                    aria-current={id === current ? 'page' : undefined}
                    data-settings-row={id}
                    // About to be opened: the page's code and words are fetched.
                    {...intentHandlers(`settings:${id}`, () => preloadSettingsPage(id))}
                  >
                    <span className={l.tile} aria-hidden="true">
                      <Icon icon={SETTINGS_PAGE_ICONS[id]} size={16} />
                    </span>
                    <span className={l.rowText}>
                      <span className={l.rowTitle}>{pageWords[id].title}</span>
                      <span className={l.rowLine}>{pageWords[id].line}</span>
                    </span>
                    <span className={l.chevron} aria-hidden="true">
                      <Icon icon={ChevronRight} size={16} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </nav>
  );
}
