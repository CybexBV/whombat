import type { DiscoveredDevice } from '@whombat/home-api/v2';

export interface TeachingAction {
  label: string;
  run: () => void;
  disabled?: boolean;
}
export interface HomeTeaching {
  teach: string;
  hint: string;
  settings: TeachingAction;
  current: TeachingAction | null;
  busy: boolean;
  ask: (item: DiscoveredDevice) => void;
  close: TeachingAction;
  panel: TeachingPanel | null;
}
export interface TeachingPanel {
  key: string;
  kind: 'settings' | 'ask' | 'signin' | 'running' | 'ready' | 'failed' | 'setup' | 'done';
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
  groups?: { title: string; rows: { label: string; value: string }[] }[];
  link?: { url: string; label: string };
  fields?: { key: string; label: string; secret: boolean; initial?: string; digits?: number }[];
  room?: { label: string; none: string };
  primary?: { label: string; disabled?: boolean; run: (fields: Record<string, string>) => void };
  secondary?: TeachingAction[];
}
