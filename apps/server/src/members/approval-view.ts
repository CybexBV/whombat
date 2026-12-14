/**
 * What a member sees of an approval card in a channel (docs/decisions/members-channels.md): only the owner answers
 * one, so a member sees what it is about and where it stands, never what it would run. The member's card is built anew
 * from the fields known to say no more than that, so a field approvals gain later stays out until someone decides a
 * member may see it:
 * - every card keeps its title, question and target, its conditions and its state, and leaves out what happens, the
 *   summary and the explainer (they spell out the exact command, message or change, partly in the requester's own
 *   words), how its run went wrong, where its result is and a connection call's arguments;
 * - a command card leaves out the command and the agent's note about it, a connection call the server's own words for it
 *   (a Servers command is in them) and the server it names: it reads “Use <tool> on <connection>”;
 * - a card about the owner's own mail, calendar, files or Finance says only what kind of change it is (no recipient,
 *   subject, file, message, business or amount);
 * - a message to someone outside leaves out its words, a refund its reason, any other action the data it carries.
 * The message the card sits on says the same in the requester's words (“I need your yes before I run …”), so a member's
 * copy of it says only that the owner's yes is needed, for the member's card's title.
 * Applied to reads, live frames, notifications, thread rows and the assistant's reads in a member's turn alike, so no
 * path shows more than another. The assistant's activity rows reach a member worded anew from the kind of work and how
 * it went (exit code, failure, the key it needed), never from what it worked on: the stored title and detail quote the
 * command line, path, query, address or a tool's failure words, and the object and what came back are left out too.
 * Work handed over to T3 Code reaches them with each step in its plain words, without the command line beside it or
 * T3 Code's question.
 */
import {
  type Activity,
  type ActivityFailure,
  type Approval,
  type ApprovalAction,
  actionCopy,
  actionKey,
  approvalCopy,
  describeActionForLog,
  isPersonalAction,
  KEY_CATALOG,
  type Message,
  type MessageCard,
  type RealtimeEvent,
  type T3ThreadUpdate,
} from '@whombat/core';
import { safeLocaleOrNull } from '@whombat/core/i18n';
import { eq } from 'drizzle-orm';
import { isFinanceAction } from '../approvals/finance-card';
import type { Db, Tx } from '../db/client';
import { accounts, activities, principals } from '../db/schema/index';
import { memberTaskStep } from '../delegate/card';
import { tServer } from '../i18n/catalog';
import { activityCopy } from '../runtime/activity-copy';
import { memberStepWords } from '../t3code/handoff';

/** Stands in for a command a member may not read (the contract wants some text there). */
export const MEMBER_HIDDEN_COMMAND = '…';

/** “send an email” as a card's title: “Send an email”. */
const titled = (what: string) => `${what.charAt(0).toUpperCase()}${what.slice(1)}`;

/** The action as a member may see it: what it is about, without what it would run or say. */
function actionForMember(action: ApprovalAction): ApprovalAction {
  switch (action.type) {
    case 'run_command': {
      const { category, target } = action.params;
      return {
        type: 'run_command',
        params: { command: MEMBER_HIDDEN_COMMAND, category, target, reason: null },
      };
    }
    case 'message_external':
      return { type: 'message_external', params: { to: action.params.to, body: '' } };
    case 'refund': {
      const { reason: _reason, ...params } = action.params;
      return { type: 'refund', params };
    }
    case 'custom': {
      // Which automation asks stays (an id, for the automation's mark on the card); what else it carries is the owner's.
      const { automationId } = action.params.data;
      const data: Record<string, string> = typeof automationId === 'string' ? { automationId } : {};
      return { type: 'custom', params: { name: action.params.name, keyId: action.params.keyId, data } };
    }
    // Named by what they are about only.
    case 'deploy':
    case 'push_shared_branch':
    case 'merge_pr':
    case 'grant_key':
      return action;
    // Which connection and tool only: the server's words for the call quote its input (a Servers command), and the
    // arguments stay with the deferred call.
    case 'connection_call': {
      const { connectionId, handle, tool, toolHash } = action.params;
      return { type: 'connection_call', params: { connectionId, handle, tool, toolHash } };
    }
    // The owner's mail, calendar and files: only what kind of change it is (`personalCopy` words the card).
    case 'mail_send':
    case 'calendar_invite':
    case 'files_share':
    case 'files_trash':
      return {
        type: 'custom',
        params: { name: describeActionForLog(action).slice(0, 80), keyId: actionKey(action), data: {} },
      };
  }
}

