/**
 * What a turn puts in front of people: whether something of it is there already (a posting tool), its final text —
 * posted where the agent was asked, never twice — and “{name} is thinking” while it works
 * on an answer (working-signal.md WG-01).
 */

import { connectWhombatMcp, type TurnEvent, type TurnUsage, type WhombatMcp } from '@whombat/agent-runtime';
import {
  CouncilFinishOutput,
  CouncilOkOutput,
  CouncilStartOutput,
  CouncilTellOutput,
  DelegateFinishOutput,
  DelegateOfferOutput,
  type DispatchContext,
  MCP_POSTING_TOOLS,
  type McpToolName,
  quietTurn,
  splitEndLines,
} from '@whombat/core';
import { NO_REPLY } from '../prompt';
import type { TurnDeps } from './deps';
import { type Answer, replyShape } from './reply-shape';

/** Where a turn's final text goes: the turn's thread (the trigger's), else the conversation. */
export function finalThreadOf(ctx: DispatchContext): string | null {
  return ctx.dispatch.threadRootId ?? null;
}

/** What a reply says and the buttons under it: its last `MORE:` and `REPLIES:` lines, or the posting tool's own. */
function answerOf(text: string, input?: { suggestions?: unknown; more?: unknown }): Answer {
  const said = splitEndLines(text);
  const suggestions = Array.isArray(input?.suggestions)
    ? input.suggestions.filter((s): s is string => typeof s === 'string')
    : [];
  const more = typeof input?.more === 'string' && input.more.trim() ? input.more.trim() : null;
  return {
    text: said.text,
    replies: suggestions.length ? suggestions : said.replies,
    more: more ?? said.more,
  };
}

/**
 * Whether a tool's post went where the final text goes (`postFinal`): the top of the turn's conversation, or the turn's
 * thread named by its root. A post anywhere else, or one whose place the runner can't tell (a reply named by another
 * message of the thread), doesn't stand in for the answer; when it was in fact the same place, the server joins the
 * same words again to it rather than posting twice.
 */
function inFinalPlace(
  ctx: DispatchContext,
  tool: string,
  input: Record<string, unknown> | undefined,
): boolean {
  const thread = finalThreadOf(ctx);
  if (tool === 'reply_in_thread') return thread !== null && input?.messageId === thread;
  if (tool === 'post_message' || tool === 'post_card')
    return input?.conversationId === ctx.conversation.id && (input?.threadRootId ?? null) === thread;
  return false;
}

/** Whether an answer already posted holds everything a later one would show: the same words and no new button. */
function covers(posted: Answer, next: Answer): boolean {
  return (
    posted.text === next.text &&
    next.replies.every((r) => posted.replies.includes(r)) &&
    (!next.more || posted.more !== null)
  );
}

/**
 * What a post put in front of people: the message (an earlier one, when the post joined it), whether it asks, and the
 * quick replies and “More detail” it offers as Whombat stored it (null when the answer didn't say).
 */
type Delivery = {
  ok: boolean;
  messageId: string | null;
  asks: boolean;
  stored: Pick<Answer, 'replies' | 'more'> | null;
};

/** A posting tool's answer, as people see its message. */
function deliveryOf(ok: boolean, body: Record<string, unknown> | undefined): Delivery {
  const replies = body?.suggestions;
  const more = body?.more;
  return {
    ok,
    messageId: typeof body?.messageId === 'string' ? body.messageId : null,
    asks: body?.asks === true,
    stored: Array.isArray(replies)
      ? {
          replies: replies.filter((r): r is string => typeof r === 'string'),
          more: typeof more === 'string' && more ? more : null,
        }
      : null,
  };
}

/** An answer as the person sees it: its words, with the buttons its message holds (an earlier one's too). */
function shown(answer: Answer, delivery: Delivery): Answer {
  return { ...answer, ...delivery.stored, asks: delivery.asks };
}

/** Posts the turn's final text where the agent was asked (in the thread when the trigger was a reply). */
async function postFinal(ctx: DispatchContext, finalText: string, mcp: WhombatMcp): Promise<Delivery> {
  // Last `MORE:` and `REPLIES:` lines offer “More detail” and quick replies, only alongside an answer.
  const { text, more, replies } = splitEndLines(finalText);
  if (!text) return deliveryOf(false, undefined);
  // A plan waiting for the person's go-ahead always asks for their decision, even without a trailing question mark.
  const planWaits = ctx.t3Threads?.some((t) => t.event === 'finished' && t.plan) === true;
  const extra = {
    ...(more ? { more } : {}),
    ...(replies.length ? { suggestions: replies } : {}),
    ...(planWaits ? { asks: true } : {}),
  };
  const thread = finalThreadOf(ctx);
  const res = thread
    ? await mcp.call('reply_in_thread', { messageId: thread, text, ...extra })
    : await mcp.call('post_message', { conversationId: ctx.conversation.id, text, ...extra });
  return deliveryOf(res.ok, res.body);
}

