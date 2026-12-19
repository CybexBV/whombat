/** The app holds both sessions. Only a preview approved by the person goes into Chat. Its reply is data,
 * never authority to call Home. A review is local to this app, short lived and consumed even on a lost answer.
 *
 * The person's assistant choice for the home decides at every step (docs/decisions/product-apps.md PAPP-18, 19): it is
 * read again where it is kept (`homeAgentCheck`) right before the question is shared, before a suggestion is shown for
 * review and before a confirmed one is applied. Off, another Whombat or assistant, rights narrowed, any newer revision
 * of the choice, or no answer from the Home box stops it there. */
import {
  canonicalJson,
  HomeProposal,
  HomeRoutine,
  type HomeTopic,
  sha256Hex,
  type ThreadView,
} from '@whombat/core';
import { controlValueFits, type DevicePage } from '@whombat/home-api';
import type { RuleDraft } from '@whombat/home-api/v2';
import { newControlRequest } from '../homeBox/control';
import { formatHomeReading } from '../homeBox/format';
import { homeEditorChoices, homeNewRuleForm, homeRuleInput } from '../homeBox/ruleForm';
import type { HomeAppSession } from '../homeBox/v2/session';
import type { HaWhombatSource } from '../homeBox/v2/whombat';
import { createClient } from '../http/client';
import type { ApplianceSession } from '../session/types';
import {
  type HomeAgentNeed,
  type HomeAgentRefusal,
  type HomeAgentTarget,
  homeAgentCheck,
  homeAgentChoicesFor,
} from './agentChoice';
import {
  type HomeAgentApply,
  type HomeAgentLink,
  type HomeAgentLinkKey,
  type HomeAgentLinkStore,
  homeAgentAllows,
} from './agentLink';
import type { HomeConnection } from './connection';
import {
  homeRoutineFits,
  homeRoutineForm,
  homeRoutineLines,
  homeRoutinePlan,
  homeRoutineResult,
} from './homeRoutine';
import {
  checkHomeQuestion as check,
  currentHome,
  type HomeAskStart,
  type HomeAskTopic,
  type HomeIdentity,
  type HomeSnapshot,
  type HomeTarget,
  homeQuestionText,
  homeQuestionWords,
  homeRuleDetails,
  homeRuleWouldOpen,
  homeTarget,
  safeHomeQuestion,
  sameHome,
} from './homeSnapshot';
import { fillWords } from './words';

export {
  HOME_ROUTINE_CONTROLS_MAX,
  HOME_ROUTINE_KINDS,
  HOME_ROUTINE_WHOLE_HOME,
  homeRoutineRooms,
  homeRoutineSnapshot,
} from './homeRoutine';

export type HomeChatSource = Pick<HaWhombatSource, 'owner' | 'device' | 'name' | 'session'>;

function account(session: ApplianceSession) {
  const state = session.state();
  check(
    state.status === 'open' && state.info.channel === 'app' && state.info.account && state.info.endpointId,
  );
  const { appliance, account, endpointId, authzGeneration } = state.info;
  return { box: appliance.id, account: account.id, endpointId, authzGeneration };
}
function sessionKey(session: ApplianceSession) {
  return canonicalJson(account(session));
}

/** Read the live owner and default DM, fail closed with older servers. No outbox, search, channel or fallback. */
export async function homePrivateChat(session: ApplianceSession) {
  const who = account(session);
  const client = createClient({ session, validateResponses: true });
  const me = await client.me.get({});
  const member = me.memberships[0];
  check(me.account.id === who.account && me.memberships.length === 1 && member?.role === 'owner');
  const burrow = member.burrowSlug;
  const { chats } = await client.chats.list({ params: { burrow } });
  const rooms = chats.filter((c) => c.default && c.room === 'chat' && !c.archivedAt);
  const chat = rooms[0];
  check(rooms.length === 1 && chat?.homeAssistantId && sessionKey(session) === canonicalJson(who));
  return {
    client,
    chat: {
      key: canonicalJson(who),
      burrow,
      owner: member.principalId,
      assistant: chat.homeAssistantId,
      chat: chat.id,
      name: chat.title,
    },
  };
}
type Chat = Awaited<ReturnType<typeof homePrivateChat>>['chat'];
export interface HomeDestination {
  id: string;
  name: string;
  session: ApplianceSession;
  chat: Chat;
}
export async function homeDestinations(sources: readonly HomeChatSource[]): Promise<HomeDestination[]> {
  const options = await Promise.all(
    sources.map(async (source) => {
      if (!source.owner || !source.session) return null;
      try {
        const { chat } = await homePrivateChat(source.session);
        return { id: source.device, name: `${source.name} · ${chat.name}`, session: source.session, chat };
      } catch {
        return null;
      }
    }),
  );
  return options.filter((o) => o !== null);
}

