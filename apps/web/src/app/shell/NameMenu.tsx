/**
 * The name at the top of the sidebar and its menu, drawn from the one model (`boxMenu`, docs/decisions/multi-box.md):
 * the open box's mark, its name, a count of what waits on the person's other boxes and a chevron; under it YOUR
 * WHOMBATS (All Whombats first, with two or more), YOUR HOMES, then Add a box, Manage and Account & billing. Every
 * place on the web draws its menu here: a Whombat, All Whombats, a home, a box's own page, a Home-only person. Each
 * place brings its own data and what a row does; Esc and focus leaving close it.
 */
import { WhombatLogo } from '@whombat/brand/logo';
import type { HomeSwitchRow } from '@whombat/client/home-box-app';
import type { BoxMenu, MenuWhombatRow } from '@whombat/client/unified';
import { shortCount } from '@whombat/client/unified';
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  CreditCard,
  LayoutGrid,
  type LucideIcon,
  Plus,
  X,
} from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useId, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { HomeRowMark } from '../../features/homeBoxApp/homeHubContext';
import { labelWithAgent, type MarkAgent, WhombatMark } from '../../features/unified/WhombatMark';
import styles from './AssistantSidebar.module.css';

/** What an action does: run something here, or go to an address (another site's opens in its own place). */
export type MenuAct = (() => void) | { href: string; external?: boolean };

/** What a Whombat's row does and draws beyond the model: where it opens and the assistant in its spoken label. */
export interface MenuWhombatWay {
  open?: MenuAct;
  agent?: MarkAgent | null;
  /** This device isn't let in there yet: a new dot instead of the state dot. */
  setUp?: boolean;
}

export interface NameMenuProps {
  menu: BoxMenu;
  /** Runs each time the menu opens: read the list again, look at the homes. */
  onOpen?: () => void;
  whombat: (row: MenuWhombatRow) => MenuWhombatWay;
  onAll?: () => void;
  onHome?: (box: string) => void;
  actions?: { add?: MenuAct; manage?: MenuAct; account?: MenuAct };
  /** More actions after the model's, with their own words (the organization's list, a way back). */
  extra?: readonly { label: string; icon: LucideIcon; act: MenuAct; hook?: string }[];
  /** The quiet hint under the name, shown once (`showsSwitchHint`). */
  hint?: { text: string; close: string; onClose: () => void } | null;
}

