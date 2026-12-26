import { quantity, scheduleOf, secondsOf, type VoiceSchedule } from './localVoiceSchedule';

export type VoiceAction =
  | { action: 'state'; power?: boolean }
  | { action: 'why' | 'temperature' | 'resume' | 'stop' }
  | { action: 'power'; value: boolean }
  | { action: 'setpoint' | 'brightness' | 'position' | 'percent'; value: number; relative?: boolean }
  | { action: 'extend'; seconds: number };

export interface VoiceRequest {
  /** A name or place to resolve against this turn's personal view. Empty means the previous selection. */
  subject: string;
  intent: VoiceAction;
  duration?: number | 'ask' | 'home';
  single?: boolean;
  schedule?: VoiceSchedule;
}

export type VoiceInput =
  | { kind: 'cancel' | 'activate' | 'spokenYes' }
  | { kind: 'pick'; index: number }
  | { kind: 'charger'; why: boolean; past: boolean; subject: string }
  | { kind: 'target'; request: VoiceRequest };

export function normal(s: string) {
  return s.normalize('NFC').trim().toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ');
}

export const subjectOf = (s: string) =>
  s
    .replace(/^(?:in |on |at |bij )?(?:the |de |het )?/, '')
    .replace(/^(?:it|het|them|this one|that one|die|deze|hem|ze|dat|dit|daar|there|those|them all)$/, '');

const negative =
  /\b(?:don'?t|never|not|isn'?t|no|without|niet|geen|nooit|zonder|behalve|maar|tenzij|except|unless|but|instead of|and|or|then|en|of|daarna|als|if|when)\b/;
export const risky =
  /\b(?:alarm|garagedoor|gate|door|(?:garage|voor|achter)?deur|poort|hek|lock|unlock|slot|ontgrendel|disarm|camera|valve|kraan|oven|kookplaat|gas|plug|socket|stopcontact|stekk(?:er|ers)|charger|laadpaal)\b/;
const correction = /^(?:no|actually|sorry|i meant|i mean|nee|toch|ik bedoel|liever)[ ,]+/;
const polite =
  /^(?:(?:hey |hi |ok |hé )?(?:whombat|home)[ ,]+)?(?:(?:can|could|would) you |(?:kan|kun|wil|zou) je |please |graag )?(?:please |even )?/;

function charging(text: string, previous: boolean): VoiceInput | null {
  if (
    /\b(?:phone|tablet|laptop|bike|telefoon|fiets|mobiel|home battery|thuisbatterij|thuisaccu)\b/.test(text)
  )
    return null;
  const follow =
    previous &&
    /^(?:why|why not|why did (?:it|you) stop|waarom|waarom niet|waarom (?:stopte (?:hij|die)|is (?:hij|die) gestopt)|when will it (?:start|charge)(?: again)?|wanneer (?:begint|laadt) (?:hij|die)(?: weer)?|is it charging|laadt (?:hij|die) (?:al|op))$/.test(
      text,
    );
  const past = /\b(?:stop(?:ped)?|gestopt|stopten?|onderbroken)\b/.test(text);
  if (
    follow ||
    /^(?:(?:why|when|how|what|is|has|did|waarom|wanneer|hoe|wat|laadt|wordt|staat) .*\b(?:charging|charged|charge|charger|laden|opladen|opgeladen|laadt|laadpaal|lader|laadbeurt|laadsessie)\b.*|laadt (?:de |mijn )?auto(?: al| op| nog| nu| weer)*|(?:car )?charger status|laadstatus)$/.test(
      text,
    )
  ) {
    return { kind: 'charger', past, why: /^(why|waarom)/.test(text), subject: '' };
  }
  return null;
}