type MemberCopy = Pick<Approval, 'action' | 'title' | 'question' | 'target'>;

/** A card about the owner's own mail, calendar, files or Finance: only what kind of change it is. */
function personalCopy(approval: Approval): MemberCopy | null {
  if (
    !isPersonalAction(approval.action) &&
    !isFinanceAction(approval.action) &&
    KEY_CATALOG[approval.keyId]?.group !== 'personal'
  )
    return null;
  // A connector's own ask under such a key is named by what it does (“create a file”), never by its input.
  const what = (
    approval.action.type === 'custom' ? approval.action.params.name : describeActionForLog(approval.action)
  ).slice(0, 80);
  return {
    action: { type: 'custom', params: { name: what, keyId: approval.keyId, data: {} } },
    title: titled(what),
    question: `${titled(what)}?`,
    target: '',
  };
}

/** What a member's card says it is about. */
function memberCopy(approval: Approval): MemberCopy {
  const personal = personalCopy(approval);
  if (personal) return personal;
  const action = actionForMember(approval.action);
  // A command or connection card's words come from the action without its command or the call's words, whatever the
  // stored copy says.
  if (action.type === 'run_command' || action.type === 'connection_call') {
    const { title, question, target } = actionCopy(action);
    return { action, title, question, target };
  }
  return { action, title: approval.title, question: approval.question, target: approval.target };
}

export function approvalForMember(approval: Approval): Approval {
  const { state, startedAt, finishedAt, durationMs } = approval.execution;
  return {
    id: approval.id,
    number: approval.number,
    burrowId: approval.burrowId,
    requesterId: approval.requesterId,
    keyId: approval.keyId,
    ...memberCopy(approval),
    ...(approval.connection
      ? {
          connection: {
            label: approval.connection.label,
            catalogId: approval.connection.catalogId,
            argumentsPreview: null,
          },
        }
      : {}),
    whatHappens: [],
    explainer: '',
    summary: '',
    conditions: approval.conditions,
    state: approval.state,
    decidedById: approval.decidedById,
    decidedAt: approval.decidedAt,
    execution: { state, startedAt, finishedAt, durationMs, resultUrl: null, error: null },
    executedAt: approval.executedAt,
    ...(approval.executeAt !== undefined ? { executeAt: approval.executeAt } : {}),
    conversationId: approval.conversationId,
    messageId: approval.messageId,
    involvedIds: approval.involvedIds,
    eventId: approval.eventId,
    ...(approval.scope !== undefined ? { scope: approval.scope } : {}),
    createdAt: approval.createdAt,
  };
}

/**
 * A card as a member reads it: an approval's state without what it would run, and work in T3 Code without its page
 * there (the owner's), the names of files it changes or its thread's own words (which may quote a command waiting for
 * the owner's yes).
 */
function cardForMember<C extends MessageCard | null | undefined>(card: C): C {
  switch (card?.kind) {
    case 'approval':
      return { ...card, approval: approvalForMember(card.approval) } as C;
    case 'delegation':
      return {
        ...card,
        tasks: card.tasks.map((task) => ({
          ...task,
          step: task.step === null ? null : memberTaskStep(task.step),
          url: null,
          ...(task.said !== undefined ? { said: null } : {}),
          // A note its thread reported while it worked on the others is the thread's own words, as `said` is.
          ...(task.reported ? { note: null } : {}),
        })),
      } as C;
    case 'council':
      return {
        ...card,
        members: card.members.map((m) => ({
          ...m,
          step: m.step === null ? null : memberStepWords(m.step),
          url: null,
        })),
      } as C;
    // A Whombat Home draft belongs only to the person the link is for (docs/decisions/home.md HOM-108).
    case 'homebox_draft':
      return null as C;
    default:
      return card;
  }
}

const MEMBER_CARDS = new Set<string>(['approval', 'delegation', 'council', 'homebox_draft']);

