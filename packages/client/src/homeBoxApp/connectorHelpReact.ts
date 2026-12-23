/**
 * Help on a connector's page, for the web and the phone: Home's own answers and the person's assistant in one conversation
 * that never leaves the page.
 *
 *   const help = useConnectorHelp({ connection, homeName, sources, agent, page: { step: 'find', answers, … }, locale });
 *   help.answers.map((a) => <button onClick={a.ask}>{a.q}</button>)       // Home's own: there at once
 *   help.log.map((said) => <p>{said.text || said.status}</p>)             // what was said, oldest first
 *   help.assistant.is === 'ready' && <Composer value={help.question} onChange={help.write} onSend={help.send} />
 *
 * Without a Whombat that can help (`assistant.is` `none`) the hook is only Home's own answers: draw no field and no
 * button for it, and `assistant.text` where there is one. On a phone's Home app that is always so: it holds no session with a
 * Whombat, so it passes no `sources` and `agent: null`.
 */
import { useEffect, useRef, useState } from 'react';
import { whombatSpeaksBring } from '../homeBox/v2/whombat';
import { homeAskGate } from './agentDiscovery';
import type { HomeConnection } from './connection';
import {
  type ConnectorHelpPage,
  connectorHelpWords,
  createConnectorHelp,
  type HelpSaid,
  helpGoesAlong,
  helpQuestionProblem,
  helpsOnPage,
} from './connectorHelp';
import { helpWords } from './helpQuestion';
import { type HomeChatSource, type HomeDestination, homeDestinations } from './homeQuestion';
import { type HomeAskAgent, homeAskGateWords } from './homeQuestionReact';
import { homeMayAsk } from './homeSnapshot';
import { useHomeConnectionState } from './reactBase';
import { fillWords } from './words';

export interface ConnectorHelpProps<A = unknown> {
  connection: HomeConnection;
  homeName: string;
  /** The person's Whombats with the app's session to each; none on a phone's Home app. */
  sources: readonly HomeChatSource[];
  /** The person's choice of assistant for this home (`useHomeAgentLink`); null where the app has none. */
  agent: HomeAskAgent | null;
  page: ConnectorHelpPage<A>;
  locale?: string | null;
}

/** What the page can offer beside Home's own answers. */
export type HelpAssistant =
  | { is: 'ready'; name: string; ask: string }
  /** More than one Whombat of theirs could answer. */
  | {
      is: 'choose';
      ask: string;
      choices: readonly { id: string; name: string; picked: boolean; pick: () => void }[];
    }
  | { is: 'waiting'; text: string }
  /** `text` is null where there is nothing for the person to do: they have none, or switched it off. */
  | {
      is: 'none';
      why: 'none' | 'member' | 'off' | 'offline' | 'older' | 'away' | 'changed' | 'right';
      text: string | null;
    };

export interface HelpLine<A = unknown> {
  id: string;
  by: HelpSaid['by'];
  /** “You”, “Home”, or the assistant's name. */
  who: string;
  text: string;
  /** What to show under or in place of the words: “Dusty is writing…”, or why no answer came. */
  status: string | null;
  tone: 'plain' | 'busy' | 'bad';
  /** With one of Home's own answers: the page's own. */
  action?: A | undefined;
  /** For an “Open in Chat” link: the thread on that Whombat. */
  chat: { device: string; href: string } | null;
  /** Asks the same again, where that may help. */
  again: (() => void) | null;
}

