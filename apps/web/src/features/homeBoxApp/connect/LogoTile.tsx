/**
 * A connector's logo on a tile that is light in both themes: most makers' blue disappears on a dark one. A thing nobody
 * makes has an icon on the same tile, and a connector for two makers has both their names above each other.
 */
import { BrandMark } from '@whombat/brand/react';
import { type ConnectorLogo, LOGO_PAIR_AT } from '@whombat/client/home-box-app';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { STORY_ICONS } from './icons';
import s from './LogoTile.module.css';

export function LogoTile({
  logo,
  size = 40,
  done = false,
  className,
}: {
  logo: ConnectorLogo;
  size?: number;
  /** With a tick at its corner: this one is connected. */
  done?: boolean;
  className?: string | undefined;
}) {
  return (
    <span
      className={cx(s.tile, className)}
      style={{ width: size, height: size, borderRadius: size * 0.25 }}
      aria-hidden="true"
      data-connect-logo={logo.marks.join(' ') || logo.icon}
    >
      {logo.marks.map((mark, i) => (
        <span
          key={mark}
          className={s.mark}
          style={
            logo.marks.length > 1
              ? { transform: `translateY(${size * LOGO_PAIR_AT[i ? 1 : 0]}px)` }
              : undefined
          }
        >
          <BrandMark mark={mark} size={Math.round(size * logo.scale)} />
        </span>
      ))}
      {logo.marks.length ? null : <Icon icon={STORY_ICONS[logo.icon]} size={Math.round(size * 0.5)} />}
      {done ? (
        <span className={s.tick}>
          <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
            <path d="M20 6 9 17l-5-5" />
          </svg>
        </span>
      ) : null}
    </span>
  );
}