/* The person's assistant choice ------------------------------------------------------------------------------------ */

/** What a form started from `start` may help with, before the person's choice narrows it. */
export function homeAskTopics(start: HomeAskStart): HomeAskTopic[] {
  if (start.kind === 'device') return ['device', 'control'];
  if (start.kind === 'rule') return ['routine', 'rule'];
  return [start.kind];
}

/**
 * What a page may offer to ask, under the person's choice as the page reads it (the choice alone, no Whombat read):
 * nothing while it isn't known or is off; within the chosen assistant's rights; everything while they pick a Whombat
 * each time. The form narrows again once it has read the Whombats, and the checks when it goes decide.
 */
export function homeAskOffered(link: HomeAgentLink | null, start: HomeAskStart): HomeAskTopic[] {
  if (!link || link.kind === 'off') return [];
  const topics = homeAskTopics(start);
  return link.kind === 'chosen' ? topics.filter((t) => homeAgentAllows(link.rights, t)) : topics;
}

/**
 * What every question needs: this device's own store of the person's choices, for where the Home box doesn't keep
 * them (a member, an older Home box). From Home API 2.47 the Home box's word decides for an owner or admin, read again
 * at each step; without an answer from it nothing goes on.
 */
export interface HomeAskConsent {
  local: Pick<HomeAgentLinkStore, 'get'>;
}

/** The person's choice stopped Home (`why`, as `homeAgentCheck` says): nothing was shared, shown or changed. */
export class HomeConsentRefused extends Error {
  readonly why: HomeAgentRefusal;
  constructor(why: HomeAgentRefusal) {
    super(`Home assistant choice: ${why}`);
    this.why = why;
  }
}

/** The choice a question was shared under: whose, the assistant it went to, and the revision read then. */
interface Consent {
  key: HomeAgentLinkKey;
  local: Pick<HomeAgentLinkStore, 'get'>;
  target: HomeAgentTarget;
  revision: string;
}

/** The choice read now where it is kept: `need` allowed for the same assistant, under `revision` when given. */
async function allowed(
  connection: HomeConnection,
  c: Omit<Consent, 'revision'> & { revision: string | null },
  need: HomeAgentNeed,
) {
  const verdict = await homeAgentCheck({
    key: c.key,
    local: c.local,
    choices: homeAgentChoicesFor(connection),
    target: c.target,
    need,
    since: c.revision,
  });
  if (!verdict.ok) throw new HomeConsentRefused(verdict.why);
  return verdict.revision;
}

export const HOME_REVIEW_MS = 10 * 60_000;
interface Grant {
  who: HomeIdentity;
  chat: Chat;
  /** The choice it was shared under: review and applying need the same revision and the same assistant. */
  consent: Consent;
  root: string;
  textHash: string;
  topic: 'control' | 'rule';
  /** The one control picked, or a routine's whole list in the order it was shared (`c1` first). */
  targets: HomeTarget[];
  routine: boolean;
  made: number;
  homeName: string;
}
const grants = new Map<string, Grant>();
const keyOf = (key: string, root: string) => canonicalJson([key, root]);
function fresh(made: number) {
  const age = Date.now() - made;
  return age >= 0 && age < HOME_REVIEW_MS;
}
function forgetExpired() {
  for (const [key, g] of grants) if (!fresh(g.made)) grants.delete(key);
}

/**
 * Read each control again. A single change must find the same reading it showed; a routine the same control with the
 * same limits, whatever it reads now. Home must be switching and not paused.
 */
