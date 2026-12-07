import type {
  AgentLook,
  BurrowAccent,
  BurrowIsolationRisk,
  BurrowPurpose,
  ConversationSummary,
  HomeChat,
  NeedsYouItem,
} from '@whombat/core';
import type { LinkedBox } from '@whombat/home-api/v2';
import type { KnownAppliance } from '../managed/registry';

/** Connection and lifecycle status of one Whombat inside the multi-box session pool. */
export type WhombatPoolStatus =
  | 'connecting'
  | 'open'
  | 'offline'
  | 'updating'
  | 'unenrolled'
  | 'revoked'
  | 'error';

/** Roll-up health tone of a Whombat's watched things (`home.overview.things`). */
export type WhombatHealthTone = 'ok' | 'warn' | 'bad';

/** Lightweight summary of one Whombat held by the session pool (and shared across browser tabs). */
export interface WhombatPoolSnapshot {
  device: string;
  name: string;
  burrowSlug: string | null;
  purpose: BurrowPurpose | null;
  accent: BurrowAccent;
  isolationRisk: BurrowIsolationRisk;
  host: string | null;
  assistantName: string | null;
  /** Its agent's look (absent or null until known: before the first bootstrap). */
  assistantLook?: AgentLook | null;
  status: WhombatPoolStatus;
  /** Number of items waiting on the viewer (matches `HomeSummary.needsYou`). */
  waitingCount: number;
  /** Total unread messages across open conversations. */
  unreadChatCount: number;
  /** Needs-you items fetched from `home.overview`. */
  needsYou: readonly NeedsYouItem[];
  /** Open conversations from `bootstrap`. */
  conversations: readonly ConversationSummary[];
  /** Assistant chats with live working/waiting status from `home.overview`. */
  homeChats: readonly HomeChat[];
  /** Display names keyed by `PrincipalId`, for rendering human author names in Unified Chat. */
  principalNames?: Readonly<Record<string, string>>;
  /** Principal IDs belonging to agents on this Whombat, for accurate author attribution without ID prefix guessing. */
  agentPrincipalIds?: readonly string[];
  /** Viewer's role on this Whombat (`owner` or `member`). */
  viewerRole?: 'owner' | 'member' | null;
  /** Roll-up health tone of watched servers and connections from `home.overview.things`. */
  healthTone?: WhombatHealthTone | null;
  /** ISO timestamp of the last successful summary refresh. */
  updatedAt: string | null;
  /** Optional short diagnostic message when status is `error` or `offline`. */
  error: string | null;
  /** Whether this Whombat is currently focused in the UI (bulk warmed, viewing tracked). */
  focused: boolean;
  /** Reference to the known appliance metadata, if present. */
  appliance?: KnownAppliance;
  /** Home API 2 boxes linked by this Whombat for its owner; null for members, offline boxes, or < HOME_V2_MINOR. */
  homeBoxes?: readonly LinkedBox[] | null;
}
