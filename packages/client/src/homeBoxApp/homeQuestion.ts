/** The app holds both sessions. Only a preview approved by the person goes into Chat. Its reply is data,
 * never authority to call Home. A review is local to this app, short lived and consumed even on a lost answer. */
import { canonicalJson, HomeProposal, type HomeTopic, sha256Hex, type ThreadView } from '@whombat/core';
import { controlValueFits } from '@whombat/home-api';
import type { RuleDraft } from '@whombat/home-api/v2';
import { newControlRequest } from '../homeBox/control';
import { formatHomeReading } from '../homeBox/format';
import { homeEditorChoices, homeNewRuleForm, homeRuleInput } from '../homeBox/ruleForm';
import type { HaWhombatSource } from '../homeBox/v2/whombat';
import { createClient } from '../http/client';
import type { ApplianceSession } from '../session/types';
import type { HomeConnection } from './connection';
import {
  checkHomeQuestion as check,
  currentHome,
  type HomeIdentity,
  type HomeSnapshot,
  type HomeTarget,
  homeQuestionText,
  homeQuestionWords,
  homeTarget,
  safeHomeQuestion,
  sameHome,
} from './homeSnapshot';
import { fillWords } from './words';

export * from './moveQuestion';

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

export const HOME_REVIEW_MS = 10 * 60_000;
interface Grant {
  who: HomeIdentity;
  chat: Chat;
  root: string;
  textHash: string;
  topic: 'control' | 'rule';
  target: HomeTarget;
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

async function liveTarget(connection: HomeConnection, who: HomeIdentity, target: HomeTarget) {
  const session = sameHome(connection, who);
  const page = await session.call('device', { device: target.device });
  const values = page.values.filter((v) => v.id === target.id);
  const value = values[0];
  check(values.length === 1 && value && page.device.id === target.device);
  const current = homeTarget(page, value);
  check(current && current.signature === target.signature && current.word === target.word);
  const overview = await session.call('overview', {});
  check(
    overview.pause?.paused === false &&
      overview.mode === 'switching' &&
      sameHome(connection, who) === session,
  );
  return { session, page, current };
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
}
export class HomeDeliveryUnknown extends Error {}

export async function askFromHome(share: HomeShare, active: () => boolean) {
  const made = Date.now();
  const { connection, who, destination, topic, question, snapshot, target, extra, locale } = share;
  const text = homeQuestionText(topic, question, snapshot, extra, target, locale);
  check(text && fresh(share.made));
  const [{ client, chat }, session] = await Promise.all([
    homePrivateChat(destination.session),
    currentHome(connection, who),
  ]);
  check(canonicalJson(chat) === canonicalJson(destination.chat));
  if (topic === 'rule' || topic === 'control') {
    check(target && (await liveTarget(connection, who, target)).session === session);
  }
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
  if ((topic === 'rule' || topic === 'control') && target && active() && fresh(made)) {
    forgetExpired();
    const key = keyOf(chat.key, message.id);
    check(!grants.has(key));
    if (grants.size >= 16) grants.delete([...grants.keys()][0] as string);
    grants.set(key, {
      root: message.id,
      textHash: sha256Hex(text),
      who,
      chat,
      topic,
      target,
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
      reply.card.homeProposal?.kind === g.topic,
  );
  const proposal = HomeProposal.parse(reply.card.homeProposal);
  check(
    controlValueFits(g.target.range, proposal.value) &&
      (proposal.kind !== 'rule' || safeHomeQuestion(proposal.name)),
  );
  return { id: reply.id, proposal };
}

export interface HomeOffer {
  box: string;
  key: string;
  reply: string;
  until: number;
  proposal: HomeProposal;
}
export function homeOffer(session: ApplianceSession, thread: HomeThread): HomeOffer | null {
  forgetExpired();
  try {
    const key = keyOf(sessionKey(session), thread.root.id);
    const g = grants.get(key);
    if (!g) return null;
    const { id, proposal } = proposalIn(g, thread);
    return { box: g.who.box, key, reply: id, until: g.made + HOME_REVIEW_MS, proposal };
  } catch {
    return null;
  }
}
export function dismissHomeOffer(offer: HomeOffer) {
  grants.delete(offer.key);
}

export type HomeOutcome = 'confirmed' | 'on_its_way' | 'saved' | 'uncertain' | 'changed';
export interface HomeReview {
  home: string;
  by: string;
  device: string;
  now: string;
  change: string;
  rule: string | null;
  says: string | null;
  confirmLabel: string;
  confirm(): Promise<HomeOutcome>;
}

/** Take the grant before any await. The explicit Review tap may ask Home for a draft. Only a second tap
 * on the exact action calls control or saves the particular draft Home described. */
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
  const { who, chat, root, target, made } = grant;
  const { proposal } = offer;
  const verify = async () => {
    check(active() && fresh(made) && chat.key === sessionKey(session));
    const { client, chat: current } = await homePrivateChat(session);
    check(canonicalJson(current) === canonicalJson(chat));
    const [thread, home] = await Promise.all([
      client.messages.thread({ params: { burrow: chat.burrow, messageId: root }, query: { limit: 1 } }),
      currentHome(connection, who),
    ]);
    const latest = proposalIn(grant, thread);
    check(latest.id === offer.reply && canonicalJson(latest.proposal) === canonicalJson(proposal));
    const live = await liveTarget(connection, who, target);
    check(
      live.session === home &&
        controlValueFits(live.current.range, proposal.value) &&
        active() &&
        fresh(made) &&
        chat.key === sessionKey(session),
    );
    return live;
  };
  const live = await verify();
  const w = homeQuestionWords(locale);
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
    now: target.details,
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
      } catch {
        return sent ? 'uncertain' : 'changed';
      }
    },
  };
}