function read(text: string): VoiceRequest | undefined {
  const past = /^(?:why did (?:you|home)|waarom (?:heb je|heeft home)) (.+)$/.exec(text);
  if (past?.[1]) {
    const action = command(past[1].replace(/ (aan|uit)ge(?:zet|daan|schakeld)$/, ' $1'));
    if (action) return { subject: action.subject, intent: { action: 'why' } };
  }
  const lights =
    /^(?:which|welke) (.+?) (?:(?:are|staan) )?(?:(?:still|nog) )?(on|off|aan|uit|aanstaan|uitstaan|branden)( in .+)?$/.exec(
      text,
    );
  if (lights?.[1] && lights[2])
    return {
      subject: subjectOf(lights[1] + (lights[3] ?? '')),
      intent: { action: 'state', power: /^(?:on|aan|aanstaan|branden)$/.test(lights[2]) },
    };
  const temp =
    /^(?:how (?:warm|hot|cold) is it|what(?:'s| is) the temperature|hoe (?:warm|koud) is het|wat is de temperatuur)(?: (.*))?$/.exec(
      text,
    );
  if (temp) return { subject: subjectOf(temp[1] ?? ''), intent: { action: 'temperature' } };
  const why =
    /^(?:why|waarom)(?: (?:is|are|was|were|did|staat|staan|brandt|branden|ging|gaan|blijft|zitten|zit) (.+))?$/.exec(
      text,
    );
  const state =
    /^(?:is|are|staat|staan|zit|zitten|brand(?:t|en)|what(?:'s| is) (?:the )?(?:state|status) of|how bright (?:is|are)|wat is de (?:stand|status) van|hoe fel (?:is|zijn)|which|welke) (.+)$/.exec(
      text,
    );
  if (!why && !state) return;
  const raw = (why?.[1] ?? state?.[1] ?? '')
    .replace(
      / (?:turn |go |nog |still )?(?:(?:are|is|staan|staat) )?(?:on|off|open|closed|aan|uit|dicht|gesloten|branden|brandt|aanstaan|uitstaan|set to|ingesteld)(?: now| nu)?$/,
      '',
    )
    .replace(/^(?:the |de |het )?(.+) (?:are|staan|staat) (?:on|off|aan|uit) in (.+)$/, '$1 in $2');
  return { subject: subjectOf(raw), intent: { action: why ? 'why' : 'state' } };
}

function setting(text: string, previous?: VoiceAction): VoiceAction | undefined {
  const match =
    /^(.+?)\s*(%|percent|procent|°\s*c?|degrees?(?: celsius)?|graden?(?: celsius)?|graad)?(?: (open|closed|dicht|gesloten))?$/.exec(
      text,
    );
  if (!match?.[1]) return;
  const n = quantity(match[1]);
  if (n === undefined) return;
  if (match[2] && !/^(?:%|percent|procent)$/.test(match[2]))
    return match[3] ? undefined : { action: 'setpoint', value: n };
  if (match[3]) return { action: 'position', value: match[3] === 'open' ? 100 - n : n };
  const action = previous?.action;
  if (
    !match[2] &&
    (action === 'setpoint' || action === 'brightness' || action === 'position' || action === 'percent')
  )
    return { action, value: n };
  return { action: match[2] ? 'percent' : 'setpoint', value: n };
}

function command(text: string, last?: VoiceRequest): VoiceRequest | undefined {
  const splitVerb = /^(.+?) (aan|uit)(?:zetten|doen|schakelen)$/.exec(text);
  if (splitVerb?.[1])
    return { subject: subjectOf(splitVerb[1]), intent: { action: 'power', value: splitVerb[2] === 'aan' } };
  const power = /^(?:turn|switch|put) (on|off) (.+)$/.exec(text);
  const toggle = /^(?:(?:turn|switch|put|doe|zet|schakel|maak) )?(.+) (on|off|aan|uit)$/.exec(text);
  if (power || toggle)
    return {
      subject: subjectOf(power?.[2] ?? toggle?.[1] ?? ''),
      intent: { action: 'power', value: /^(?:on|aan)$/.test(power?.[1] ?? toggle?.[2] ?? '') },
    };
  if (last && /^(?:on|off|aan|uit)$/.test(text))
    return { subject: '', intent: { action: 'power', value: /^(?:on|aan)$/.test(text) } };
  const level = /^(set|turn|dim|zet|stel|maak) (.+?) (?:to|at|op|naar|in op|tot) (.+)$/.exec(text);
  if (level?.[2] && level[3]) {
    const intent = setting(level[3]);
    if (!intent || (level[1] === 'dim' && intent.action !== 'percent')) return;
    return {
      subject: subjectOf(level[2]),
      intent:
        level[1] === 'dim' && intent.action === 'percent'
          ? { action: 'brightness', value: intent.value }
          : intent,
    };
  }
  const blind = /^(open|raise|close|lower|shut|sluit|stop) (.+)$/.exec(text);
  const blindNl = /^(?:doe|zet|maak|trek) (.+) (open|dicht|omhoog|omlaag)$/.exec(text);
  if (blind || blindNl) {
    const verb = blind?.[1] ?? blindNl?.[2] ?? '';
    return {
      subject: subjectOf(blind?.[2] ?? blindNl?.[1] ?? ''),
      intent:
        verb === 'stop'
          ? { action: 'stop' }
          : { action: 'position', value: /^(?:open|raise|omhoog)$/.test(verb) ? 0 : 100 },
    };
  }
  const climate =
    /^(?:(?:make|maak) (.+?) )?(?:(a little|a bit|iets|een beetje|(?:[\p{L}\d.,-]+) (?:degrees?|graden|graad)) )?(warmer|cooler|colder|kouder|koeler|brighter|dimmer|feller|donkerder)(?: (.+))?$/u.exec(
      text,
    );
  if (climate?.[3]) {
    const target = subjectOf(climate[1] ?? '');
    if (target && climate[4]) return;
    const light = /^(brighter|dimmer|feller|donkerder)$/.test(climate[3]);
    const amount = climate[2]?.split(' ')[0];
    const n = !amount || /^(?:a|iets|een)$/.test(amount) ? (light ? 10 : 1) : quantity(amount);
    if (!n || (light && /degrees?|graad|graden/.test(climate[2] ?? ''))) return;
    return {
      subject: target || subjectOf(climate[4] ?? ''),
      intent: {
        action: light ? 'brightness' : 'setpoint',
        value: /^(?:warmer|brighter|feller)$/.test(climate[3]) ? n : -n,
        relative: true,
      },
    };
  }
  const extend = /^(?:extend|verleng)(?: (.+?))? (?:by|met|for) (.+)$/.exec(text);
  if (extend?.[2]) {
    const seconds = secondsOf(extend[2]);
    if (seconds) return { subject: subjectOf(extend[1] ?? ''), intent: { action: 'extend', seconds } };
  }
  const resume =
    /^(?:resume(?: automation| the schedule)?|hervat(?: het schema)?|laat home weer overnemen)(?: (?:for |voor )?(.+))?$/.exec(
      text,
    );
  if (resume) return { subject: subjectOf(resume[1] ?? ''), intent: { action: 'resume' } };
  if (last) {
    const value = setting(text.replace(/^(?:to |op |naar )/, ''), last.intent);
    if (value) return { ...last, subject: '', intent: value };
  }
  return;
}

export function parseVoice(
  raw: string,
  last?: VoiceRequest,
  charger = false,
  choosing = false,
): VoiceInput | null {
  if (raw.length > 512) return null;
  let text = normal(raw)
    .replace(/[.?!]+$/, '')
    .replace(/\b([ap])\.m$/, '$1m')
    .replace(polite, '')
    .replace(/,? (?:please|thanks|alsjeblieft|graag|dank je)$/, '');
  if (!text || /[;!?]|[.](?!\d)/.test(text)) return null;
  if (/^(?:cancel|stop|never mind|forget it|no|nee|annuleer|laat maar|vergeet het)$/.test(text))
    return { kind: 'cancel' };
  if (/^(?:yes|ok|okay|sure|confirm|go ahead|do it|ja|akkoord|bevestig|doe maar|voer uit)$/.test(text))
    return { kind: 'spokenYes' };
  if (
    /^(?:(?:activate|enable) (?:it|that|(?:the |this )?routine)|turn (?:the |this )?routine on|turn on the routine|activeer (?:hem|die|(?:de |deze )?routine)|zet (?:de |deze )?routine aan)$/.test(
      text,
    )
  )
    return { kind: 'activate' };
  const corrected = correction.test(text);
  if (!last && /^(?:no|nee)[ ,]/.test(text)) return null;
  text = text
    .replace(correction, '')
    .replace(/^(?:i meant|ik bedoel) /, '')
    .replace(/ (?:instead|dan)$/, '');
  const ordinal =
    /^(?:(?:the|de|het|number|nummer) )?(first|second|third|fourth|last|eerste|tweede|derde|vierde|laatste|[1-8])(?: one)?$/.exec(
      text,
    );
  if (choosing && ordinal?.[1]) {
    const idx = [
      'first',
      'second',
      'third',
      'fourth',
      'last',
      'eerste',
      'tweede',
      'derde',
      'vierde',
      'laatste',
    ].indexOf(ordinal[1]);
    return { kind: 'pick', index: idx < 0 ? Number(ordinal[1]) - 1 : idx % 5 === 4 ? -1 : idx % 5 };
  }
  const refinement =
    /^(?:and |what about |how about |en |hoe zit het met |ook |same (?:in |for )|hetzelfde in )/;
  const extra = !!last && refinement.test(text);
  if (extra) text = text.replace(refinement, '');
  const charge = charging(text, charger);
  if (charge) return charge;
  if (
    last?.duration &&
    /^(?:(?:use|review) home's end time|(?:gebruik|bekijk) de eindtijd van home)$/.test(text)
  )
    return { kind: 'target', request: { ...last, subject: '', duration: 'home' } };
  if (risky.test(text) && !charger) return null;
  const schedule = scheduleOf(text, last?.schedule);
  if (schedule) text = schedule.rest;
  const length = /^(?:extend|verleng|resume|hervat) /.test(text)
    ? null
    : /^(?:(.+) )?(?:for |voor |gedurende )(.+)$/.exec(text);
  const until = /^(.*) (?:until (?:bedtime|bed time|i go to bed)|tot (?:bedtijd|ik naar bed ga))$/.exec(text);
  const duration = until ? 'ask' : secondsOf(length?.[2] ?? (last?.duration === 'ask' ? text : ''));
  if (length && !duration) return null;
  if (duration) text = until?.[1] ?? length?.[1] ?? '';
  const question = read(text);
  if (question) return duration || schedule ? null : { kind: 'target', request: question };
  if (
    negative.test(text.replace(/ (?:and a half|en een half|en half|of an hour)\b/, '')) ||
    /[,](?!\d)/.test(text)
  )
    return null;
  if (risky.test(text))
    return charger ? { kind: 'charger', why: false, past: false, subject: subjectOf(text) } : null;
  const parsed = command(text, last);
  let request = parsed;
  if (!request && last && !text && (duration || schedule)) request = { ...last, subject: '' };
  if (!request && last && text && !duration && !schedule && (extra || !raw.trim().endsWith('?')))
    request = { ...last, subject: subjectOf(text) };
  if (!request)
    return charger && text ? { kind: 'charger', why: false, past: false, subject: subjectOf(text) } : null;
  if (duration) request.duration = duration;
  if (schedule) request.schedule = schedule.schedule;
  if (!request.subject && /\b(?:it|hem|that one|this one)\b/.test(text)) request.single = true;
  if (corrected && last?.duration && !duration) request.duration = last.duration;
  if ((corrected || extra) && last && !request.subject && !request.schedule && last.schedule)
    request.schedule = last.schedule;
  return { kind: 'target', request };
}
