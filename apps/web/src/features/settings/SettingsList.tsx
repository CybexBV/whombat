/** Browse common settings, or search every page available on this Whombat. */

import { Link } from '@tanstack/react-router';
import { WhombatLogo } from '@whombat/brand/logo';
import {
  matchSettingsPages,
  matchSettingsShortcuts,
  SETTINGS_HEADINGS,
  SETTINGS_PAGE_LIST,
  type SettingsPageId,
  type SettingsShortcut,
  settingsHeadingWords,
  settingsListWords,
  settingsMenuPages,
  settingsPageWords,
  settingsParentPage,
} from '@whombat/client';
import { type WhombatAction, type WhombatPart, whombatOverview } from '@whombat/client/managed';
import { useTheAgent } from '@whombat/client/react';
import { ChevronRight, Moon, Search, Sun } from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { useAppServices } from '../../app/providers';
import { intentHandlers } from '../../app/routing/prefetch';
import { useTheme } from '../../app/theme';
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
  const { tag, t } = useWebI18n();
  const { words } = useTheAgent(burrow);
  const list = useLocaleWords(settingsListWords);
  const headings = useMemo(() => settingsHeadingWords(words.name, tag), [words.name, tag]);
  const pageWords = useMemo(() => settingsPageWords(words.name, tag, member), [words.name, tag, member]);
  const [query, setQuery] = useState('');
  const ids = useId();
  const searching = query.trim() !== '';
  const matched = searching ? matchSettingsPages(pages, pageWords, query) : settingsMenuPages(pages);
  const selected = current && !searching ? settingsParentPage(current) : current;
  const row = (
    page: SettingsPageId,
  ): { page: SettingsPageId; title: string; target?: SettingsShortcut['target'] } => ({
    page,
    title: pageWords[page].title,
  });
  const shortcuts = [
    ...matchSettingsShortcuts(pages, words.name, query, tag),
    ...matched.filter((id) => settingsParentPage(id) !== id).map(row),
  ];
  const sections = [
    { key: 'shortcuts', title: t('settings.shortcuts'), rows: shortcuts },
    ...SETTINGS_HEADINGS.map((heading) => ({
      key: heading,
      title: headings[heading],
      rows: SETTINGS_PAGE_LIST.filter(
        (p) => p.heading === heading && matched.includes(p.id) && settingsParentPage(p.id) === p.id,
      ).map((p) => row(p.id)),
    })),
  ];
  // The list's title is the page's heading only while no page sits beside it.
  const Title = current ? 'p' : 'h1';
  return (
    <nav className={l.list} aria-label={list.pagesLabel} data-settings-list="">
      <div className={l.titleBar}>
        <Title className={l.listTitle}>
          <WhombatLogo height={26} />
          {list.title}
        </Title>
        {!current && <ThemeButton />}
      </div>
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
      {searching && matched.length === 0 && !shortcuts.length ? (
        <p className={l.empty} role="status">
          {list.noMatch(query.trim())}
        </p>
      ) : null}
      {sections.map(({ key: heading, title, rows }) => {
        if (rows.length === 0) return null;
        return (
          <section key={heading} aria-labelledby={`${ids}-${heading}`}>
            <SectionLabel as="h2" size="sm" id={`${ids}-${heading}`} className={l.heading}>
              {title}
            </SectionLabel>
            <ul className={l.group}>
              {rows.map(({ page: id, target, title }) => (
                <li key={target ?? id}>
                  <Link
                    to="/settings"
                    search={
                      {
                        tab: id,
                        part: target === 'memory' || target === 'audit' ? target : undefined,
                      } as never
                    }
                    hash={target === 'model' ? 'model-preferences' : target === 'quiet' ? target : undefined}
                    className={l.row}
                    aria-current={!target && id === selected ? 'page' : undefined}
                    onClick={() => setQuery('')}
                    data-settings-row={target ?? id}
                    // About to be opened: the page's code and words are fetched.
                    {...intentHandlers(`settings:${id}`, () => preloadSettingsPage(id))}
                  >
                    <span className={l.tile} aria-hidden="true">
                      <Icon icon={SETTINGS_PAGE_ICONS[id]} size={18} />
                    </span>
                    <span className={l.rowText}>
                      <span className={l.rowTitle}>{title}</span>
                      {searching && (
                        <span className={l.rowLine}>{target ? pageWords[id].title : pageWords[id].line}</span>
                      )}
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

export function ThemeButton() {
  const { theme, toggleTheme } = useTheme();
  const { t } = useWebI18n();
  const dark = theme === 'dark';
  const label = t(dark ? 'settings.useLight' : 'settings.useDark');
  return (
    <button type="button" className={l.themeButton} aria-label={label} title={label} onClick={toggleTheme}>
      <Icon icon={dark ? Sun : Moon} size={19} />
    </button>
  );
}