type PostingDeps = Pick<TurnDeps, 'connectMcp' | 'serverUrl' | 'log'>;
const BOOKKEEPING_TOOLS = new Set(['report_done', 'set_status', 'run_log', 'run_step', 'run_files']);
/**
 * Tools whose card is the turn's answer: the agent's words go above or under the council's or the checklist's card,
 * and anything it says besides would sit under the card, repeat it and hide the card's quick replies. Each answers
 * with its own success status (`started`, `offered`, `finished`, `ok`), read through its contract: a refusal, or an
 * outcome that isn't the tool's, is no card.
 */
type CardOutcome = { safeParse(v: unknown): { success: boolean; data?: unknown } };
const CARD_ANSWER_TOOLS = new Map<string, CardOutcome>([
  ['council_start', CouncilStartOutput],
  ['council_note', CouncilOkOutput],
  ['council_tell', CouncilTellOutput],
  ['council_finish', CouncilFinishOutput],
  ['delegate_offer', DelegateOfferOutput],
  ['delegate_finish', DelegateFinishOutput],
]);

/** Whether a card tool's result put its card in front of people. */
function cardShown(name: string, structured: Record<string, unknown> | undefined): boolean {
  const read = CARD_ANSWER_TOOLS.get(name)?.safeParse(structured);
  return !!read?.success && (read.data as { status?: unknown }).status !== 'refused';
}

/** Posts a final text over the turn's own MCP connection; a failed Chat delivery fails the turn. */
async function postFinalText(ctx: DispatchContext, deps: PostingDeps, text: string): Promise<Delivery> {
  const mcp = await (deps.connectMcp ?? ((t) => connectWhombatMcp(t)))({
    url: new URL(ctx.mcpPath, deps.serverUrl).toString(),
    token: ctx.agentToken.token,
  });
  try {
    const posted = await postFinal(ctx, text, mcp);
    if (!posted.ok) {
      if (ctx.dispatch.mode === 'reply')
        throw new Error('The answer could not be posted to the conversation.');
      deps.log('warn', `${ctx.agent.name} could not post its reply in ${ctx.conversation.title}`, {
        dispatchId: ctx.dispatch.id,
      });
    }
    return posted;
  } finally {
    await mcp.close().catch(() => {});
  }
}

export class TurnReply {
  /** Something of the turn's is in front of people. A progress message is not its final answer. */
  posted = false;
  /**
   * Replies show "{name} is thinking" until the agent has said something (in an earlier attempt too, when a restart cut
   * the turn off after it posted), and again once it acts after that (working-signal.md WG-01); runs and answers do not.
   */
  thinking: boolean;
  /** What the turn's model calls used, with its last final text. */
  usage: TurnUsage | undefined;
  #finalText = '';
  #workedSincePost = false;
  /** It started a run without a checkout of its own, whose turn answers. */
  #handedToRun = false;
  /** It made a schedule, whose card in the room says what the turn will do (and carries its buttons). */
  #scheduled = false;
  /** A council's or a checklist's card says what the turn had to say. */
  #answeredByCard = false;
  #posts = new Map<string, unknown>();
  /**
   * What the turn posted so far, as people read it: each answer's words and buttons, and whether it went where the
   * final text goes.
   */
  #answers: { answer: Answer; here: boolean }[] = [];
  /**
   * The messages the turn put in front of people, cards included: each once, also when a later post joined it. A post
   * whose message isn't known counts on its own.
   */
  #messageIds = new Set<string>();
  #unnamedMessages = 0;
  /** Its final text went out as a message of the runner's (so the shape of its answer is logged there). */
  #deliveredFinal = false;
  #earlierUsage: TurnUsage | undefined;
  readonly #ctx: DispatchContext;
  /**
   * A Looks ahead check or an update note (Whombat looks-ahead.md, update-notes.md): nothing shows it at work and its
   * final text is never posted; what it has to say reaches the person only through its own tool.
   */
  readonly #quiet: boolean;

  constructor(ctx: DispatchContext) {
    this.#ctx = ctx;
    this.#quiet = quietTurn(ctx.dispatch.trigger);
    const postedBefore = ctx.dispatch.postedAt != null;
    this.thinking = ctx.dispatch.mode === 'reply' && !postedBefore && !this.#quiet;
  }

