/** The top of a connector's page: its logo, its name, one line on what it does, and what matters before a person starts. */
import type { ConnectorLogo, ConnectorPage } from '@whombat/client/home-box-app';
import type { CSSProperties } from 'react';
import { cx } from '../../../components/cx';
import s from './Connect.module.css';
import { LogoTile } from './LogoTile';

export function Hero({
  name,
  line,
  logo,
  chips = [],
}: {
  name: string;
  line: string | null;
  logo: ConnectorLogo;
  chips?: ConnectorPage['chips'];
}) {
  return (
    <header
      className={s.hero}
      // The maker's own colour, from its logo. A maker without one keeps Home's.
      style={logo.color ? ({ '--maker': logo.color } as CSSProperties) : undefined}
      data-connect-hero=""
    >
      <LogoTile logo={logo} size={64} />
      <div className={s.heroWords}>
        <h1 tabIndex={-1}>{name}</h1>
        {line ? <p className={s.line}>{line}</p> : null}
        {chips.length ? (
          <ul className={s.chips}>
            {chips.map((chip) => (
              <li
                key={chip.key}
                className={cx(s.chip, chip.tone === 'new' && s.chipNew)}
                data-connect-chip={chip.key}
              >
                {chip.label}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </header>
  );
}
