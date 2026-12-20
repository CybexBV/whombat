/** The shared KNX form. A file stays on this device. A command in a draft is a proposal, never a write. */
import {
  type ConnectorsList,
  type DiscoveredDevice,
  HOME_KNX_MAPPING_MINOR,
  type HomeApiVersion,
  type HomeRole,
  type KnxMappedLight,
  type KnxMappingChange,
  type KnxMappingConflict,
  type KnxMappingOutput,
  type Reading,
} from '@whombat/home-api/v2';
import { formatHomeReading } from '../homeBox/format';
import { clientTree } from '../i18n/catalog';
import { HOME_KNX_SETUP_WORDS } from '../i18n/messages/homeKnxSetup';
import type { EtsProjectCandidate, EtsProjectProblem } from './etsProject';

export type { KnxLightDraft, KnxMappedLight, KnxTunnel } from '@whombat/home-api/v2';

/** Some 2.47 boxes predate KNX mapping. The session version alone cannot opt a box in. */
export function knxSetupSupported(
  version: HomeApiVersion | null | undefined,
  connectors: Pick<ConnectorsList, 'setup'> | null | undefined,
  role: HomeRole | null | undefined,
): boolean {
  return (
    version?.major === 2 &&
    version.minor >= HOME_KNX_MAPPING_MINOR &&
    connectors?.setup?.knx === true &&
    (role === 'owner' || role === 'admin')
  );
}

export function knxSetupWords(locale?: string | null) {
  return clientTree(locale, HOME_KNX_SETUP_WORDS);
}

export type KnxSetupWords = ReturnType<typeof knxSetupWords>;
export type KnxSetupStatus = Extract<KnxMappingOutput, { status: 'status' }>;

export interface KnxSetupRow {
  name: string;
  room: string | null;
  dpt: EtsProjectCandidate['dpt'] | null;
  feedback: string;
  /** Empty means listen only. */
  command: string;
}

export interface KnxSetupDraft {
  source: 'manual' | 'ets';
  rows: readonly KnxSetupRow[];
  candidates: readonly EtsProjectCandidate[];
  skipped: number;
}

export interface KnxSetupIssue extends Omit<KnxMappingConflict, 'why'> {
  why: keyof KnxSetupWords['issue'];
}

export interface KnxSetupFeedback {
  device: string;
  value: Extract<Reading, { kind: 'number' | 'on' }> | null;
  since: string | null;
}

export function knxFeedbackText(value: KnxSetupFeedback['value'], locale?: string | null) {
  return formatHomeReading(value, locale);
}

/** Only the details being shown. The single-use approval stays inside this form, outside every query cache. */
export type KnxSetupReview =
  | { kind: 'interface'; previous: string | null; address: string; name: string | null }
  | Extract<KnxMappingChange, { kind: 'add' }>
  | { kind: 'enable'; light: KnxMappedLight; feedback: KnxSetupFeedback };

export interface KnxSetupState {
  access: keyof KnxSetupWords['access'];
  busy: keyof KnxSetupWords['busy'] | null;
  notice: keyof KnxSetupWords['notice'] | null;
  status: KnxSetupStatus | null;
  rooms: readonly { id: string; name: string; floor: string }[];
  found: readonly DiscoveredDevice[];
  lastScanAt: string | null;
  address: string;
  draft: KnxSetupDraft | null;
  projectProblem: EtsProjectProblem | null;
  issues: readonly KnxSetupIssue[];
  feedback: KnxSetupFeedback | null;
  review: KnxSetupReview | null;
}
