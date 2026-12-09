/**
 * Small parts the move from Home Assistant's page and its Shadow and Take over screens share: the Home Assistant mark,
 * a state chip, and what every step is given.
 */
import { BrandMark } from '@whombat/brand/react';
import type { HomeViewOptions } from '@whombat/client/home-box';
import type { HomeMigrateWords } from '@whombat/client/home-box-app';
import { TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import type { HomeBoxHere } from './context';
import m from './HomeMigrate.module.css';

/** The Home Assistant mark, in its maker's blue. */
export function HaMark({ size }: { size: number }) {
  return <BrandMark mark="homeassistant" size={size} />;
}

/** A state, as the reference draws it: works, a warning, or plain. */
export function Chip({
  tone,
  children,
  busy = false,
}: {
  tone: 'ok' | 'warn' | 'plain';
  children: ReactNode;
  busy?: boolean;
}) {
  return (
    <span
      className={cx(
        m.chip,
        tone === 'ok' && m.chipOk,
        tone === 'warn' && m.chipWarn,
        tone === 'plain' && m.chipPlain,
      )}
    >
      {busy ? <span className={m.spin} aria-hidden="true" /> : null}
      {tone === 'ok' ? <span className={cx(m.st, m.stOk)} aria-hidden="true" /> : null}
      {tone === 'warn' ? <Icon icon={TriangleAlert} size={14} /> : null}
      {children}
    </span>
  );
}

/** What every step and screen of the move is given. */
export interface Ctx {
  here: HomeBoxHere;
  home: string;
  o: HomeViewOptions;
  w: HomeMigrateWords;
  later: () => void;
}
