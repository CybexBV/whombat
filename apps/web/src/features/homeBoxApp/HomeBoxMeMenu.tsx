/**
 * The person at the foot of a home's pages (docs/decisions/multi-box.md): their face, name and role, a button that opens
 * a small menu above it, as a Whombat's account menu does: People with their role there, the theme, the language, then
 * Account and billing and Sign out where the place holding the pages gives them (`frameAccount.ts`). Someone with only
 * a home reaches all of these here, as there is no Whombat around it.
 */
import { Link } from '@tanstack/react-router';
import { initialsFor, toneFor } from '@whombat/avatars';
import { HumanAvatar } from '@whombat/avatars/react';
import { THEME_CHOICES, type ThemeChoice } from '@whombat/client';
import { fillWords, type HomeBoxAppWords, type HomeRole } from '@whombat/client/home-box-app';
import { accountPageWords } from '@whombat/client/managed';
import { LANGUAGE_NATIVE_NAMES, type Language, SUPPORTED_LANGUAGES } from '@whombat/core/i18n';
import { ChevronRight, CreditCard, LogIn, LogOut, type LucideIcon, Monitor, Moon, Sun } from 'lucide-react';
import { type KeyboardEvent, useId, useMemo, useState } from 'react';
import side from '../../app/shell/AssistantSidebar.module.css';
import { useTheme } from '../../app/theme';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { SegmentedControl } from '../../components/SegmentedControl';
import { storedLocaleOf } from '../../i18n/locale';
import { useWebI18n, useWebLocaleControl } from '../../i18n/provider';
import { useThemeWords } from '../../i18n/words';
import { useHomeFrameAccount } from './frameAccount';
import styles from './HomeBoxShell.module.css';

const THEME_ICONS: Record<ThemeChoice, LucideIcon> = { light: Sun, dark: Moon, system: Monitor };

export interface HomeYou {
  person: string;
  name: string;
  role: HomeRole;
}

export function HomeBoxMeMenu({
  you,
  home,
  base,
  w,
}: {
  you: HomeYou;
  home: string;
  base: string;
  w: HomeBoxAppWords;
}) {
  const { tag } = useWebI18n();
  const a = useMemo(() => accountPageWords(tag), [tag]);
  const account = useHomeFrameAccount();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const role = w.roles[you.role];
  const close = () => setOpen(false);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  };
  const face = <HumanAvatar initials={initialsFor(you.name)} tone={toneFor(you.person)} size={32} />;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: closes the menu on Esc from inside it
    <div
      className={side.me}
      onKeyDown={onKeyDown}
      onMouseDown={(event) => {
        // Pressing a label blurs the menu before the browser clicks its radio.
        // Keep focus inside until that click can choose the theme or language.
        if (
          event.target instanceof Element &&
          event.target.closest('label')?.control instanceof HTMLInputElement
        )
          event.preventDefault();
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      {open ? (
        <div id={menuId} className={side.menu} data-home-account-menu="">
          <Link to={`${base}/people` as never} className={side.who} onClick={close} data-home-menu="people">
            <HumanAvatar initials={initialsFor(you.name)} tone={toneFor(you.person)} size={36} />
            <span className={side.whoText}>
              <b>{you.name}</b>
              <span>{a.frame.people(role)}</span>
            </span>
            <Icon icon={ChevronRight} size={16} className={side.whoChevron} />
          </Link>
          <ThemeChoices />
          <LanguageChoices label={a.frame.language} />
          {account ? (
            <>
              <hr className={side.menuDivider} />
              <button
                type="button"
                className={side.menuItem}
                data-home-menu="account"
                onClick={() => {
                  close();
                  account.onAccount();
                }}
              >
                <Icon icon={account.signedIn ? CreditCard : LogIn} size={16} className={side.menuIcon} />
                {account.signedIn ? a.frame.account : a.frame.signIn}
              </button>
              {account.onSignOut ? (
                <button
                  type="button"
                  className={side.menuItem}
                  data-home-menu="sign-out"
                  onClick={account.onSignOut}
                >
                  <Icon icon={LogOut} size={16} className={side.menuIcon} />
                  {a.frame.signOut}
                </button>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
      <button
        type="button"
        className={cx(side.user, styles.meLink)}
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={fillWords(w.nav.you, { name: you.name, role, home })}
        data-homebox-me=""
        data-role={you.role}
        onClick={() => setOpen((v) => !v)}
      >
        {face}
        <span className={side.userText}>
          <b>{you.name}</b>
          <small>{role}</small>
        </span>
      </button>
    </div>
  );
}

/** Light · Dark · Auto, as in a Whombat's account menu: kept on this device; the menu stays open so the change shows. */
function ThemeChoices() {
  const words = useThemeWords();
  const { choice, setChoice } = useTheme();
  return (
    <SegmentedControl
      label={words.title}
      value={choice}
      onChange={setChoice}
      variant="soft"
      className={side.theme}
      options={THEME_CHOICES.map((value) => ({
        value,
        label: (
          <>
            <Icon icon={THEME_ICONS[value]} size={14} />
            {words.choices[value]}
          </>
        ),
      }))}
    />
  );
}

/** English · Nederlands, each in its own language, for this browser: a home keeps no language of the person's. */
function LanguageChoices({ label }: { label: string }) {
  const control = useWebLocaleControl();
  const { language } = useWebI18n();
  if (!control) return null;
  return (
    <SegmentedControl
      label={label}
      value={language}
      onChange={(next: Language) => control.setLocale(storedLocaleOf(next))}
      variant="soft"
      className={cx(side.theme, styles.language)}
      options={SUPPORTED_LANGUAGES.map((value) => ({
        value,
        label: <span lang={value}>{LANGUAGE_NATIVE_NAMES[value]}</span>,
      }))}
    />
  );
}
