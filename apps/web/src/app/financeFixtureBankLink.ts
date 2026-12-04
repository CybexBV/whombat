/**
 * The bank link in fixture mode (Whombat finance.md, “The bank link”, session minor 62): one Ponto link for both
 * businesses' current accounts and a savings account that isn't in the books. Holding's account is in the books up to
 * its last settled day; Trading's is behind (its lines and the bank's balance don't add up) and its bank's consent ends
 * soon, so To do, the Bank tab and Settings → Finance each show the link's every state. The box is in the pilot and
 * can't tell whether its disk is encrypted. A link made here reads at once.
 *
 * i18n-ignore-file: the fixture world's own made-up accounts, like packages/fixtures.
 */
import type {
  FinanceBankLink,
  FinanceBankLinkAccount,
  FinanceBankLinks,
  FinanceTodoBankLink,
} from '@whombat/core';
import { addDays } from '@whombat/core/finance';
import type { World } from './financeFixtureWorld';

const DAY = 24 * 3_600_000;
const HOUR = 3_600_000;

/** The link's state in the fixture world: the links, beside the rest of the world. */
export interface FixtureBankLinks {
  links: FinanceBankLink[];
}

/** Settings' answer: the links, on a box in the pilot whose disk can't be told encrypted. */
export function fixtureLinksAnswer(state: FixtureBankLinks): FinanceBankLinks {
  return { links: state.links, diskEncrypted: null, pilot: true };
}

/** The seeded world's link; none in a new one. */
export function seedBankLinks(world: World, now: number, seeded: boolean): FixtureBankLinks {
  if (!seeded) return { links: [] };
  const day = (daysAgo: number) => new Date(now - daysAgo * DAY).toISOString().slice(0, 10);
  const at = (msAgo: number) => new Date(now - msAgo).toISOString();
  const bank = (id: string) => world.banks.find((b) => b.id === id);
  const holding = bank('fbk_fxholding');
  const trading = bank('fbk_fxtrading');
  const accounts: FinanceBankLinkAccount[] = [];
  if (holding)
    accounts.push({
      iban: holding.iban,
      name: 'Zakelijke rekening',
      subtype: 'checking',
      bankAccountId: holding.id,
      administrationId: holding.administrationId,
      status: 'current',
      behind: null,
      behindSince: null,
      consentEndsAt: new Date(now + 120 * DAY).toISOString(),
      consent: 'ok',
      through: day(5),
      from: null,
      fetchedAt: at(3 * HOUR),
    });
  if (trading)
    accounts.push({
      iban: trading.iban,
      name: 'Rabo Zakelijke Rekening',
      subtype: 'checking',
      bankAccountId: trading.id,
      administrationId: trading.administrationId,
      status: 'behind',
      behind: 'balance',
      behindSince: at(2 * DAY),
      consentEndsAt: new Date(now + 9 * DAY).toISOString(),
      consent: 'ending',
      through: day(8),
      from: null,
      fetchedAt: at(3 * HOUR),
    });
  accounts.push({
    iban: 'NL20INGB0001234567',
    name: 'Zakelijke spaarrekening',
    subtype: 'savings',
    bankAccountId: null,
    administrationId: null,
    status: 'not_in_books',
    behind: null,
    behindSince: null,
    consentEndsAt: new Date(now + 120 * DAY).toISOString(),
    consent: 'ok',
    through: null,
    from: null,
    fetchedAt: at(3 * HOUR),
  });
  return {
    links: [
      {
        id: 'fbl_fxponto',
        provider: 'ponto',
        clientIdEnd: '7f3a',
        createdAt: at(40 * DAY),
        lastReadAt: at(2 * HOUR),
        nextReadAt: new Date(now + 4 * HOUR).toISOString(),
        problem: null,
        problemSince: null,
        accounts,
        lastStored: { at: at(2 * HOUR), statements: 1, lines: 4 },
      },
    ],
  };
}