  /** A tool call; true when the turn thinks again, which a beat should say soon. */
  toolCall(ev: Extract<TurnEvent, { type: 'tool_call' }>): boolean {
    // Wait for the result before counting a message as delivered.
    if (MCP_POSTING_TOOLS.has(ev.name as McpToolName) || CARD_ANSWER_TOOLS.has(ev.name)) {
      this.#posts.set(ev.id ?? ev.name, ev.input);
      this.thinking = false;
    } else {
      if (!BOOKKEEPING_TOOLS.has(ev.name)) this.#workedSincePost = true;
      if (this.thinking || this.#ctx.dispatch.mode !== 'reply' || this.#quiet) return false;
      // Still at work after it said something (“I’m using the health-report skill …”): thinking again, or
      // nothing on screen says so until its answer (working-signal.md WG-01).
      this.thinking = true;
      return true;
    }
    return false;
  }

  /** A failed posting call must not hide the answer. Bookkeeping never counts as delivery. */
  toolResult(ev: Extract<TurnEvent, { type: 'tool_result' }>): void {
    const structured = ev.outcome?.structured;
    const status = structured?.status;
    const card = CARD_ANSWER_TOOLS.has(ev.name);
    const ok = ev.ok && (card ? cardShown(ev.name, structured) : status === undefined || status === 'ok');
    // Without a checkout, `start_run` has the turn end with only NO_REPLY: the run shows in the thread, and its own
    // turn answers.
    if (ev.name === 'start_run' && !this.#ctx.workspace) {
      if (ok) {
        this.#handedToRun = true;
        this.#workedSincePost = false;
      }
      return;
    }
    // A schedule it made comes with its card (on the reply, or on its own after NO_REPLY): that card answers. A list or
    // a cancel answers nothing.
    if (ev.name === 'schedule') {
      const made = structured?.schedule as { status?: unknown } | null | undefined;
      if (ok && made && made.status !== 'ended') {
        this.#scheduled = true;
        this.#workedSincePost = false;
      }
      return;
    }
    if (!card && !MCP_POSTING_TOOLS.has(ev.name as McpToolName)) return;
    const key = ev.id ?? ev.name;
    const input = this.#posts.get(key) as
      | (Record<string, unknown> & { text?: unknown; suggestions?: unknown; more?: unknown })
      | undefined;
    this.#posts.delete(key);
    if (!ok) return;
    this.posted = true;
    this.#workedSincePost = false;
    const delivery = deliveryOf(true, structured);
    this.#counted(delivery);
    if (card) {
      this.#answeredByCard = true;
      return;
    }
    if (typeof input?.text === 'string')
      this.#answers.push({
        answer: shown(answerOf(input.text, input), delivery),
        here: inFinalPlace(this.#ctx, ev.name, input),
      });
  }

