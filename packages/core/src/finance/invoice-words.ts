/**
 * What a supplier's invoices are for, from the words on them (Whombat finance.md, To do → Suppliers): when Whombat's
 * list of well-known suppliers doesn't know the supplier, the words of its invoices' lines (Dutch and English:
 * “abonnement”, “licentie”, “hosting”, “brandstof”, …) suggest a choice. A word counts once per choice however often it
 * is printed; the choice with the most words wins, and a tie suggests nothing. Only ever a suggestion. Pure.
 */
import type { SupplierChoiceKey } from '../domain/finance-supplier-choice.js';

/** The choices words can suggest: the plain ones (never *Private*: a word never says something isn't the business's). */
export type WordChoice = Exclude<SupplierChoiceKey, 'other' | 'for_accountant' | 'private'>;

/**
 * Per choice, the words that point to it: each a word or the start of one (`licenti` matches licentie and licenties),
 * compared on whole words of the line in lower case without accents. A phrase of several words matches them in a row.
 */
const WORDS: Readonly<Record<WordChoice, readonly string[]>> = {
  software: [
    'abonnement',
    'subscription',
    'licenti',
    'license',
    'licence',
    'software',
    'saas',
    'seat',
    'seats',
    'per gebruiker',
    'per user',
    'workspace',
    'microsoft 365',
    'office 365',
    'pro plan',
    'business plan',
    'team plan',
    'jaarlicentie',
    'app store',
  ],
  hosting: [
    'hosting',
    'webhosting',
    'server',
    'servers',
    'vps',
    'domein',
    'domain',
    'domeinnaam',
    'dns',
    'ssl',
    'certificaat',
    'dedicated',
    'colocation',
    'bandbreedte',
    'bandwidth',
    'cdn',
    'compute',
    'cloud server',
    'object storage',
  ],
  phone_internet: [
    'mobiel',
    'mobile',
    'telefoon',
    'telefonie',
    'telephone',
    'internet',
    'glasvezel',
    'fiber',
    'fibre',
    'simkaart',
    'sim only',
    'bellen',
    'databundel',
    'data bundle',
    'belminuten',
    'voip',
  ],
  energy: [
    'stroom',
    'elektriciteit',
    'electricity',
    'energie',
    'energy',
    'gaslevering',
    'aardgas',
    'netbeheer',
    'kwh',
    'drinkwater',
    'water levering',
    'stadsverwarming',
    'energiebelasting',
  ],
  office: [
    'kantoorartikelen',
    'kantoorbenodigdheden',
    'office supplies',
    'papier',
    'paper',
    'toner',
    'inktpatroon',
    'cartridge',
    'enveloppen',
    'envelopes',
    'nietmachine',
    'postzegel',
    'postzegels',
    'stamps',
    'verzendkosten',
    'verzending',
    'shipping',
  ],
  equipment: [
    'laptop',
    'notebook',
    'computer',
    'monitor',
    'beeldscherm',
    'macbook',
    'imac',
    'ipad',
    'tablet',
    'toetsenbord',
    'keyboard',
    'headset',
    'webcam',
    'docking',
    'smartphone',
  ],
  car: [
    'brandstof',
    'benzine',
    'diesel',
    'euro95',
    'euro 95',
    'fuel',
    'petrol',
    'tanken',
    'laadsessie',
    'laadpas',
    'laadpaal',
    'charging session',
    'parkeren',
    'parkeerkosten',
    'parking',
    'leaseauto',
    'autolease',
    'car lease',
    'apk',
    'autobanden',
    'tyres',
    'tires',
    'carwash',
    'wasstraat',
  ],
  travel: [
    'treinkaartje',
    'treinreis',
    'train ticket',
    'vlucht',
    'flight',
    'vliegticket',
    'boarding',
    'hotel',
    'overnachting',
    'overnachtingen',
    'accommodation',
    'taxi',
    'taxirit',
    'ov chipkaart',
    'reiskosten',
    'travel',
    'toeristenbelasting',
    'city tax',
  ],
  food: [
    'lunch',
    'diner',
    'dinner',
    'catering',
    'maaltijd',
    'maaltijden',
    'meal',
    'meals',
    'koffie',
    'coffee',
    'broodjes',
    'borrel',
    'drankjes',
    'drinks',
    'restaurant',
  ],
  marketing: [
    'advertentie',
    'advertenties',
    'adverteren',
    'advertising',
    'ads',
    'campagne',
    'campaign',
    'marketing',
    'drukwerk',
    'flyers',
    'visitekaartjes',
    'business cards',
    'sponsoring',
    'promotie',
    'seo',
    'nieuwsbrief',
    'newsletter',
  ],
  rent: [
    'huur',
    'kantoorhuur',
    'rent',
    'kantoorruimte',
    'office space',
    'werkplek',
    'werkplekken',
    'flexplek',
    'bedrijfsruimte',
    'servicekosten huur',
  ],
  training: [
    'cursus',
    'course',
    'training',
    'opleiding',
    'workshop',
    'congres',
    'conference',
    'seminar',
    'e learning',
    'webinar',
    'certificering',
    'certification',
    'examen',
    'studieboek',
    'vakboek',
  ],
  freelancers: [
    'uren',
    'hours',
    'uurtarief',
    'hourly rate',
    'freelance',
    'inhuur',
    'detachering',
    'gedetacheerd',
    'ontwikkeluren',
    'manuren',
  ],
  insurance: [
    'verzekering',
    'verzekeringen',
    'insurance',
    'premie',
    'polis',
    'policy',
    'aansprakelijkheid',
    'liability',
    'assurantiebelasting',
  ],
  accountant: [
    'accountant',
    'accountancy',
    'boekhouding',
    'bookkeeping',
    'jaarrekening',
    'jaarwerk',
    'aangifte',
    'belastingaangifte',
    'salarisadministratie',
    'loonadministratie',
    'notaris',
    'notariskosten',
    'juridisch advies',
    'legal advice',
  ],
  bank_costs: [
    'transactiekosten',
    'transaction fee',
    'transaction fees',
    'bankkosten',
    'kosten betalingsverkeer',
    'pinkosten',
    'card fees',
    'processing fee',
    'processing fees',
    'betaalkosten',
    'ideal kosten',
  ],
};