/** A link made or given a new secret: it reads at once, and every business's bank account is in the books up to then. */
export function fixtureSaveLink(
  world: World,
  state: FixtureBankLinks,
  body: { clientId: string; linkId?: string },
  now: number,
): FinanceBankLink {
  const kept = state.links.find((l) => l.id === body.linkId);
  const at = new Date(now).toISOString();
  const link: FinanceBankLink = {
    id: kept?.id ?? `fbl_fx${world.next++}`,
    provider: 'ponto',
    clientIdEnd: body.clientId.slice(-4),
    createdAt: kept?.createdAt ?? at,
    lastReadAt: at,
    nextReadAt: new Date(now + 4 * HOUR).toISOString(),
    problem: null,
    problemSince: null,
    accounts: world.banks.map((b) => ({
      iban: b.iban,
      name: b.name,
      subtype: 'checking',
      bankAccountId: b.id,
      administrationId: b.administrationId,
      status: 'current',
      behind: null,
      behindSince: null,
      consentEndsAt: new Date(now + 180 * DAY).toISOString(),
      consent: 'ok',
      through: addDays(at.slice(0, 10), -5),
      from: null,
      fetchedAt: at,
    })),
    lastStored: kept?.lastStored ?? null,
  };
  state.links = kept ? state.links.map((l) => (l.id === kept.id ? link : l)) : [...state.links, link];
  return link;
}

/** Takes an account Ponto no longer gives off its link; null when the link has no such account. */
export function fixtureForget(
  state: FixtureBankLinks,
  params: Record<string, string | undefined>,
): FinanceBankLink | null {
  const link = state.links.find((l) => l.id === params.linkId);
  const gone = link?.accounts.find((a) => a.bankAccountId === params.bankAccountId && a.behind === 'gone');
  if (!link || !gone) return null;
  link.accounts = link.accounts.filter((a) => a !== gone);
  return link;
}

/**
 * To do's links that need the owner, for one business or all, as the box gives them: Ponto not answering only after a
 * day, an ended consent without a date when the bank ended it before the date Ponto expected.
 */
export function fixtureTodoLinks(
  state: FixtureBankLinks,
  adminId: string | null,
  now = Date.now(),
): FinanceTodoBankLink[] {
  return state.links.flatMap((link): FinanceTodoBankLink[] => {
    const inBooks = link.accounts.filter(
      (a) => a.bankAccountId && a.administrationId && (!adminId || a.administrationId === adminId),
    );
    const ending = inBooks.filter((a) => a.consent === 'ending' || a.consent === 'ended');
    const behind = inBooks.filter((a) => a.status === 'behind' && a.behind !== 'consent');
    const longDown = link.problemSince !== null && now - Date.parse(link.problemSince) > DAY;
    const passing = link.problem === 'unavailable' || link.problem === 'failed';
    const problem = passing && !longDown ? null : link.problem;
    if (inBooks.length === 0 || (!problem && ending.length === 0 && behind.length === 0)) return [];
    const ended = ending.filter((a) => a.consent === 'ended');
    const dateless = ended.some((a) => !a.consentEndsAt || Date.parse(a.consentEndsAt) > now);
    return [
      {
        linkId: link.id,
        provider: link.provider,
        administrationIds: [...new Set(inBooks.map((a) => a.administrationId as string))],
        problem,
        problemSince: problem ? link.problemSince : null,
        consent: ending.length === 0 ? null : ended.length > 0 ? 'ended' : 'ending',
        consentEndsAt: dateless
          ? null
          : ((ended.length > 0 ? ended : ending)
              .map((a) => a.consentEndsAt)
              .filter((d): d is string => d !== null)
              .sort()[0] ?? null),
        behind: behind.map((a) => ({
          bankAccountId: a.bankAccountId as string,
          administrationId: a.administrationId as string,
          iban: a.iban as string,
          name: a.name,
          behind: a.behind ?? 'balance',
          through: a.through,
        })),
      },
    ];
  });
}