export function useConnectorHelp<A = unknown>(props: ConnectorHelpProps<A>) {
  const { connection, page, locale, agent, sources } = props;
  const w = connectorHelpWords(locale);
  const now = useRef(props);
  now.current = props;
  const [, redraw] = useState(0);
  const { familyId } = page;
  const make = () =>
    createConnectorHelp<A>({
      connection,
      locale: () => now.current.locale,
      onState: () => redraw((n) => n + 1),
    });
  const [talk, setTalk] = useState(make);
  const closed = useRef(false);
  const [question, write] = useState('');
  const [isOpen, open] = useState(false);
  // One conversation for a visit to this connector. Another connector's page starts anew; StrictMode mounts twice.
  // biome-ignore lint/correctness/useExhaustiveDependencies: made again only for another home or connector
  useEffect(() => {
    let mine = talk;
    if (closed.current) {
      mine = make();
      closed.current = false;
      setTalk(mine);
      write('');
      open(false);
    }
    return () => {
      closed.current = true;
      mine.close();
    };
  }, [connection, familyId]);

  /* Who can be asked */

  const state = useHomeConnectionState(connection);
  const gate = homeAskGate(agent?.resolved ?? null);
  const resolved = agent?.resolved ?? null;
  const pin = resolved && 'pin' in resolved ? resolved.pin : null;
  const own = sources.filter((s) => s.owner);
  const openNow = own.filter((s) => s.session?.state().status === 'open');
  const able = openNow.filter((s) => {
    const at = s.session?.state();
    return at?.status === 'open' && whombatSpeaksBring(at.info.protocol);
  });
  const [picked, pick] = useState<string | null>(null);
  const names = { assistant: pin?.assistantName ?? pin?.name ?? '', name: pin?.name ?? '' };
  const none = (why: Extract<HelpAssistant, { is: 'none' }>['why'], text: string | null = null) =>
    ({ is: 'none', why, text: text && fillWords(text, names) }) as const;
  const assistant = ((): HelpAssistant => {
    if (!agent || !own.length) return none('none');
    if (state.phase !== 'open') return none('offline');
    if (!homeMayAsk(state.you.role)) return none('member');
    if (gate.hidden) return none('off');
    if (gate.blocked === 'waiting') return { is: 'waiting', text: w.none.waiting };
    if (gate.blocked === 'changed' || gate.blocked === 'missing') return none('changed', w.none.changed);
    if (gate.blocked) return none('away', w.none.away);
    if (!gate.topics(['connector']).length) return none('right', w.none.right);
    if (resolved?.kind === 'ready') {
      if (!helpsOnPage(resolved.destination)) return none('older', w.none.older);
      return { is: 'ready', name: names.assistant, ask: fillWords(w.ask, names) };
    }
    if (!able.length)
      return openNow.length
        ? { is: 'none', why: 'older', text: null }
        : { is: 'none', why: 'away', text: null };
    const [only] = able;
    if (able.length === 1 && only) return { is: 'ready', name: only.name, ask: w.askWhich };
    return {
      is: 'choose',
      ask: w.askWhich,
      choices: able.map((s) => ({
        id: s.device,
        name: s.name,
        picked: s.device === picked,
        pick: () => pick(s.device),
      })),
    };
  })();

  /** Where a question goes now: the chosen one as it was just read, or the one the person picked. Never another. */
  async function destination(): Promise<{ to: HomeDestination; name: string } | null> {
    if (resolved?.kind === 'ready')
      return { to: resolved.destination, name: names.assistant || resolved.destination.name };
    const source = able.length === 1 ? able[0] : able.find((s) => s.device === picked);
    const [to] = source ? await homeDestinations([source]) : [];
    return to && helpsOnPage(to) ? { to, name: to.chat.name } : null;
  }

  /* Asking */

  const [resolving, resolve] = useState(false);
  const [lost, lose] = useState(false);
  const problem = helpQuestionProblem(question);
  const busy = talk.sending() || resolving;
  const holds = talk.holds(page.step);
  /** From the press itself, as a second one can come before the page is drawn again. */
  const going = useRef(false);
  const askable = assistant.is === 'ready' || (assistant.is === 'choose' && picked !== null);
  async function send(words: string) {
    if (going.current || busy || holds || !askable || !agent) return;
    if (!helpWords(words) || helpQuestionProblem(words)) return;
    going.current = true;
    try {
      open(true);
      resolve(true);
      lose(false);
      const found = await destination().catch(() => null);
      resolve(false);
      if (!found) return lose(true);
      // The words go from the field to the conversation. When nothing went they are still there, with “Ask again”.
      write((typed) => (typed === words ? '' : typed));
      await talk.ask(now.current.page, words, {
        destination: found.to,
        name: found.name,
        homeName: now.current.homeName,
        consent: { local: agent.local },
      });
    } finally {
      going.current = false;
    }
  }

  const gateWords = homeAskGateWords(locale).refused;
  const lines = talk.log().map((s): HelpLine<A> => {
    if (s.by === 'person')
      return {
        id: s.id,
        by: s.by,
        who: w.you,
        text: s.text,
        status: null,
        tone: 'plain',
        chat: null,
        again: null,
      };
    if (s.by === 'home')
      return {
        id: s.id,
        by: s.by,
        who: w.home,
        text: s.text,
        status: null,
        tone: 'plain',
        chat: null,
        again: null,
        ...(s.action !== undefined && { action: s.action }),
      };
    const say = (text: string) => fillWords(text, { assistant: s.name, reason: s.reason }).trim();
    const waiting = s.away
      ? w.is.away
      : s.wait
        ? w.is[s.wait]
        : w.is[s.is === 'sending' ? 'sending' : 'writing'];
    const status =
      s.is === 'said'
        ? s.more
          ? w.is.more
          : null
        : s.is !== 'failed'
          ? waiting
          : s.refusal
            ? gateWords[s.refusal]
            : w.failed[s.failed ?? 'other'];
    return {
      id: s.id,
      by: s.by,
      who: s.name,
      text: s.text,
      status: status && say(status),
      // Waited for too long, it is no longer something to wait for.
      tone: s.is === 'failed' ? 'bad' : (s.is === 'said' && !s.more) || s.wait === 'late' ? 'plain' : 'busy',
      chat: s.chat,
      // Not where it may have arrived, or where the same words would only be declined again.
      again:
        s.is === 'failed' && !busy && !holds && s.failed !== 'unknown' && s.failed !== 'refused'
          ? () => void send(s.question)
          : null,
    };
  });

  /** Who is still answering, by the name on their line. */
  const awaitedBy = lines.findLast((l) => l.by === 'assistant')?.who;
  const name = assistant.is === 'ready' ? assistant.name : names.assistant || w.askWhich;
  return {
    w,
    // Before an assistant is chosen only the Whombat's name is known; who answered says their own.
    title: fillWords(assistant.is === 'ready' ? w.title : w.titleHome, { assistant: awaitedBy ?? name }),
    /** The panel beside the step. Closing it keeps the conversation; leaving the page ends it. */
    isOpen,
    open: () => open(true),
    close: () => open(false),
    /** Home's own questions at this step. */
    answers: page.answers.map((one) => ({
      q: one.q,
      ask: () => {
        open(true);
        talk.answer(one);
      },
    })),
    log: lines,
    assistant,
    /** The person's own question, kept here until it goes. */
    question,
    write,
    /** Why it can't go as it is, kindly; the words stay. */
    problem:
      problem === 'long'
        ? w.long
        : problem
          ? fillWords(w.safe[problem], { assistant: name })
          : lost
            ? fillWords(w.none.away, { name: names.name || name })
            : holds && helpWords(question)
              ? fillWords(w.holds, { assistant: awaitedBy ?? name })
              : null,
    canSend: askable && !busy && !holds && !problem && !!helpWords(question),
    busy,
    send: () => void send(question),
    /** What the assistant gets: `line` before the first question of a visit, `exact` for whoever opens it. */
    gets: {
      line: talk.asked() ? null : fillWords(w.gets.line, { assistant: name }),
      exact: () => helpGoesAlong(page, question || w.gets.none, w, locale),
    },
  };
}
export type ConnectorHelpHook<A = unknown> = ReturnType<typeof useConnectorHelp<A>>;