async function liveTargets(
  connection: HomeConnection,
  who: HomeIdentity,
  targets: readonly HomeTarget[],
  exact: boolean,
) {
  const session = sameHome(connection, who);
  const pages = new Map<string, DevicePage>();
  const devices = [...new Set(targets.map((t) => t.device))];
  for (let i = 0; i < devices.length; i += 8) {
    const batch = devices.slice(i, i + 8);
    const read = await Promise.all(batch.map((device) => session.call('device', { device })));
    read.forEach((page, n) => {
      check(page.device.id === batch[n]);
      pages.set(page.device.id, page);
    });
  }
  const current: HomeTarget[] = [];
  for (const target of targets) {
    const page = pages.get(target.device);
    check(page);
    const values = page.values.filter((v) => v.id === target.id);
    const value = values[0];
    check(values.length === 1 && value);
    const now = homeTarget(page, value);
    check(
      now &&
        now.word === target.word &&
        (exact ? now.signature === target.signature : now.binding === target.binding),
    );
    current.push(now);
  }
  const overview = await session.call('overview', {});
  check(
    overview.pause?.paused === false &&
      overview.mode === 'switching' &&
      sameHome(connection, who) === session,
  );
  return { session, pages, current };
}
async function liveTarget(connection: HomeConnection, who: HomeIdentity, target: HomeTarget) {
  const { session, pages, current } = await liveTargets(connection, who, [target], true);
  const page = pages.get(target.device);
  const now = current[0];
  check(page && now);
  return { session, page, current: now };
}

export interface HomeShare {
  connection: HomeConnection;
  who: HomeIdentity;
  homeName: string;
  destination: HomeDestination;
  topic: HomeTopic;
  target?: HomeTarget;
  snapshot: HomeSnapshot;
  question: string;
  extra: boolean;
  locale?: string | null;
  made: number;
  /** Required: no question goes without the person's choice read again. */
  consent: HomeAskConsent;
}
export class HomeDeliveryUnknown extends Error {}

export async function askFromHome(share: HomeShare, active: () => boolean) {
  const made = Date.now();
  const { connection, who, destination, topic, question, snapshot, target, extra, locale } = share;
  const text = homeQuestionText(topic, question, snapshot, extra, target, locale);
  check(text && fresh(share.made) && share.consent?.local);
  const [{ client, chat }, session] = await Promise.all([
    homePrivateChat(destination.session),
    currentHome(connection, who),
  ]);
  check(canonicalJson(chat) === canonicalJson(destination.chat));
  const ids = account(destination.session);
  // The assistant this goes to, as its own session says now: what a chosen Whombat must be.
  const agent = {
    key: { home: who.box, person: who.person },
    local: share.consent.local,
    target: { device: destination.id, appliance: ids.box, account: ids.account, assistant: chat.assistant },
  };
  const routine = topic === 'rule' && !!snapshot.routine;
  if (routine) {
    check((await liveTargets(connection, who, snapshot.targets, false)).session === session);
  } else if (topic === 'rule' || topic === 'control') {
    check(target && (await liveTarget(connection, who, target)).session === session);
  }
  // Last before sharing: switched off, another Whombat, or rights narrowed on another device counts now.
  let revision = await allowed(connection, { ...agent, revision: null }, { topic });
  if (extra) revision = await allowed(connection, { ...agent, revision }, { extra: true });
  check(
    active() &&
      fresh(share.made) &&
      sameHome(connection, who) === session &&
      sessionKey(destination.session) === chat.key,
  );
  const sent = await client.chats
    .start({
      params: { burrow: chat.burrow },
      body: { text, homeQuestion: { topic, chat: chat.chat, assistant: chat.assistant } },
    })
    .catch(() => {
      throw new HomeDeliveryUnknown();
    });
  check(sent.status === 'ok');
  const { conversation, message } = sent.data;
  check(
    conversation.id === chat.chat &&
      conversation.kind === 'dm' &&
      !conversation.chat &&
      message.authorId === chat.owner &&
      message.conversationId === chat.chat &&
      message.text === text &&
      !message.threadRootId &&
      message.card?.kind === 'pill' &&
      message.card.homeQuestion === topic &&
      sessionKey(destination.session) === chat.key,
  );
  const targets = routine ? snapshot.targets : target ? [target] : [];
  if ((topic === 'rule' || topic === 'control') && targets.length && active() && fresh(made)) {
    forgetExpired();
    const key = keyOf(chat.key, message.id);
    check(!grants.has(key));
    if (grants.size >= 16) grants.delete([...grants.keys()][0] as string);
    grants.set(key, {
      root: message.id,
      textHash: sha256Hex(text),
      who,
      chat,
      consent: { ...agent, revision },
      topic,
      targets,
      routine,
      made,
      homeName: who.home ?? share.homeName,
    });
  }
  return message.id;
}

