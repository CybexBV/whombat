/**
 * The assistant going through To do with Mara in fixture mode (Whombat finance.md, “The assistant”), behind
 * `localStorage['whombat:fixture-finance-assistant'] = '1'`: a thread in her Chat
 * that starts with the words *Ask {assistant} to help* sends, Neo's question, her answers, and the one card that carries
 * fourteen of them, with its lines as the box writes them (grouped by answer with counts and totals, each item of a
 * group once, in its group's line, as each document of a group's answer; the card covers two businesses, so each
 * payment's and receipt's line names whose books it changes). Yes and No change the card as the box does. Made-up names and amounts.
 *
 * i18n-ignore-file: the box's own words for the card, as the server writes them in English.
 */
import { type Approval, formatEuro, type Message, type MessageCard } from '@whombat/core';
import { deployApproval, mara } from '@whombat/fixtures';
import { ASSISTANT_NAME, WHOMBAT_ID } from './oneFixtures';

export const FINANCE_ASSISTANT_FIXTURE_KEY = 'whombat:fixture-finance-assistant';
export const FINANCE_ASSISTANT_THREAD = 'msg_chat-finance-todo';
export const FINANCE_ANSWERS_APPROVAL = 903;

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

export interface FinanceAssistantFixture {
  messages: Message[];
  /** The message with the card as it is now. */
  fresh(m: Message): Message;
  /** `GET /approvals/903` and its decide. */
  handle(req: Request, rest: string): Promise<Response | null>;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

export function financeAssistantWorld({
  made,
  at,
  message,
  now,
}: {
  made: number;
  at: (day: number, hhmm: string) => string;
  message: MakeMessage;
  now: () => number;
}): FinanceAssistantFixture {
  const person = mara.id as Message['authorId'];
  const bot = WHOMBAT_ID as Message['authorId'];
  const day = (daysBack: number) =>
    new Date(made - daysBack * 86_400_000).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    });
  const item = (party: string, daysBack: number, cents: number, answer: string) =>
    `${party} · ${day(daysBack)} · ${formatEuro(cents)} → ${answer}`;
  // A group's items in its own line, each once: a payment by its day and amount, a receipt with its shop too.
  const parts = (backs: number[], cents: number) =>
    backs.map((back) => `${day(back)} · ${formatEuro(cents)}`).join('; ');
  const accountant = 'to sort out with your accountant';
  const mine = 'money between you and Example Trading';
  const own = 'paid with your own money';
  // Two businesses on one card: a payment's and a receipt's line says whose books it changes.
  const trading = (line: string) => `Example Trading: ${line}`;
  const whatHappens = [
    trading(
      `5 payments to Example Hosting B.V. → ${accountant} · ${formatEuro(5 * 12_100)}: ${parts([153, 123, 92, 62, 31], 12_100)}`,
    ),
    trading(
      `3 payments from M. Okafor → ${mine} · ${formatEuro(3 * 150_000)}: ${parts([96, 65, 35], 150_000)}`,
    ),
    'Invoices from Voorbeeld Telecom B.V. in Example Trading → Phone and internet',
    // A group's answer names each document it takes, with its supplier: the group is named after whom they're addressed to.
    `3 documents addressed to Voorbeeld Holding B.V. → Voorbeeld Holding: ${[
      ['Voorbeeld Advies B.V.', 40, 60_500],
      ['Voorbeeld Lease B.V.', 27, 41_382],
      ['Voorbeeld Verzekeringen', 18, 12_950],
    ]
      .map(([party, back, cents]) => `${party} · ${day(back as number)} · ${formatEuro(cents as number)}`)
      .join('; ')}`,
    trading(
      `2 receipts → ${own} · ${formatEuro(1_240 + 3_540)}: Bakkerij Voorbeeld · ${day(8)} · ${formatEuro(1_240)}; Voorbeeld Bouwmarkt · ${day(4)} · ${formatEuro(3_540)}`,
    ),
    'Example Trading: bank statements of Savings account → ask again in four weeks',
    item('Drukkerij Voorbeeld', 22, 8_950, 'Example Trading'),
  ];
  let approval: Approval = {
    ...deployApproval(),
    id: 'apr_finance-answers' as Approval['id'],
    number: FINANCE_ANSWERS_APPROVAL,
    requesterId: WHOMBAT_ID as Approval['requesterId'],
    keyId: 'billing.write',
    action: {
      type: 'custom',
      params: {
        name: 'answer questions in Finance',
        keyId: 'billing.write',
        data: { finance: 'answers', facts: 'c'.repeat(64) },
      },
    },
    title: 'Answer 14 questions in Finance',
    question: 'Use these answers?',
    target: 'Finance',
    whatHappens,
    explainer: `${ASSISTANT_NAME} always asks before changing your books. Only your yes does this, exactly as shown. Each answer is used as your own tap would. One that changed since is left as it is.`,
    summary: '',
    conditions: [
      {
        id: 'person',
        kind: 'person_approves',
        label: 'A person says yes',
        met: false,
        approverIds: [mara.id],
      },
    ],
    createdAt: at(0, '10:16'),
  } as Approval;

  const root = FINANCE_ASSISTANT_THREAD as Message['id'];
  const reply = (n: number, authorId: Message['authorId'], hhmm: string, text: string, card?: MessageCard) =>
    message({
      id: `${FINANCE_ASSISTANT_THREAD}-${n}` as Message['id'],
      authorId,
      createdAt: at(0, hhmm),
      threadRootId: root,
      text,
      ...(card ? { card } : {}),
    });
  const messages = [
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
      'Sure, 21 things wait. First the payments: what are the 5 monthly payments to Example Hosting B.V., and are the 3 payments from M. Okafor your own money going into Example Trading?',
    ),
    reply(
      2,
      person,
      '10:15',
      'Not sure about Example Hosting, let the accountant look. The 3 are mine. The documents for Holding are Holding’s, the printer’s invoice is Trading’s, I paid the two receipts myself, Voorbeeld Telecom is our phone, and the savings account can wait.',
    ),
    reply(
      3,
      bot,
      '10:16',
      'I put your 14 answers on one card. Check them and say yes. To change one, say no and tell me which.',
      {
        kind: 'approval',
        approval,
      },
    ),
  ];

  return {
    messages,
    fresh: (m) =>
      m.card?.kind === 'approval' && m.card.approval.number === FINANCE_ANSWERS_APPROVAL
        ? { ...m, card: { kind: 'approval', approval } as MessageCard }
        : m,
    async handle(req, rest) {
      const decide = new RegExp(`^/approvals/${FINANCE_ANSWERS_APPROVAL}(/decide)?$`).exec(rest);
      if (!decide) return null;
      if (req.method === 'GET' && !decide[1]) return json({ approval, eventId: null });
      if (req.method !== 'POST' || !decide[1]) return null;
      const { decision } = (await req.json()) as { decision: 'approve' | 'decline' };
      approval = {
        ...approval,
        state: decision === 'approve' ? 'approved' : 'declined',
        decidedById: mara.id,
        decidedAt: new Date(now()).toISOString(),
      } as Approval;
      return json({ approval, eventId: null });
    },
  };
}
