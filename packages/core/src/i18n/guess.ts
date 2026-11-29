/**
 * Which language a person wrote in, English or Dutch, from the small words every sentence has (docs/decisions/
 * dusty-replies.md). Pure and dependency-free like the rest of `@whombat/core/i18n`. Words both languages use
 * (“is”, “we”, “in”, “was”, “of”, “die”, “want”, “even”, “me”) count for neither. A hyphenated word is one word:
 * “back-up” is Dutch, not “back” and “up”.
 */
import type { Language } from './locale.js';

const DUTCH = new Set(
  (
    'de het een en niet wordt worden geworden ik je jij jouw mijn bij van voor met op dat dit deze er ook maar als naar ' +
    'geen wel kan kun kunt zijn heb hebt heeft hebben werkt nog waarom wat waar wanneer hoe welke wie graag ' +
    'alsjeblieft bedankt dank dankjewel ja nee gaat staat moet moeten zou zal laat nu al weer toch maak doe doen ' +
    'hier daar omdat dus mag wil wilt willen zie kijk veel alles iets niets niks vandaag morgen gisteren goed klopt ' +
    'fijn uit aan om te tot zo hem haar ze zij mij ons onze jullie misschien eigenlijk dan hun zich gedaan nieuwe ' +
    'back-up mislukt gelukt lukt draait'
  ).split(' '),
);
const ENGLISH = new Set(
  (
    'the a an and not it i you your my at for with on that this these those there here also but if to can be have ' +
    'has does do did don doesn isn didn won what why how when where which who please thanks thank yes no are will ' +
    'would should could they them their from about just too still then again any some get got make show check see ' +
    'know think need let us our been were into than same today tomorrow yesterday good right go going one so or ' +
    'all up down out off new running working broken wrong done fixed'
  ).split(' '),
);

/**
 * Words that say the language on their own in a short message, when nothing of the other language is there:
 * question words and the function words a sentence can't do without (“Waarom crasht PostgreSQL telkens?”, “Why is
 * web-03 slow?”, “Is de NAS online?”). Like every marker, “de”, “er” and “dat” count only when no English word is
 * there (“Is de server down?” stays unknown). Words that are also names, tech words or the other language's short forms
 * (“Dan”, “de-dupe”, “do” for Thursday in “Afspraak do 14:00”) are left out.
 */
const DUTCH_MARKERS = new Set(
  (
    'waarom wat waar wanneer hoe welke wie kun kunt kan zou zal moet mag wil wilt het een niet ik jij je mijn jouw ' +
    'nog ook wel graag alsjeblieft bedankt dankjewel heb hebt heeft gaat staat werkt klopt alles iets niets niks ' +
    'gedaan mislukt gelukt lukt draait de er dat'
  ).split(' '),
);
const ENGLISH_MARKERS = new Set(
  (
    'why what where when how which who can could would should will the you your my please thanks does did ' +
    'doesn don isn are have has up down running working broken wrong'
  ).split(' '),
);
/**
 * English words that say the language only in a question (“Is it done?”, “Is it ok?”, “Any news?”): a tapped quick
 * reply such as “Change it” or “Mark done” is the button's words, not the person's language.
 */
const ENGLISH_QUESTION_MARKERS = new Set(['it', 'done', 'fixed', 'any']);

/** Addresses, code and mentions say nothing about the language around them. */
const NOT_WORDS = /```[\s\S]*?```|`[^`\n]*`|\bhttps?:\/\/\S+|\bwww\.\S+|\S+@\S+\.\S+|@\S+/g;

type Scan = { en: number; nl: number; words: number; enMarker: boolean; nlMarker: boolean };

function scan(text: string): Scan {
  const out: Scan = { en: 0, nl: 0, words: 0, enMarker: false, nlMarker: false };
  const words = text.replace(NOT_WORDS, ' ');
  const question = words.trimEnd().endsWith('?');
  for (const [word] of words.toLowerCase().matchAll(/\p{L}+(?:-\p{L}+)*/gu)) {
    out.words++;
    if (DUTCH.has(word)) out.nl++;
    if (ENGLISH.has(word)) out.en++;
    if (DUTCH_MARKERS.has(word)) out.nlMarker = true;
    if (ENGLISH_MARKERS.has(word) || (question && ENGLISH_QUESTION_MARKERS.has(word))) out.enMarker = true;
  }
  return out;
}

/** How many of a text's words are Dutch and how many English. */
export function languageScores(text: string): { en: number; nl: number } {
  const { en, nl } = scan(text);
  return { en, nl };
}

/**
 * The language a message is clearly in, or null when it is too short or too mixed to tell (“ok”, “ja”, an emoji, a
 * link, “Add to calendar”): at least two of its words, and at least twice as many as of the other language; or, in a
 * message of two words or more, one word that says the language on its own (“Waarom”, “Why”) and none of the other.
 */
export function messageLanguage(text: string): Language | null {
  const { en, nl, words, enMarker, nlMarker } = scan(text);
  if (nl >= 2 && nl >= 2 * en) return 'nl';
  if (en >= 2 && en >= 2 * nl) return 'en';
  if (words >= 2 && nlMarker && en === 0) return 'nl';
  if (words >= 2 && enMarker && nl === 0) return 'en';
  return null;
}

/**
 * The language a turn the person started answers in: their message's, else that of their earlier messages in the
 * thread (newest first) when one is clear, else their setting.
 */
export function replyLanguageFor(input: {
  message: string | null;
  earlier: readonly string[];
  setting: Language;
}): Language {
  for (const text of [input.message, ...input.earlier]) {
    const language = text ? messageLanguage(text) : null;
    if (language) return language;
  }
  return input.setting;
}