export type HomeThread = Pick<ThreadView, 'root' | 'replies' | 'conversationId'>;
function proposalIn(g: Grant, thread: HomeThread) {
  const { root, conversationId, replies } = thread;
  const reply = replies.at(-1);
  check(
    conversationId === g.chat.chat &&
      root.id === g.root &&
      root.conversationId === conversationId &&
      root.authorId === g.chat.owner &&
      sha256Hex(root.text) === g.textHash &&
      !root.threadRootId &&
      !root.deletedAt &&
      !root.editedAt &&
      !root.settled &&
      root.card?.kind === 'pill' &&
      root.card.homeQuestion === g.topic &&
      reply &&
      !reply.deletedAt &&
      !reply.editedAt &&
      reply.conversationId === conversationId &&
      reply.threadRootId === g.root &&
      reply.authorId === g.chat.assistant &&
      reply.card?.kind === 'pill' &&
      (g.routine
        ? !!reply.card.homeRoutine && !reply.card.homeProposal
        : reply.card.homeProposal?.kind === g.topic && !reply.card.homeRoutine),
  );
  if (g.routine) {
    const routine = HomeRoutine.parse(reply.card.homeRoutine);
    const result = homeRoutineResult(routine, g.targets);
    check(result && safeHomeQuestion(routine.name));
    if (result === 'opening') return result;
    return { id: reply.id, proposal: null, routine };
  }
  const proposal = HomeProposal.parse(reply.card.homeProposal);
  const target = g.targets[0];
  check(
    target &&
      controlValueFits(target.range, proposal.value) &&
      (proposal.kind !== 'rule' || safeHomeQuestion(proposal.name)),
  );
  if (proposal.kind === 'rule' && homeRuleWouldOpen(target, proposal.value)) return 'opening' as const;
  return { id: reply.id, proposal, routine: null };
}

/** A suggestion this app may review: one change or rule (`proposal`), or a routine of several steps (`routine`). */
export interface HomeOffer {
  box: string;
  key: string;
  reply: string;
  until: number;
  proposal: HomeProposal | null;
  routine: HomeRoutine | null;
}
/** Only a verified reply in the tab that asked can explain why a proposed opening was left out. */
export function homeSuggestion(session: ApplianceSession, thread: HomeThread): HomeOffer | 'opening' | null {
  forgetExpired();
  try {
    const key = keyOf(sessionKey(session), thread.root.id);
    const g = grants.get(key);
    if (!g) return null;
    const result = proposalIn(g, thread);
    if (result === 'opening') return result;
    const { id, proposal, routine } = result;
    return { box: g.who.box, key, reply: id, until: g.made + HOME_REVIEW_MS, proposal, routine };
  } catch {
    return null;
  }
}
export function homeOffer(session: ApplianceSession, thread: HomeThread): HomeOffer | null {
  const result = homeSuggestion(session, thread);
  return result === 'opening' ? null : result;
}
export function dismissHomeOffer(offer: HomeOffer) {
  grants.delete(offer.key);
}

/** What a confirmed suggestion did; `refused` when the person's assistant choice no longer allowed it (nothing changed). */
export type HomeOutcome = 'confirmed' | 'on_its_way' | 'saved' | 'uncertain' | 'changed' | 'refused';
/** What a confirm that didn't get an answer says: unknown once sent, else why nothing was sent. */
const notDone = (sent: boolean, error: unknown): HomeOutcome =>
  sent ? 'uncertain' : error instanceof HomeConsentRefused ? 'refused' : 'changed';
export interface HomeReview {
  home: string;
  by: string;
  /** The control, or for a routine when it starts. */
  device: string;
  /** Multi-line: the control's reading and limits, or a routine's steps, conditions, gaps and warnings in full. */
  now: string;
  change: string;
  rule: string | null;
  says: string | null;
  confirmLabel: string;
  /** A routine's parts one per line, for a screen that lists them: what it sets, when it won't, what it leaves out. */
  routine?: { steps: string[]; guests: string | null; missing: string[]; warnings: string[] };
  confirm(): Promise<HomeOutcome>;
}

