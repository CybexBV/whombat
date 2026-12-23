/**
 * A connector's logo on a tile that is light in both themes: most makers' blue disappears on a dark one. A maker that
 * doesn't allow its logo here, or a thing nobody makes, has an icon on the same tile.
 */
import { BrandMark } from '@whombat/brand/react';
import type { ConnectorLogo } from '@whombat/client/home-box-app';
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
      className={cx(s.tile, done && s.done, className)}
      style={{ width: size, height: size, borderRadius: size * 0.25 }}
      aria-hidden="true"
      data-connect-logo={logo.mark ?? logo.icon}
    >
      {logo.mark ? (
        <BrandMark mark={logo.mark} size={Math.round(size * logo.scale)} />
      ) : (
        <Icon icon={STORY_ICONS[logo.icon]} size={Math.round(size * 0.5)} />
      )}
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
