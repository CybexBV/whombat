/**
 * The assistant going through To do with Mara in fixture mode (Whombat finance.md, “The assistant”), behind
 * `localStorage['whombat:fixture-finance-assistant'] = '1'`: a thread in her Chat that starts with the words *Ask
 * {assistant} to help* sends, Neo's questions, her answers, and the reply that says in a line what was saved and asks
 * the next few things. Her message is her word, so nothing asks her to confirm. Made-up names and amounts.
 */
import type { Message } from '@whombat/core';
import { mara } from '@whombat/fixtures';
import { WHOMBAT_ID } from './oneFixtures';

export const FINANCE_ASSISTANT_FIXTURE_KEY = 'whombat:fixture-finance-assistant';
export const FINANCE_ASSISTANT_THREAD = 'msg_chat-finance-todo';

/** Whether the thread is in Chat: the option, else the switch. */
export function financeAssistantSeeded(option?: boolean): boolean {
  if (option !== undefined) return option;
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(FINANCE_ASSISTANT_FIXTURE_KEY) === '1';
  } catch {
    return false;
  }
}

type MakeMessage = (over: Partial<Message> & Pick<Message, 'id' | 'authorId' | 'createdAt'>) => Message;

export function financeAssistantWorld({
  at,
  message,
}: {
  at: (day: number, hhmm: string) => string;
  message: MakeMessage;
}): Message[] {
  const person = mara.id as Message['authorId'];
  const bot = WHOMBAT_ID as Message['authorId'];
  const root = FINANCE_ASSISTANT_THREAD as Message['id'];
  const reply = (
    n: number,
    authorId: Message['authorId'],
    hhmm: string,
    text: string,
    suggestions?: string[],
  ) =>
    message({
      id: `${FINANCE_ASSISTANT_THREAD}-${n}` as Message['id'],
      authorId,
      createdAt: at(0, hhmm),
      threadRootId: root,
      text,
      ...(suggestions ? { suggestions } : {}),
    });
  return [
    message({
      id: root,
      authorId: person,
      createdAt: at(0, '10:12'),
      text: 'Can you go through my To do in Finance with me? Ask me about a few things at a time.',
    }),
    reply(
      1,
      bot,
      '10:12',
      'Sure, 21 things wait. First the payments:\n\n1. What are the 5 monthly payments to Example Hosting B.V.?\n2. Are the 3 payments from M. Okafor your own money going into Example Trading?',
      ['1 accountant, 2 yes', 'Let me answer each'],
    ),
    reply(2, person, '10:15', 'Let the accountant look at Example Hosting. The 3 are mine.'),
    reply(
      3,
      bot,
      '10:16',
      'Saved: Example Hosting is for your accountant, and M. Okafor’s payments are your own money.\n\nNext, two suppliers:\n\n1. Is Voorbeeld Telecom B.V. your phone and internet?\n2. Is the printer’s invoice from Drukkerij Voorbeeld for Example Trading?',
      ['Yes to both', 'Let me answer each'],
    ),
  ];
}
