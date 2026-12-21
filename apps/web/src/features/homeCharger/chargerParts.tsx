/** What the charger's card and its modal share: the head, what leads, the facts and the choice of how to charge. */
import type {
  ChargerChip,
  ChargerChoice,
  ChargerFact,
  ChargerLead,
  ChargerMode,
  ChargerView,
} from '@whombat/client/home-box-app';
import type { HomeChargerPlace, HomeChargerState } from '@whombat/client/home-box-app/react';
import {
  Check,
  Clock,
  EvCharger,
  type LucideIcon,
  Plug,
  Sun,
  TriangleAlert,
  WifiOff,
  Zap,
} from 'lucide-react';
import { type CSSProperties, type KeyboardEvent, useMemo, useRef } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import type { HomeBoxHere } from '../homeBoxApp/context';
import s from './HomeCharger.module.css';

const CHIP_ICONS: Record<NonNullable<ChargerChip['icon']>, LucideIcon> = {
  bolt: Zap,
  clock: Clock,
  sun: Sun,
  plug: Plug,
  check: Check,
  warning: TriangleAlert,
  offline: WifiOff,
};

/** The charger's place in the open Home box. */
export function useChargerPlace(
  here: HomeBoxHere | null,
  o: HomeChargerPlace['o'],
  canChoose: boolean,
): HomeChargerPlace {
  const phase = here?.state.phase;
  return useMemo(
    () => ({
      app: here?.app ?? null,
      api: here?.api ?? null,
      box: here?.box ?? '',
      version: here?.version ?? null,
      connected: phase === 'open',
      connecting: phase === 'connecting',
      canChoose: canChoose && phase === 'open',
      locale: o.locale ?? null,
      o,
    }),
    [here?.app, here?.api, here?.box, here?.version, phase, canChoose, o],
  );
}

export function ChargerTile({ view }: { view: ChargerView }) {
  const tone = view.stage === 'charging' ? s.go : view.stage === 'problem' ? s.bad : undefined;
  return (
    <span className={cx(s.tile, tone)} aria-hidden="true">
      <Icon icon={EvCharger} size={19} />
    </span>
  );
}

export function ChipOf({ chip }: { chip: ChargerChip }) {
  return (
    <span className={cx(s.chip, chip.tone === 'go' && s.chipGo, chip.tone === 'bad' && s.chipBad)}>
      {chip.icon ? <Icon icon={CHIP_ICONS[chip.icon]} size={14} /> : null}
      {chip.text}
    </span>
  );
}

export function Lead({ lead }: { lead: ChargerLead }) {
  return (
    <div className={s.say}>
      <span className={s.label}>{lead.label}</span>
      <div className={cx(s.fig, lead.word && s.word, lead.old && s.old)} data-charger-lead="">
        {lead.figure}
        {lead.unit ? <small>{lead.unit}</small> : null}
      </div>
      <p>{lead.line}</p>
    </div>
  );
}

export function Facts({
  facts,
  className,
}: {
  facts: readonly ChargerFact[];
  className?: string | undefined;
}) {
  if (facts.length === 0) return null;
  return (
    <dl className={cx(s.facts, className)} style={{ '--n': facts.length } as CSSProperties}>
      {facts.map((f) => (
        <div key={f.key} data-charger-fact={f.key}>
          <dt className={s.label}>{f.label}</dt>
          <dd className={f.old ? s.old : undefined}>
            {f.figure}
            {f.unit ? <small>{f.unit}</small> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * How Home charges the car. A press is sent at once and turns only when the Home box has taken it, so the arrows move
 * along the group without choosing; Space or Enter does.
 */
export function Modes({
  choice,
  state,
  marked = null,
  onPick,
}: {
  choice: ChargerChoice;
  state: Pick<HomeChargerState, 'may' | 'pressed'>;
  /** Looked at but not sent yet: Cheapest while its goal is still being set. */
  marked?: ChargerMode | null;
  onPick: (mode: ChargerMode) => void;
}) {
  const group = useRef<HTMLDivElement>(null);
  if (choice.only)
    return (
      <p className={s.only}>
        <b>{choice.only.label}</b>
        {choice.only.says}
      </p>
    );
  if (choice.modes.length === 0) return choice.blocked ? <p className={s.only}>{choice.blocked}</p> : null;
  const { pressed, may } = state;
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    const all = [...(group.current?.querySelectorAll('button') ?? [])];
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (!by || at < 0) return;
    e.preventDefault();
    all[(at + by + all.length) % all.length]?.focus();
  };
  return (
    <div
      ref={group}
      className={s.modes}
      role="radiogroup"
      aria-label={choice.title}
      onKeyDown={onKeyDown}
      data-charger-modes=""
    >
      {choice.modes.map(({ mode, label }) => {
        const on = choice.mode === mode;
        const waiting = pressed.mode === mode;
        return (
          // biome-ignore lint/a11y/useSemanticElements: a native radio would choose with the arrows, and each choice is sent
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={on}
            aria-busy={waiting || undefined}
            tabIndex={on ? 0 : -1}
            disabled={!may}
            className={cx((waiting || (marked === mode && !on)) && s.wait)}
            data-charger-mode={mode}
            onClick={() => onPick(mode)}
          >
            {waiting ? <span className={s.spin} aria-hidden="true" /> : null}
            {label}
          </button>
        );
      })}
    </div>
  );
}

/** Under the choice: why it doesn't show at the charger yet, or why the last one wasn't taken. */
export function ChoiceNote({ wait, error }: { wait: string | null; error: string | null }) {
  if (error)
    return (
      <p className={cx(s.under, s.wrong)} role="alert">
        {error}
      </p>
    );
  return wait ? (
    <p className={s.under} role="status">
      {wait}
    </p>
  ) : null;
}