/** Take the grant before any await. The explicit Review tap may ask Home for a draft. Only a second tap
 * on the exact action calls control or saves the particular draft Home described. Both read the person's choice again
 * (the same assistant, the same revision as when it was shared, the right to apply this kind); a refusal throws
 * `HomeConsentRefused`. */
export async function reviewHomeOffer(
  offer: HomeOffer,
  session: ApplianceSession,
  connection: HomeConnection,
  active: () => boolean,
  locale?: string | null,
): Promise<HomeReview> {
  const grant = grants.get(offer.key);
  dismissHomeOffer(offer);
  check(
    grant && grant.who.box === connection.box && grant.chat.key === sessionKey(session) && fresh(grant.made),
  );
  const { who, chat, root, made } = grant;
  const { proposal } = offer;
  const apply: HomeAgentApply = grant.routine ? 'routine' : grant.topic;
  // The choice it was shared under, still: a newer revision, another assistant or fewer rights stop it.
  const consented = () => allowed(connection, grant.consent, { apply });
  const sameThread = async () => {
    check(active() && fresh(made) && chat.key === sessionKey(session));
    const { client, chat: current } = await homePrivateChat(session);
    check(canonicalJson(current) === canonicalJson(chat));
    const [thread, home] = await Promise.all([
      client.messages.thread({ params: { burrow: chat.burrow, messageId: root }, query: { limit: 1 } }),
      currentHome(connection, who),
    ]);
    const latest = proposalIn(grant, thread);
    check(
      latest !== 'opening' &&
        latest.id === offer.reply &&
        canonicalJson(latest.proposal) === canonicalJson(proposal) &&
        canonicalJson(latest.routine) === canonicalJson(offer.routine),
    );
    return home;
  };
  if (grant.routine) return reviewRoutine(grant, offer, sameThread, consented, connection, active, locale);
  const target = grant.targets[0];
  check(proposal && target && !grant.routine);
  const verify = async () => {
    const home = await sameThread();
    const live = await liveTarget(connection, who, target);
    await consented();
    check(
      live.session === home &&
        controlValueFits(live.current.range, proposal.value) &&
        (proposal.kind !== 'rule' || !homeRuleWouldOpen(live.current, proposal.value)) &&
        active() &&
        fresh(made) &&
        chat.key === sessionKey(session),
    );
    return live;
  };
  const live = await verify();
  const w = homeQuestionWords(locale);
  const details = proposal.kind === 'rule' ? homeRuleDetails(target, locale) : target.details;
  check(details);
  const range = target.range;
  const value =
    range.kind === 'number'
      ? `${proposal.value} ${range.unit}`
      : formatHomeReading(
          range.kind === 'on'
            ? { kind: 'on', on: !!proposal.value }
            : { kind: 'open', open: !!proposal.value },
          locale,
        );
  const set = { device: target.device, control: target.word, value: proposal.value };
  let draft: RuleDraft | null = null;
  if (proposal.kind === 'rule') {
    const { when } = proposal;
    const choices = homeEditorChoices([{ ...live.page.device, values: live.page.values }]);
    const input = homeRuleInput(
      {
        ...homeNewRuleForm(),
        name: proposal.name,
        when: [{ ...when, days: when.days ?? [] }],
        do: [{ do: 'set', ...set }],
      },
      { choices },
    );
    check(input.ok);
    draft = await live.session.call('rules.draft', input.input);
    check(
      draft.by.who === 'person' &&
        draft.by.name === who.personName &&
        draft.name === input.input.name &&
        draft.rule === null &&
        draft.willBe === 'off' &&
        !draft.takesOver.length &&
        draft.sets.length === 1 &&
        draft.sets[0] === target.id &&
        canonicalJson(draft.body) === canonicalJson(input.input.body) &&
        Date.parse(draft.until) > Date.now() &&
        fresh(made) &&
        active(),
    );
  }
  let spent = false;
  return {
    home: grant.homeName,
    by: fillWords(w.by, { person: who.personName }),
    device: [target.room, target.deviceName].filter(Boolean).join(' · '),
    now: details,
    change: fillWords(w.change, { control: target.name, value }),
    rule: draft?.name ?? null,
    says: draft?.says ?? null,
    confirmLabel: draft ? w.save : fillWords(w.set, { value }),
    async confirm() {
      if (spent) return 'changed';
      spent = true;
      let sent = false;
      try {
        const { session: home } = await verify();
        check(
          active() && fresh(made) && sameHome(connection, who) === home && chat.key === sessionKey(session),
        );
        if (draft) {
          check(Date.parse(draft.until) > Date.now());
          sent = true;
          const rule = await home.call('rules.save', { draft: draft.draft });
          check(
            rule.on === false &&
              rule.name === draft.name &&
              canonicalJson(rule.body) === canonicalJson(draft.body) &&
              !rule.takesOver.length,
          );
          return 'saved';
        }
        const request = newControlRequest();
        sent = true;
        const out = await home.call('control', { ...set, request });
        check(out.request === request && !out.again && out.value === target.id);
        return out.outcome;
      } catch (error) {
        return notDone(sent, error);
      }
    },
  };
}

