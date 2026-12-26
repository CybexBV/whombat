/** The small vocabulary recognises whole quantities. Neither a prefix nor parseFloat can discard a qualifier. */
const numbers = new Map<string, number>();
for (const [digits, tens, dutch] of [
  [
    'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen',
    'twenty thirty forty fifty sixty seventy eighty ninety',
    false,
  ],
  [
    'nul een twee drie vier vijf zes zeven acht negen tien elf twaalf dertien veertien vijftien zestien zeventien achttien negentien',
    'twintig dertig veertig vijftig zestig zeventig tachtig negentig',
    true,
  ],
] as const) {
  const small = digits.split(' ');
  small.forEach((word, i) => {
    numbers.set(word, i);
  });
  tens.split(' ').forEach((word, i) => {
    const n = (i + 2) * 10;
    numbers.set(word, n);
    for (const [j, digit] of small.slice(1, 10).entries()) {
      numbers.set(dutch ? `${digit}en${word}` : `${word} ${digit}`, n + j + 1);
    }
  });
}
numbers.set('one hundred', 100);
numbers.set('a hundred', 100);
numbers.set('honderd', 100);

export function quantity(text: string): number | undefined {
  if (/^\d{1,4}(?:[.,]\d{1,2})?$/.test(text)) return Number(text.replace(',', '.'));
  const word = text.normalize('NFD').replace(/\p{M}/gu, '').replace(/-/g, ' ');
  const half = / (?:and a half|en een half|en half|point (?:five|5)|komma (?:vijf|5))$/.exec(word);
  const whole = half ? word.slice(0, half.index) : word;
  const number = /^\d{1,4}$/.test(whole) ? Number(whole) : numbers.get(whole);
  return number === undefined ? undefined : number + (half ? 0.5 : 0);
}

export function secondsOf(text: string): number | undefined {
  if (/^(?:half (?:an? hour|uur|uurtje)|een half uurtje|een half uur|een halfuur|halfuur)$/.test(text))
    return 1800;
  if (/^(?:a quarter of an hour|(?:een )?kwartier(?:tje)?)$/.test(text)) return 900;
  if (/^(?:an hour and a half|anderhalf uur)$/.test(text)) return 5400;
  const match = /^(.+) (min(?:utes?|uten)?|minuut|hours?|uur|uren|uurtje)$/.exec(text);
  if (!match?.[1]) return;
  const n = /^(?:an?|een)$/.test(match[1]) ? 1 : quantity(match[1]);
  if (n === undefined) return;
  const seconds = n * (match[2]?.startsWith('min') ? 60 : 3600);
  return Number.isInteger(seconds) && seconds >= 60 && seconds <= 86400 ? seconds : undefined;
}

export type VoiceSchedule = {
  days: 'weekdays' | 'weekends' | 'daily';
  at?: string;
  skipGuests: boolean;
};

export function timeOf(text: string): string | undefined {
  if (/^(?:sunrise|zonsopkomst)$/.test(text)) return 'sunrise';
  if (/^(?:sunset|zonsondergang)$/.test(text)) return 'sunset';
  const halfPast = text.startsWith('half past ');
  const halfNext = !halfPast && text.startsWith('half ');
  // Speech may render “seven thirty” as 7.30 or 7:30. Accept that punctuation only in a time slot.
  const plain = text.replace(/^half (?:past )?/, '').replace(/ (?:uur|u|o'clock)$/, '');
  const match = /^([a-zëé -]+?|\d{1,2})(?:[.:, ]([0-5]\d))?(?: ?(am|pm))?$/.exec(plain);
  if (!match?.[1] || ((halfPast || halfNext) && match[2])) return;
  let hour = quantity(match[1]);
  let minute = match[2];
  if (hour === undefined && !minute && !halfPast && !halfNext) {
    const spoken = /^([a-zëé-]+) (?:uur )?(.+)$/.exec(match[1]);
    if (!spoken?.[1] || !spoken[2]) return;
    hour = quantity(spoken[1]);
    const minutes = quantity(spoken[2]);
    if (!Number.isInteger(minutes) || minutes === undefined || minutes < 10 || minutes > 59) return;
    minute = String(minutes);
  }
  if (hour === undefined || !Number.isInteger(hour) || hour > 23) return;
  if (match[3]) {
    if (hour < 1 || hour > 12) return;
    hour = (hour % 12) + (match[3] === 'pm' ? 12 : 0);
  }
  if (halfNext) hour = (hour + 23) % 24;
  return `${String(hour).padStart(2, '0')}:${minute ?? (halfPast || halfNext ? '30' : '00')}`;
}

const guests =
  /(?:,? )?(?:except when (?:we have guests|guests are here)|unless (?:we have guests|guests are here)|(?:behalve als|tenzij) (?:we gasten hebben|er gasten zijn))$/;
const repeat =
  /(?:^| )(every weekday|every workday|on weekdays|weekdays|every weekend|on weekends|every day|daily|elke werkdag|iedere werkdag|op werkdagen|doordeweeks|elk weekend|in het weekend|elke dag|iedere dag|dagelijks)(?= |,|$)/;
const start =
  /^(?:(?:create|make|add)(?: me)? a routine(?: (?:to|that|for))?|maak (?:een )?routine(?: aan)?(?: (?:om|voor))?)[ ,]+/;
const same =
  /^(?:do (?:that|this|the same)|repeat (?:it|that)|doe (?:dat|dit|hetzelfde)|herhaal (?:dit|dat))(?= |$)/;
const trim = (s: string) => s.replace(/^[ ,]+|[ ,]+$/g, '').replace(/ +/g, ' ');

/** A recurring time needs an explicit routine or recurrence. “At 7” alone must never turn into a daily action. */
export function scheduleOf(text: string, last?: VoiceSchedule) {
  const skipGuests = guests.test(text);
  let rest = trim(text.replace(guests, ''));
  const explicit = start.test(rest);
  const follow = same.test(rest);
  rest = trim(rest.replace(start, '').replace(same, ''));
  const days = repeat.exec(rest);
  if (days) rest = trim(`${rest.slice(0, days.index)} ${rest.slice(days.index + days[0].length)}`);
  const when = days?.[1];
  const schedule: VoiceSchedule = {
    days: !when
      ? (last?.days ?? 'daily')
      : /weekend/.test(when)
        ? 'weekends'
        : /weekday|workday|werkdag|doordeweeks/.test(when)
          ? 'weekdays'
          : 'daily',
    skipGuests: skipGuests || !!last?.skipGuests,
    at: last?.at,
  };
  if (!explicit && !days && !last && !skipGuests) return;
  const bare = timeOf(rest);
  if (bare && (days || last || explicit)) return { schedule: { ...schedule, at: bare }, rest: '' };
  // Only strip a time we fully recognise. This leaves an unsupported condition in the sentence, which then fails.
  const before =
    /^(?:at|om|bij) (.+?) (?:,? ?)((?:please |graag )?(?:turn|switch|set|dim|open|close|lower|raise|zet|doe|sluit|schakel|maak) .+)$/.exec(
      rest.replace(/, /g, ' '),
    );
  const after = /^(?:(.+) )?(?:at|om|bij) (.+)$/.exec(rest);
  const time = before?.[1] ?? after?.[2];
  if (time) {
    const at = timeOf(time);
    if (!at) return;
    schedule.at = at;
    rest = trim(before?.[2] ?? after?.[1] ?? '');
  }
  if (!days && !explicit && !last) return;
  if (follow && rest) return;
  if (last && !days && !explicit && !skipGuests && !time) return;
  return { schedule, rest };
}