/**
 * What a T3 Code thread's wake tells a turn a member asked for: what came of the job, without T3 Code's question, what
 * its permission is for, its page or what the owner wrote to it there (only the owner answers and approves in T3 Code).
 */
export function t3ThreadForMember(t: T3ThreadUpdate): T3ThreadUpdate {
  return { ...t, requestId: null, questions: [], approval: null, url: null, personSaid: [] };
}

/** Whether a member's copy of the message differs from the owner's (`messageForMember`). */
export const differsForMember = (message: Message): boolean =>
  !!message.jobResult ||
  [message.card?.kind, message.earlierCard?.kind].some((k) => !!k && MEMBER_CARDS.has(k));

/**
 * What a member reads in place of the words an approval card was posted with (“I need your yes before I run …” names
 * the command): that the owner's yes is needed, for what the member's card is called, in the reader's language.
 */
export function memberCardText(approval: Approval, locale?: string | null): string {
  const title = approvalCopy(approvalForMember(approval), undefined, locale).title.replace(/[\s.?!…]+$/u, '');
  return tServer(locale, 'chat.memberApproval', { title });
}

/**
 * A message as a member reads it: a card it carries, and the words an approval card was posted with, as the member's
 * card says; a T3 Code job's result without its page in T3 Code.
 */
export function messageForMember(message: Message, locale?: string | null): Message {
  if (!differsForMember(message)) return message;
  const approval =
    message.card?.kind === 'approval'
      ? message.card.approval
      : message.earlierCard?.kind === 'approval'
        ? message.earlierCard.approval
        : null;
  return {
    ...message,
    ...(approval
      ? { text: message.deletedAt ? message.text : memberCardText(approval, locale), more: null }
      : {}),
    card: cardForMember(message.card),
    ...(message.earlierCard !== undefined ? { earlierCard: cardForMember(message.earlierCard) } : {}),
    ...(message.jobResult ? { jobResult: { ...message.jobResult, url: null } } : {}),
  };
}

/** How a stored activity went, without what it worked on: what a member's row is worded from. */
export interface MemberActivityFacts {
  exitCode: number | null;
  failure: ActivityFailure | null;
  keyNeeded: string | null;
}

/**
 * An activity row as a member sees it: its title and detail worded again from the kind of work and how it went, as if
 * it had worked on nothing (“Running a command”, “Command failed · exit 1”, “Blocked · needs …”). The stored words
 * quote what it worked on (“Running ssh web-1 …”, “Searched for …”, a URL, a tool's failure words). An approval's
 * number and state stay: they are what the member's card shows too. `facts`: null when the row can't be found.
 */
export function activityForMember(activity: Activity, facts: MemberActivityFacts | null): Activity {
  // The stored facts are the row's latest: a frame of it still running or waiting (one sent again to catch up) says
  // nothing of how it ended.
  const ended = activity.status !== 'running' && activity.status !== 'waiting' ? facts : null;
  const copy = activityCopy({
    kind: activity.kind,
    tool: activity.tool,
    status: activity.status,
    object: null,
    exitCode: ended?.exitCode ?? null,
    failure: ended?.failure ?? null,
    keyNeeded: ended?.keyNeeded ?? null,
  });
  const link = activity.link;
  const approvalDetail =
    link?.type === 'approval' && activity.detail && /^approval #\d+( · [a-z]+)?$/.test(activity.detail)
      ? activity.detail
      : null;
  return {
    ...activity,
    title: copy.title.slice(0, 200),
    detail: approvalDetail ?? (copy.detail ? copy.detail.slice(0, 160) : null),
    object: null,
    evidence: null,
  };
}

/**
 * `activity`: how the row of an `activity.updated` frame went (`memberActivityFacts`); without it the member's row
 * says only what kind of thing ran.
 */
