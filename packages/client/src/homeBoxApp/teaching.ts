import type { DiscoveredDevice } from '@whombat/home-api/v2';

export interface TeachingAction {
  label: string;
  run: () => void;
  disabled?: boolean;
  /** What a screen reader says when the label alone doesn't say which row it acts on. */
  spoken?: string;
}
export interface HomeTeaching {
  teach: string;
  hint: string;
  settings: TeachingAction;
  current: TeachingAction | null;
  busy: boolean;
  ask: (item: DiscoveredDevice) => void;
  /** One step back: from a connector's screens to its versions, from there to Learning devices. */
  close: TeachingAction;
  /** Leaves Learning devices altogether (a sheet swiped away). */
  exit?: TeachingAction;
  panel: TeachingPanel | null;
}
/** A row of a panel's group: a reading, an action's setting, a version. */
export interface TeachingRow {
  label: string;
  value: string;
  /** A quiet line under the label (since when, why it changed). */
  note?: string;
  /** `warn`: something is wrong now; `new` and `gone`: what a repair adds or takes away. */
  tone?: 'warn' | 'new' | 'gone';
  /** Opens the row's own page (a connector's versions). */
  open?: () => void;
  /** A command on the row (Put back). */
  action?: TeachingAction;
}
export interface TeachingPanel {
  key: string;
  kind:
    | 'settings'
    | 'ask'
    | 'signin'
    | 'running'
    | 'ready'
    | 'failed'
    | 'setup'
    | 'done'
    | 'connector'
    | 'repair'
    | 'review'
    | 'permissions'
    | 'restore'
    | 'repaired';
  title: string;
  subtitle?: string;
  detail?: string;
  notice?: string;
  error?: string;
  settings?: {
    title: string;
    learning: string;
    on: boolean;
    toggle?: () => void;
    hint: string;
    ai: string;
    account: string;
    action?: TeachingAction;
  };
  steps?: { label: string; current: number; items: string[] };
  groups?: { title: string; note?: string; rows: TeachingRow[] }[];
  link?: { url: string; label: string };
  fields?: {
    key: string;
    label: string;
    secret: boolean;
    initial?: string;
    digits?: number;
    /** It may stay empty. */
    optional?: boolean;
    hint?: string;
    maxLength?: number;
  }[];
  room?: { label: string; none: string };
  /** A statement the person ticks before the primary action runs; it arrives as `understood: 'yes'`. */
  understand?: string;
  primary?: { label: string; disabled?: boolean; run: (fields: Record<string, string>) => void };
  secondary?: TeachingAction[];
}