  /** One more message in front of people, unless the post joined one counted already. */
  #counted(delivery: Delivery): void {
    if (delivery.messageId) this.#messageIds.add(delivery.messageId);
    else this.#unnamedMessages++;
  }

  /** How many messages the turn put in front of people so far. */
  get #messages(): number {
    return this.#messageIds.size + this.#unnamedMessages;
  }

  /** The provider's answer so far, and the turn's usage so far. */
  final(ev: Extract<TurnEvent, { type: 'final' }>): void {
    this.#finalText = ev.text;
    this.usage = combinedUsage(this.#earlierUsage, ev.usage);
  }

  /** The model was refused and the turn runs again (ME-05): what the refused attempt said is not its answer. */
  discardFinal(): void {
    this.#finalText = '';
  }

  /** A person's direct request must end with an answer after its work, not just a progress message or hint. */
  get needsCompletion(): boolean {
    const { dispatch, conversation, outside } = this.#ctx;
    const direct = ['dm', 'mention', 'expand'].includes(dispatch.trigger);
    return (
      !outside &&
      conversation.kind === 'dm' &&
      dispatch.mode === 'reply' &&
      direct &&
      !this.#answeredByCard &&
      ((!this.posted && !this.#handedToRun && !this.#scheduled && !dispatch.postedAt) ||
        this.#workedSincePost) &&
      noAnswer(this.#finalText)
    );
  }

  /** Keep the first attempt's usage while asking the same session to give its missing answer. */
  beginRecovery(): void {
    this.#earlierUsage = this.usage;
    this.#finalText = '';
    this.thinking = !this.#quiet;
  }

  /**
   * A follow-up the turn took (steering.md SX-06): any distinct answer it gave before goes out now,
   * and the turn works on a new request — thinking again, its own final text to come.
   */
  async steered(deps: PostingDeps): Promise<void> {
    const answered = this.#unposted();
    if (answered) await this.#deliver(deps, answered);
    else this.#logToolAnswer(deps);
    this.#finalText = '';
    this.#answers = [];
    this.#workedSincePost = false;
    this.#handedToRun = false;
    this.#scheduled = false;
    this.#answeredByCard = false;
    // The new request's answer is logged on its own, through a tool or as the final text.
    this.#deliveredFinal = false;
    this.posted = false;
    this.thinking = this.#ctx.dispatch.mode === 'reply' && !this.#quiet;
  }

  /**
   * The provider's answer is complete while it still does its own upkeep (hermes-engine.md HE-S20): the answer goes out
   * now, and nothing says the agent is thinking any more.
   */
  async answered(deps: PostingDeps): Promise<void> {
    const text = this.#unposted();
    if (text) await this.#deliver(deps, text);
    this.thinking = false;
  }

  /**
   * At the end of the turn: its answer, even when it sent a progress message earlier. When it answered only through a
   * posting tool, the shape of that answer is logged instead.
   */
  async postFinal(deps: PostingDeps): Promise<void> {
    const text = this.#unposted();
    if (text) await this.#deliver(deps, text);
    else this.#logToolAnswer(deps);
  }

  /** The turn (or the request a follow-up ends) answered only through a posting tool: that answer's shape. */
  #logToolAnswer(deps: PostingDeps): void {
    if (this.#deliveredFinal || this.#quiet || this.#ctx.dispatch.mode !== 'reply') return;
    const last = this.#answers.at(-1);
    if (last) this.#logShape(deps, last.answer, 'tool');
  }

  async #deliver(deps: PostingDeps, text: string): Promise<void> {
    const delivery = await postFinalText(this.#ctx, deps, text);
    this.#workedSincePost = false;
    // A failed delivery shows nothing: what a tool posted earlier still counts, and the answer may go out again later.
    if (!delivery.ok) return;
    this.posted = true;
    const answer = shown(answerOf(text), delivery);
    this.#answers.push({ answer, here: true });
    this.#counted(delivery);
    this.#deliveredFinal = true;
    this.#logShape(deps, answer, 'final');
  }

  /** One line per answer, without its words, so the replies' length and buttons can be measured (`reply.shape`). */
  #logShape(deps: PostingDeps, answer: Answer, via: 'final' | 'tool'): void {
    deps.log('info', 'reply.shape', {
      dispatchId: this.#ctx.dispatch.id,
      via,
      ...replyShape(this.#ctx, answer, this.#messages),
    });
  }

  /**
   * The final text still to post, or null. `NO_REPLY`: a retry of a turn that already posted had nothing new to say
   * (`turnPrompt`); a scheduled check that found nothing. A final with the words of an answer already posted where the
   * final goes goes out only when it adds a button to it: the server then puts the button on that message instead of a
   * second one. The same words posted somewhere else don't answer where the person asked.
   */
  #unposted(): string | null {
    if (this.#answeredByCard || this.#quiet) return null;
    // Runs and search answers have their own completion tools and keep their delivery rules.
    if (this.#ctx.dispatch.mode !== 'reply' && this.posted) return null;
    const text = this.#finalText.trim();
    if (noAnswer(text)) return null;
    const answer = answerOf(text);
    return this.#answers.some((posted) => posted.here && covers(posted.answer, answer)) ? null : text;
  }
}

/** A final text that says nothing: empty, only end lines, or `NO_REPLY` (with or without end lines after it). */
function noAnswer(finalText: string): boolean {
  const body = splitEndLines(finalText).text;
  return !body || body === NO_REPLY;
}

function combinedUsage(a: TurnUsage | undefined, b: TurnUsage | undefined): TurnUsage | undefined {
  if (!a || !b) return a ?? b;
  const sum = (key: 'cacheReadTokens' | 'cacheWriteTokens' | 'costUsd') =>
    a[key] === undefined && b[key] === undefined ? {} : { [key]: (a[key] ?? 0) + (b[key] ?? 0) };
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    ...sum('cacheReadTokens'),
    ...sum('cacheWriteTokens'),
    ...sum('costUsd'),
    ...(a.largestCallInputTokens !== undefined || b.largestCallInputTokens !== undefined
      ? { largestCallInputTokens: Math.max(a.largestCallInputTokens ?? 0, b.largestCallInputTokens ?? 0) }
      : {}),
  };
}