export function eventForMember(
  event: RealtimeEvent,
  locale?: string | null,
  activity?: MemberActivityFacts | null,
): RealtimeEvent {
  if (event.type === 'message.created' || event.type === 'message.updated')
    return { ...event, message: messageForMember(event.message, locale) };
  if (event.type === 'approval.updated') return { ...event, approval: approvalForMember(event.approval) };
  // The assistant's work as it goes says what it did (“Running a command”, “Waiting for approval”), never the command
  // line, path or query it worked on, nor what came back: a command waiting for the owner's yes is among them.
  if (event.type === 'activity.updated')
    return { ...event, activity: activityForMember(event.activity, activity ?? null) };
  // Work handed over to T3 Code says the same: each step as the kind of work it is, never a file it changes or the
  // command line beside it, nor its plan's words (which may quote a command waiting for the owner's yes), T3 Code's
  // question (only the owner answers it) or its page in T3 Code (the owner's).
  if (event.type === 'conversation.handoffs')
    return {
      ...event,
      handoffs: event.handoffs.map((h) => ({
        ...h,
        steps: h.steps.map((step) => ({ ...step, text: memberStepWords(step.text), detail: null })),
        asks: null,
        url: null,
        ...(h.plan !== undefined ? { plan: [] } : {}),
        ...(h.question !== undefined ? { question: null } : {}),
        ...(h.questions !== undefined ? { questions: [] } : {}),
        ...(h.said !== undefined ? { said: null } : {}),
        ...(h.helpers !== undefined
          ? {
              helpers: h.helpers.map((helper) => ({
                ...helper,
                step: helper.step ? memberStepWords(helper.step) : null,
                url: null,
              })),
            }
          : {}),
        ...(h.touchedFiles !== undefined ? { touchedFiles: [] } : {}),
        ...(h.queued !== undefined ? { queued: [] } : {}),
        ...(h.previews !== undefined ? { previews: [] } : {}),
        ...(h.branch !== undefined ? { branch: null } : {}),
        ...(h.planWaiting !== undefined ? { planWaiting: false } : {}),
      })),
      // A project's card says where it stands, never what its builder works on (its tasks, helpers and checks), its
      // page in T3 Code (the owner's) or what it waits for, which can name another of the owner's projects. Its button
      // is the owner's.
      ...(event.projects !== undefined
        ? {
            projects: event.projects.map((p) => ({
              ...p,
              waiting: null,
              activity: null,
              activityAt: null,
              ...(p.control !== undefined ? { control: null } : {}),
              thread: p.thread ? { ...p.thread, url: null } : null,
              ...(p.tasks !== undefined ? { tasks: [] } : {}),
              ...(p.helpers !== undefined ? { helpers: [] } : {}),
              ...(p.checks !== undefined ? { checks: [] } : {}),
            })),
          }
        : {}),
    };
  return event;
}

/** How the row of an `activity.updated` frame went, for a member's copy of it; null for any other frame. */
export async function memberActivityFacts(
  db: Db | Tx,
  event: RealtimeEvent,
): Promise<MemberActivityFacts | null> {
  if (event.type !== 'activity.updated') return null;
  const [row] = await db
    .select({ exitCode: activities.exitCode, failure: activities.failure, keyNeeded: activities.keyNeeded })
    .from(activities)
    .where(eq(activities.id, event.activity.id));
  return row ?? null;
}

/**
 * A member the owner invited reading (removed or not), with the language the words standing in for a card are said in;
 * null for the owner, the assistant and nobody, who read in full.
 */
export async function memberReader(
  db: Db | Tx,
  viewerId: string | null,
): Promise<{ locale: string | null } | null> {
  if (!viewerId) return null;
  const [row] = await db
    .select({ access: principals.memberAccess, preferences: accounts.preferences })
    .from(principals)
    .leftJoin(accounts, eq(accounts.id, principals.accountId))
    .where(eq(principals.id, viewerId));
  if (row?.access == null) return null;
  return { locale: safeLocaleOrNull((row.preferences as { locale?: unknown } | null)?.locale) };
}

/**
 * Whether the assistant reads as a member in this turn: one a member asked for, or a capped one that can't tell who
 * asked. What it reads there could end up in its answer to them, so it reads cards as they would.
 */
export async function turnReadsAsMember(
  db: Db | Tx,
  turn: { askedById: string | null; capped: boolean },
): Promise<boolean> {
  if (!turn.askedById) return turn.capped;
  const [row] = await db
    .select({ access: principals.memberAccess })
    .from(principals)
    .where(eq(principals.id, turn.askedById));
  return row ? row.access != null : turn.capped;
}
