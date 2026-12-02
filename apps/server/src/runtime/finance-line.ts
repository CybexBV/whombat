/**
 * What becomes of a Finance answer or card when something copies a message's words somewhere else (docs/decisions/finance.md):
 * its words stay in the owner's private Chat, and the copy carries one fixed line, “{agent} answered in Finance”, in the
 * owner's language. Its files are never copied (`financeFile` in `finance-mark.ts`). Used where words become something
 * else people or later steps read: an automation step's output, a run's question on its card. Whether a message is one
 * is read with its words (`financeMarked`), or, where they came from elsewhere, with a gone one counted (`financeOrGone`).
 */
import { assistantCalled } from '../home/assistant-name';
import { tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import type { Services } from '../services';

/** The line a copy carries instead of a Finance answer's or card's words: who answered, in Finance. */
export async function financeAnswerLine(
  services: Pick<Services, 'db'>,
  agentName: string | null,
): Promise<string> {
  const locale = await burrowLocale(services);
  return tServer(locale, 'finance.answer.notice', { agent: assistantCalled(agentName, true, locale) });
}
