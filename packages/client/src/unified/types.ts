import type {
  BurrowAccent,
  BurrowIsolationRisk,
  BurrowPurpose,
  ConversationSummary,
  HomeChat,
  NeedsYouItem,
} from '@whombat/core';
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

/** Visual identity pill attached to every row in Unified Inbox, Unified Chat, and the Whombat rail. */
export interface WhombatBadge {
  device: string;
  name: string;
  burrowSlug: string | null;
  purpose: BurrowPurpose | null;
  accent: BurrowAccent;
  isolationRisk: BurrowIsolationRisk;
  host: string | null;
}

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
  /** ISO timestamp of the last successful summary refresh. */
  updatedAt: string | null;
  /** Optional short diagnostic message when status is `error` or `offline`. */
  error: string | null;
  /** Whether this Whombat is currently focused in the UI (bulk warmed, viewing tracked). */
  focused: boolean;
  /** Reference to the known appliance metadata, if present. */
  appliance?: KnownAppliance;
}

/** One filter chip above Unified Inbox or Unified Chat ("All" or one specific Whombat). */
export interface UnifiedFilterChip {
  /** `null` represents the "All" filter chip. */
  device: string | null;
  label: string;
  count: number;
  purpose: BurrowPurpose | null;
  accent: BurrowAccent | null;
  status: WhombatPoolStatus | null;
  selected: boolean;
}

/** A Whombat that is currently offline or updating, shown in the calm banner above Unified Inbox. */
export interface OfflineWhombatNotice {
  device: string;
  name: string;
  status: Extract<WhombatPoolStatus, 'offline' | 'updating' | 'connecting' | 'error'>;
}

/** One row in Unified Inbox, tagged with the Whombat it belongs to. */
export interface UnifiedInboxRow {
  /** Stable key unique across all Whombats (`${device}:${item.id}`). */
  key: string;
  whombat: WhombatBadge;
  item: NeedsYouItem;
  /** `true` for actionable approvals and direct decisions; `false` for heads-ups/informational items. */
  actionable: boolean;
  /** `true` when this Whombat carries production isolation risk (Helpdesk / Finance). */
  productionCaution: boolean;
}

/** One conversation row in Unified Chat, tagged with the Whombat and room it belongs to. */
export interface UnifiedChatRow {
  /** Stable key unique across all Whombats (`${device}:${conversation.id}`). */
  key: string;
  whombat: WhombatBadge;
  conversation: ConversationSummary;
  /** Human room label: "Private" (localized) for DMs, `#slug` / title for channels. */
  roomLabel: string;
  /** Assistant name for this Whombat, if known. */
  assistantName: string | null;
  /** Live assistant activity state if this conversation appears in `home.overview.chats`. */
  activityState: HomeChat['state'] | null;
  /** Active work step text when the assistant is currently working in this chat. */
  step: string | null;
  /** Latest timestamp used for sorting (`lastMessageAt` or `homeChat.at`). */
  sortAt: string;
}