/** A line's text as its words: lower case, accents gone, anything that isn't a letter or digit a space. */
function wordsOf(text: string): string[] {
  return text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

/** Where `listed` (one or more words, the last may be a start) is in `words` in a row: the words as printed, else null. */
function findWords(words: readonly string[], listed: readonly string[]): string | null {
  const last = listed.length - 1;
  for (let i = 0; i + last < words.length; i++) {
    let ok = true;
    for (let j = 0; j <= last && ok; j++) {
      const w = words[i + j] as string;
      const want = listed[j] as string;
      // A listed word of five letters or more may be the start of a longer one (licenti → licenties); a short one is
      // the whole word (`ads` isn't `adsl`, `uren` isn't `urenregistratie`… but is `uren` itself).
      ok = j === last && want.length >= 5 ? w.startsWith(want) : w === want;
    }
    if (ok) return words.slice(i, i + last + 1).join(' ');
  }
  return null;
}

const LISTED: readonly (readonly [WordChoice, readonly (readonly [string, readonly string[]])[]])[] = (
  Object.entries(WORDS) as [WordChoice, readonly string[]][]
).map(([choice, list]) => [choice, list.map((w) => [w, wordsOf(w)] as const)] as const);

/** What the words on a supplier's invoices suggest, and the word it rests on (as printed, lower case). */
export interface WordGuess {
  choice: WordChoice;
  word: string;
}

/**
 * The choice the words of a supplier's invoice lines suggest: each listed word counts once for its choice, wherever it
 * is printed; the choice with the most wins, a tie (or nothing) suggests nothing. `texts` are its lines' descriptions.
 */
export function invoiceWordsGuess(texts: readonly (string | null | undefined)[]): WordGuess | null {
  const lines = texts.flatMap((t) => (t ? [wordsOf(t)] : [])).filter((w) => w.length > 0);
  if (lines.length === 0) return null;
  const scored: { choice: WordChoice; hits: string[] }[] = [];
  for (const [choice, list] of LISTED) {
    const hits = list.flatMap(([, words]) => {
      for (const line of lines) {
        const found = findWords(line, words);
        if (found) return [found];
      }
      return [];
    });
    if (hits.length > 0) scored.push({ choice, hits });
  }
  scored.sort((a, b) => b.hits.length - a.hits.length);
  const [best, second] = scored;
  if (!best || (second && second.hits.length === best.hits.length)) return null;
  return { choice: best.choice, word: best.hits[0] as string };
}