/**
 * A routine: read every control it sets again, ask Home for the draft in the person's own session, and show its steps
 * with the names only this app knows, what it leaves out and why it might not start. Only a second tap saves exactly
 * that draft, switched off.
 */
async function reviewRoutine(
  grant: Grant,
  offer: HomeOffer,
  sameThread: () => Promise<HomeAppSession>,
  consented: () => Promise<string>,
  connection: HomeConnection,
  active: () => boolean,
  locale?: string | null,
): Promise<HomeReview> {
  const { who, made, targets } = grant;
  const routine = offer.routine;
  const plan = routine && homeRoutinePlan(routine, targets);
  check(routine && plan && !offer.proposal);
  const used = plan.steps.flatMap((step) => (step.do === 'set' ? [step.target] : []));
  const verify = async () => {
    const home = await sameThread();
    const live = await liveTargets(connection, who, used, false);
    await consented();
    check(live.session === home && active() && fresh(made) && sameHome(connection, who) === home);
    return live;
  };
  const live = await verify();
  const state = live.session.state();
  check(state.state === 'open' && homeRoutineFits(routine, state.api.minor));
  const w = homeQuestionWords(locale);
  const warnings: string[] = [];
  // The disabled draft can wait until the household has set up presence sharing.
  if (routine.when.on === 'presence' && !(await live.session.call('presence', {})).people.length)
    warnings.push(w.routine.sharing);
  const choices = homeEditorChoices([...live.pages.values()].map((p) => ({ ...p.device, values: p.values })));
  const input = homeRuleInput(homeRoutineForm(routine, plan), { choices, minor: state.api.minor });
  check(input.ok);
  const draft = await live.session.call('rules.draft', input.input);
  const sets = [...new Set(used.map((t) => t.id))].sort();
  check(
    draft.by.who === 'person' &&
      draft.by.name === who.personName &&
      draft.name === input.input.name &&
      draft.rule === null &&
      draft.willBe === 'off' &&
      !draft.takesOver.length &&
      canonicalJson([...draft.sets].sort()) === canonicalJson(sets) &&
      canonicalJson(draft.body) === canonicalJson(input.input.body) &&
      Date.parse(draft.until) > Date.now() &&
      fresh(made) &&
      active(),
  );
  const lines = homeRoutineLines(routine, plan, locale);
  let spent = false;
  return {
    home: grant.homeName,
    by: fillWords(w.by, { person: who.personName }),
    device: lines.when,
    now: [
      ...lines.steps,
      ...(lines.guests ? [lines.guests] : []),
      ...(lines.missing.length ? [w.routine.notIncluded, ...lines.missing] : []),
      ...warnings,
    ].join('\n'),
    change: w.routine.savesOff,
    rule: draft.name,
    says: draft.says,
    confirmLabel: w.save,
    routine: { steps: lines.steps, guests: lines.guests, missing: lines.missing, warnings },
    async confirm() {
      if (spent) return 'changed';
      spent = true;
      let sent = false;
      try {
        const { session: home } = await verify();
        check(active() && fresh(made) && sameHome(connection, who) === home);
        check(Date.parse(draft.until) > Date.now());
        sent = true;
        const rule = await home.call('rules.save', { draft: draft.draft });
        check(
          rule.on === false &&
            rule.name === draft.name &&
            canonicalJson(rule.body) === canonicalJson(draft.body) &&
            !rule.takesOver.length,
        );
        return 'saved';
      } catch (error) {
        return notDone(sent, error);
      }
    },
  };
}