export function NameMenu({ menu, onOpen, whombat, onAll, onHome, actions, extra, hint }: NameMenuProps) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const close = () => setOpen(false);
  const toggle = () => {
    if (!open) onOpen?.();
    setOpen((v) => !v);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  };
  const tick = <Icon icon={Check} size={15} className={styles.whombatTick} />;
  const count = (n: number) =>
    n > 0 ? (
      <span
        className={cx(styles.count, styles.badge, styles.badgeNews)}
        aria-hidden="true"
        data-whombat-waiting=""
      >
        {shortCount(n)}
      </span>
    ) : null;
  const foot = [
    menu.actions.add && actions?.add
      ? { label: menu.actions.add, icon: Plus, act: actions.add, hook: 'menu-add' }
      : null,
    menu.actions.manage && actions?.manage
      ? { label: menu.actions.manage, icon: LayoutGrid, act: actions.manage, hook: 'menu-manage' }
      : null,
    ...(extra ?? []),
    menu.actions.account && actions?.account
      ? { label: menu.actions.account, icon: CreditCard, act: actions.account, hook: 'menu-account' }
      : null,
  ].filter((a) => a !== null);
  const current = menu.whombats.find((row) => row.here);
  const hasWhombats = menu.all !== null || menu.whombats.length > 0;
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
        aria-label={menu.button.label}
        onClick={() => {
          toggle();
          hint?.onClose();
        }}
        data-whombat-switcher=""
        data-place={menu.button.kind}
      >
        {current ? (
          <WhombatMark
            small
            device={current.device}
            peerId={current.peerId}
            name={menu.button.name}
            accent={current.accent}
          />
        ) : menu.button.kind === 'home' ? (
          <WhombatMark name={menu.button.name} home small />
        ) : (
          <WhombatLogo height={24} className={styles.logo} />
        )}
        <span className={styles.burrow}>{menu.button.name}</span>
        {menu.button.count > 0 ? (
          <span
            className={cx(styles.count, styles.badge, styles.badgeNews)}
            aria-hidden="true"
            data-whombat-elsewhere=""
          >
            {shortCount(menu.button.count)}
          </span>
        ) : null}
        <Icon icon={ChevronDown} size={15} className={styles.brandChevron} />
      </button>
      {hint && !open ? (
        <p className={styles.switchHint} data-switch-hint="">
          <span>{hint.text}</span>
          <button
            type="button"
            className={styles.switchHintClose}
            aria-label={hint.close}
            onClick={hint.onClose}
          >
            <Icon icon={X} size={14} />
          </button>
        </p>
      ) : null}
      {open && (
        <div id={menuId} className={cx(styles.whombats, styles.whombatsWide)}>
          {hasWhombats ? (
            <>
              <h2 className={styles.whombatsKicker}>{menu.kickers.whombats}</h2>
              <ul className={styles.whombatsList} aria-label={menu.lists.whombats}>
                {menu.all ? (
                  <li>
                    <button
                      type="button"
                      className={cx(styles.whombat, menu.all.here && styles.whombatHere)}
                      aria-current={menu.all.here ? 'true' : undefined}
                      aria-label={menu.all.spoken}
                      data-whombat="all"
                      onClick={() => {
                        close();
                        if (!menu.all?.here) onAll?.();
                      }}
                    >
                      <WhombatMark name={menu.all.label} all />
                      <span className={styles.whombatText}>
                        <b>{menu.all.label}</b>
                        <small>{menu.all.line}</small>
                      </span>
                      {/* No count on All Whombats: it is only the rows' below added up. */}
                      {menu.all.here ? tick : null}
                    </button>
                  </li>
                ) : null}
                {menu.whombats.map((r) => {
                  const way = whombat(r);
                  const body = (
                    <>
                      <WhombatMark
                        device={r.device}
                        peerId={r.peerId}
                        name={r.name}
                        accent={r.accent}
                        online={way.setUp ? undefined : r.online}
                        health={r.health}
                      />
                      <span className={styles.whombatText}>
                        <b>{r.name}</b>
                        <small>{r.line}</small>
                      </span>
                      {r.here ? tick : count(r.waiting)}
                      {way.open && typeof way.open !== 'function' && way.open.external ? (
                        <Icon icon={ArrowUpRight} size={15} className={styles.whombatOut} />
                      ) : null}
                    </>
                  );
                  return (
                    <li key={r.device}>
                      <MenuItem
                        act={r.here ? null : (way.open ?? null)}
                        className={cx(
                          styles.whombat,
                          r.here && styles.whombatHere,
                          !way.open && !r.here && styles.whombatOff,
                        )}
                        label={labelWithAgent(r.label, r.name, way.agent ?? null)}
                        here={r.here}
                        onDone={close}
                        hooks={{ 'data-whombat': r.device }}
                      >
                        {body}
                      </MenuItem>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : null}
          <HomeRows
            rows={menu.homes}
            kicker={menu.kickers.homes}
            listLabel={menu.lists.homes}
            divider={hasWhombats}
            onChoose={(box) => {
              close();
              onHome?.(box);
            }}
            count={count}
            tick={tick}
          />
          {foot.length > 0 ? <hr className={styles.menuDivider} /> : null}
          {foot.map((a) => (
            <MenuItem
              key={a.hook ?? a.label}
              act={a.act}
              className={styles.whombatAction}
              onDone={close}
              hooks={a.hook ? { [`data-${a.hook}`]: '' } : {}}
            >
              <Icon icon={a.icon} size={15} />
              {a.label}
              {typeof a.act !== 'function' && a.act.external ? (
                <Icon icon={ArrowUpRight} size={15} className={styles.whombatOut} />
              ) : null}
            </MenuItem>
          ))}
        </div>
      )}
    </div>
  );
}

/** A row or an action: a button that runs something, a link to an address, or a row that only says something. */
function MenuItem({
  act,
  className,
  label,
  here = false,
  onDone,
  hooks,
  children,
}: {
  act: MenuAct | null;
  className: string | undefined;
  label?: string;
  here?: boolean;
  onDone: () => void;
  hooks: Record<string, string>;
  children: ReactNode;
}) {
  if (act && typeof act !== 'function')
    return (
      <a className={className} href={act.href} aria-label={label} onClick={onDone} {...hooks}>
        {children}
      </a>
    );
  if (act || here)
    return (
      <button
        type="button"
        className={className}
        aria-current={here ? 'true' : undefined}
        aria-label={label}
        onClick={() => {
          onDone();
          if (typeof act === 'function') act();
        }}
        {...hooks}
      >
        {children}
      </button>
    );
  return (
    <span className={className} role="note" aria-label={label} {...hooks}>
      {children}
    </span>
  );
}

/** YOUR HOMES: each home with its house, its line from what was just seen, its count or the tick. */
function HomeRows({
  rows,
  kicker,
  listLabel,
  divider,
  onChoose,
  count,
  tick,
}: {
  rows: readonly HomeSwitchRow[];
  kicker: string;
  listLabel: string;
  divider: boolean;
  onChoose: (box: string) => void;
  count: (n: number) => ReactNode;
  tick: ReactNode;
}) {
  if (!rows.length) return null;
  return (
    <>
      {divider ? <hr className={styles.menuDivider} /> : null}
      <h2 className={styles.whombatsKicker}>{kicker}</h2>
      <ul className={styles.whombatsList} aria-label={listLabel}>
        {rows.map((r) => {
          const hooks = { 'data-homebox': r.box, 'data-reach': r.reach, 'data-dot': r.dot ?? 'none' };
          const body = (
            <>
              <HomeRowMark row={r} />
              <span className={styles.whombatText}>
                <b>{r.name}</b>
                <small className={styles.whombatLineTwo}>{r.line}</small>
              </span>
              {r.here ? tick : count(r.waiting)}
            </>
          );
          return (
            <li key={r.box}>
              {r.opens ? (
                <button
                  type="button"
                  className={cx(styles.whombat, r.here && styles.whombatHere)}
                  aria-current={r.here ? 'true' : undefined}
                  aria-label={r.label}
                  onClick={() => {
                    if (!r.here) onChoose(r.box);
                  }}
                  {...hooks}
                >
                  {body}
                </button>
              ) : (
                // A join waiting for the owner's yes: said, not opened.
                <div
                  className={cx(styles.whombat, styles.whombatOff)}
                  role="note"
                  aria-label={r.label}
                  {...hooks}
                >
                  {body}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
