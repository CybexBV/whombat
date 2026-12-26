import type { ExplainInput } from '@whombat/home-api/v2';
import { deviceKind, normal } from './localVoiceNames';
import { quantity, scheduleOf, secondsOf, timeOf, type VoiceSchedule } from './localVoiceSchedule';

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
  /** A subset, a device in the same room, the same request elsewhere, or the other of two choices. */
  scope?: 'selection' | 'room' | 'repeat' | 'other';
  schedule?: VoiceSchedule;
}

export type VoiceInput =
  | { kind: 'explain'; query: Omit<ExplainInput, 'language'> }
  | { kind: 'checks' | 'advisor' }
  | { kind: 'prevent' }
  | { kind: 'warmup'; room: string; targetC: number; by: string }
  | { kind: 'cancel' | 'activate' | 'spokenYes' }
  | { kind: 'pick'; index: number }
  | { kind: 'charger'; why: boolean; past: boolean; subject: string }
  | { kind: 'target'; request: VoiceRequest };

export const subjectOf = (s: string) =>
  s
    .replace(/^(?:in |on |at |bij )?(?:the |de |het |'t )?/, '')
    .replace(
      /^(?:it|het|them|this one|that one|die|deze|hem|hij|ze|zij|dat|dit|daar|there|those|them all|all of them|ze allemaal|die allemaal)$/,
      '',
    );

const negative =
  /\b(?:(?:don|doesn|didn|isn|won|wouldn|shouldn|couldn|aren|can)[' ]?t|never|not|no|without|niet|geen|nooit|nee|zonder|behalve|maar|tenzij|except|unless|but|instead of|and|or|then|en|of|daarna|als|if|when)\b/;
export const risky =
  /\b(?:alarm|garagedoor|gate|door|(?:garage|voor|achter)?deur|poort|hek|lock|unlock|slot|ontgrendel|disarm|camera|valve|kraan|oven|kookplaat|gas|plug|socket|stopcontact|stekk(?:er|ers)|charger|laadpaal)\b/;
const correction = /^(?:no|actually|sorry|i meant|i mean|nee|toch|ik bedoel(?:de)?|liever)[ ,]+/;
const polite =
  /^(?:(?:hey |hi |ok |hé )?(?:whombat|home|computer)[ ,]+)?(?:please[ ,]+|graag[ ,]+)?(?:(?:can|could|would|will) you |(?:kan|kun|wil|zou) (?:je|jij) )?(?:(?:please|even|misschien|alsjeblieft) )?/;

const positions = new Map<string, number>();
for (const words of [
  'first second third fourth fifth sixth seventh eighth',
  'eerste tweede derde vierde vijfde zesde zevende achtste',
  'one two three four five six seven eight',
  'een twee drie vier vijf zes zeven acht',
  '1 2 3 4 5 6 7 8',
]) {
  words.split(' ').forEach((word, i) => {
    positions.set(word, i);
  });
}
positions.set('last', -1);
positions.set('laatste', -1);

/** A room reference and “the ones in…” have different scopes. Neither can start a conversation. */
function scoped(request: VoiceRequest): VoiceRequest {
  const { subject } = request;
  const subset =
    /^(?:(?:only|just|alleen) (?:the |de |het )?)?(one|ones|those|die|deze|them|ze|hem|it) (?:in |on |bij )(.+)$/.exec(
      subject,
    );
  if (subset?.[2])
    return {
      ...request,
      subject: subjectOf(subset[2]),
      scope: 'selection',
      single: !/^(?:ones|those|them|ze)$/.test(subset[1] ?? ''),
    };
  const room = /^(?:(.+?) (?:in there|there|in that room|daar|in die kamer)|daar (?:de |het )?(.+))$/.exec(
    subject,
  );
  if (room) return { ...request, subject: room[1] ?? room[2] ?? '', scope: 'room' };
  return request;
}

function charging(text: string, previous: boolean): VoiceInput | null {
  if (
    /\b(?:phone|tablet|laptop|bike|telefoon|fiets|mobiel|home battery|thuisbatterij|thuisaccu)\b/.test(text)
  )
    return null;
  const follow =
    previous &&
    /^(?:why|why not|why did (?:it|you) stop|waarom|waarom niet|waarom (?:stopte (?:hij|die)|is (?:hij|die) gestopt)|when will it (?:start|charge)(?: again)?|wanneer (?:begint|laadt) (?:hij|die)(?: weer)?|is it charging|laadt (?:hij|die)(?: al| op| nog| nu| weer)*)$/.test(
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
  text = text.replace(/^(?:tell me |zeg (?:me )?eens |me vertellen )/, '');
  const past = /^(?:why did (?:you|home)|waarom (?:heb je|heeft home)) (.+)$/.exec(text);
  if (past?.[1]) {
    const action = command(past[1].replace(/ (aan|uit)ge(?:zet|daan|schakeld)$/, ' $1'));
    if (action) return { subject: action.subject, intent: { action: 'why' } };
  }
  const lights =
    /^(?:which(?: of the)?|what|welke|are (?:there )?any|staan er(?: nog)?) (.+?) (?:(?:are|staan|zijn) )?(?:er )?(?:(?:still|nog|nu) )?(on|off|aan|uit|aanstaan|uitstaan|branden)(?: now| nu)?( in .+)?$/.exec(
      text,
    );
  if (lights?.[1] && lights[2])
    return {
      subject: subjectOf(lights[1] + (lights[3] ?? '')),
      intent: { action: 'state', power: /^(?:on|aan|aanstaan|branden)$/.test(lights[2]) },
    };
  const lit =
    /^(?:welke (.+?) branden|branden er(?: nog)? (.+?)|waar (?:brandt|staat) (?:er )?(?:nog )?(?:licht|een lamp)(?: aan)?|where are (?:the )?lights (?:still )?on)(?: er)?(?: nog)?( in .+)?$/.exec(
      text,
    );
  if (lit)
    return {
      subject: subjectOf((lit[1] ?? lit[2] ?? 'lights') + (lit[3] ?? '')),
      intent: { action: 'state', power: true },
    };
  const temp =
    /^(?:how (?:warm|hot|cold) (?:is (?:it|the)|it is)|what(?:'s| is) (?:the )?(?:current )?(?:temperature|temp)|hoe (?:warm|koud) (?:is (?:het|'t|de)|het is)|hoeveel graden is (?:het|'t)|wat is de (?:huidige )?temperatuur|temperature in|temperatuur in)(?: (?:now |nu |momenteel )?(.+?))?(?: now| nu)?$/.exec(
      text,
    );
  if (temp) return { subject: subjectOf(temp[1] ?? ''), intent: { action: 'temperature' } };
  const why =
    /^(?:why|waarom)(?: (?:is|are|was|were|did|staat|staan|brandt|branden|ging|gaan|blijft|zitten|zit|zijn) (.+))?$/.exec(
      text,
    );
  const state =
    /^(?:is|are|staat|staan|zijn|zit|zitten|brand(?:t|en)|what(?:'s| is) (?:the )?(?:state|status) of|what(?:'s| is)(?= .+ set to$)|how bright (?:is|are)|wat is de (?:stand|status) van|hoe fel (?:is|zijn|staat|staan)|hoe staat het met|which|welke) (.+)$/.exec(
      text,
    );
  if (!why && !state) return;
  const raw = (why?.[1] ?? state?.[1] ?? '')
    .replace(/ (?:now|nu|nog|still|op dit moment|right now)$/, '')
    .replace(
      / (?:(?:are|is|staan|staat) )?(?:turn |go |nog |still |al |nu |currently |switched |turned )?(?:on|off|open|closed|aan|uit|dicht|gesloten|branden|brandt|aanstaan|uitstaan|set to|ingesteld)(?= in |$)/,
      '',
    );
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
  // Dutch “even” and “willen” occur on either side of the noun. Keep the rest of the subject intact.
  text = text
    .replace(/^(turn|switch|doe|zet|schakel) (.+?) (on|off|aan|uit) in (.+)$/, '$1 $2 in $4 $3')
    .replace(/^(doe|zet|schakel|open|sluit|maak|dim) (?:even|eens|alsjeblieft) /, '$1 ')
    .replace(
      / (?:even |eens |alsjeblieft )?(?:willen |kunnen )?(?=(?:aan|uit)(?: ?(?:zetten|doen|schakelen))?$|(?:open|dicht|omhoog|omlaag|openen|sluiten)$|(?:dimmen |op |naar |tot ))/,
      ' ',
    )
    .replace(/^(.+) (openen|sluiten)$/, (_, name, verb) => (verb === 'openen' ? 'open ' : 'sluit ') + name)
    .replace(/^(.+) dimmen (op|tot|naar) /, 'dim $1 $2 ')
    .replace(/^(.+) (op|naar) (.+) (?:in ?stellen|zetten)$/, 'zet $1 $2 $3');
  const splitVerb = /^(.+?) (aan|uit) ?(?:zetten|doen|schakelen)$/.exec(text);
  if (splitVerb?.[1])
    return { subject: subjectOf(splitVerb[1]), intent: { action: 'power', value: splitVerb[2] === 'aan' } };
  const power = /^(?:turn|switch|put) (on|off) (.+)$/.exec(text);
  const toggle = /^(?:(?:turn|switch|put|set|doe|zet|schakel|maak) )?(.+) (on|off|aan|uit)$/.exec(text);
  if (power || toggle)
    return {
      subject: subjectOf(power?.[2] ?? toggle?.[1] ?? ''),
      intent: { action: 'power', value: /^(?:on|aan)$/.test(power?.[1] ?? toggle?.[2] ?? '') },
    };
  if (last && /^(?:on|off|aan|uit)$/.test(text))
    return { subject: '', intent: { action: 'power', value: /^(?:on|aan)$/.test(text) } };
  const level = /^(set|turn|dim|zet|stel|maak) (.+?) (?:to|at|op|naar|in op|tot) (.+)$/.exec(text);
  if (level?.[2] && level[3]) {
    const subject = subjectOf(level[2]);
    const intent = setting(level[3], subject ? undefined : last?.intent);
    if (!intent || (level[1] === 'dim' && intent.action !== 'percent')) return;
    return {
      subject,
      intent:
        level[1] === 'dim' && intent.action === 'percent'
          ? { action: 'brightness', value: intent.value }
          : intent,
    };
  }
  const direct = /^(?:make it|maak het|set it to|stel in op) (.+?)( in .+)?$/.exec(text);
  if (direct?.[1]) {
    const intent = setting(direct[1], last?.intent);
    if (intent) return { subject: subjectOf(direct[2]?.trim() ?? ''), intent };
  }
  const blind = /^(open|raise|close|lower|shut|sluit|stop) (.+)$/.exec(text);
  const blindNl = /^(?:(?:doe|zet|maak|trek) )?(.+) (open|dicht|omhoog|omlaag)$/.exec(text);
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
    /^(?:(?:make|maak|zet) (.+?) )?(?:(a little|a bit|iets|een beetje|(?:[\p{L}\d.,-]+) (?:degrees?|graden|graad|%|percent|procent)) )?(warmer|cooler|colder|kouder|koeler|brighter|dimmer|feller|donkerder)(?: (.+))?$/u.exec(
      text,
    );
  if (climate?.[3]) {
    const target = subjectOf(climate[1] ?? '');
    if (target && climate[4]) return;
    const light = /^(brighter|dimmer|feller|donkerder)$/.test(climate[3]);
    const amount = climate[2]?.split(' ')[0];
    const n =
      !amount || /^(?:a |iets|een beetje)/.test(climate[2] ?? '') ? (light ? 10 : 1) : quantity(amount);
    if (!n || (light ? /degrees?|graad|graden/ : /%|percent|procent/).test(climate[2] ?? '')) return;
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
    const changed = text
      .replace(/^(?:make that |doe maar |to |op |naar )/, '')
      .replace(/^maak er (.+) van$/, '$1');
    const value = setting(changed, last.intent);
    if (value) return { ...last, subject: '', intent: value };
  }
  return;
}

// A request with a deadline is only ever an estimate. Never turn it into a thermostat command.
function warmup(text: string): VoiceInput | null {
  const en =
    /^i(?: want| need|'d like) (?:the )?(.{1,128}?) (?:at|to be) (.{1,42}?)(?:\s*°\s*c?| degrees?(?: celsius)?) by (.+)$/.exec(
      text,
    );
  const nl =
    /^ik wil (?:dat )?(?:de |het )?(.{1,128}?) (?:om|tegen) (.+?) (.{1,42}?)(?:\s*°\s*c?| graden(?: celsius)?)(?: is| wordt| hebben)?$/.exec(
      text,
    );
  const last =
    /^ik wil (?:de |het )?(.{1,128}?) (?:op|van) (.{1,42}?)(?:\s*°\s*c?| graden(?: celsius)?) (?:om|tegen) (.+)$/.exec(
      text,
    );
  const room = (en ?? nl ?? last)?.[1]?.trim();
  if (!room || negative.test(room) || risky.test(room)) return null;
  let targetC = quantity(en?.[2] ?? last?.[2] ?? '');
  let by = timeOf(en?.[3] ?? last?.[3] ?? '');
  if (nl) {
    // “Zeven uur eenentwintig graden” can have more than one word on either side.
    const words = [nl[2], nl[3]].join(' ').split(' ');
    const choices = [];
    for (let i = 1; i < words.length; i++) {
      const time = timeOf(words.slice(0, i).join(' '));
      const value = quantity(words.slice(i).join(' ').replace(/^op /, ''));
      if (time && value !== undefined) choices.push({ by: time, targetC: value });
    }
    if (choices.length !== 1 || !choices[0]) return null;
    ({ by, targetC } = choices[0]);
  }
  if (targetC === undefined || targetC < 10 || targetC > 28 || !by || !/^\d\d:\d\d$/.test(by)) return null;
  return { kind: 'warmup', room, targetC, by };
}

// Keep ordinary questions about the current state on the existing device path.
// Only send a device or room phrase and an exact local clock reading to the history search.
function earlier(text: string): VoiceInput | null {
  const date = /\b(today|yesterday|vandaag|gisteren)\b/.exec(text);
  const day = !date ? undefined : /today|vandaag/.test(date[0]) ? 'today' : 'yesterday';
  const stripped = date ? text.replace(date[0], '').replace(/ +/g, ' ').trim() : text;
  const clock =
    / (?:at|around|om|rond) (.+?)(?= (?:aan|uit|aanstaan|uitstaan|aan(?:gegaan|gezet)|uit(?:gegaan|gezet))$|$)/.exec(
      stripped,
    );
  const at = clock && timeOf(clock[1]?.replace(/ (?:in the morning|'s nachts|vannacht)$/, '') ?? '');
  if (clock && (!at || !/^\d\d:\d\d$/.test(at))) return null;
  const q = clock ? stripped.replace(clock[0], '') : stripped;
  const past =
    /^(?:why did (.+?) (?:turn|come|go|switch) (on|off)|why (?:was|were) (.+?) (?:turned |switched )?(on|off)|waarom (?:gingen|ging|stond|stonden) (.+?) (aan|uit)(?:gegaan|gezet|staan)?)$/.exec(
      q,
    );
  const subject = subjectOf(past?.[1] ?? past?.[3] ?? past?.[5] ?? '');
  if (
    !subject ||
    subject.length > 128 ||
    risky.test(subject) ||
    negative.test(subject) ||
    /^(you|home) /.test(subject)
  )
    return null;
  const on = (past?.[2] ?? past?.[4] ?? past?.[6]) === 'on' || past?.[6] === 'aan';
  return {
    kind: 'explain',
    query: { subject, wanted: on ? 'on' : 'off', ...(day ? { day } : {}), ...(at ? { at } : {}) },
  };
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
    .replace(/^(?:uhm?|umm?|ehm?|euh)[ ,]+/, '')
    .replace(polite, '')
    .replace(/,? (?:please|thanks|thank you|alsjeblieft|alstublieft|graag|dank je|dankjewel)$/, '')
    .replace(/ for me$/, '')
    .replace(/^(zet|doe|schakel) (ze|hem|die|het) maar (aan|uit)$/, '$1 $2 $3')
    .replace(/\bper cent\b/g, 'percent')
    .replace(
      /\b(een|twee|drie|vier|vijf|zes|zeven|acht|negen) en (twintig|dertig|veertig|vijftig|zestig|zeventig|tachtig|negentig)\b/g,
      '$1en$2',
    );
  if (!text || /[;!?]|[.](?!\d)/.test(text)) return null;
  if (
    /^(?:make sure (?:that|this|it) (?:never happens|doesn't happen) again|prevent (?:that|this|it)(?: from happening again)?|zorg (?:ervoor )?dat (?:dit|dat|het) (?:nooit|niet) meer gebeurt|voorkom (?:dit|dat))$/.test(
      text,
    )
  )
    return { kind: 'prevent' };
  if (
    /^(?:(?:show |show me |list )?(?:my )?saved (?:checks|tests)|(?:toon |laat )?(?:mijn )?opgeslagen (?:controles|tests)(?: zien)?)$/.test(
      text,
    )
  )
    return { kind: 'checks' };
  if (
    /^(?:(?:which|what) (?:electricity|energy|power) (?:supplier|provider|contract) (?:would have been|was|is) (?:the )?cheapest(?: for (?:my|our)(?: actual)? (?:household|home|usage)| for me)?|compare (?:electricity |energy )?contracts|welke (?:energieleverancier|stroomleverancier) (?:is|was|zou) (?:voor (?:mij|ons|mijn huishouden|ons huishouden) )?(?:het |de )?goedkoopste?(?: zijn geweest)?|vergelijk (?:energie)?contracten)$/.test(
      text,
    )
  )
    return { kind: 'advisor' };
  if (/^(?:why|waarom) /.test(text)) {
    const history = earlier(text);
    if (history) return history;
  }
  if (
    /^(?:i (?:want|need)|i'd like|ik wil) .+ (?:by|om|tegen) /.test(text) &&
    /°| degrees?\b| graden\b/.test(text)
  )
    return warmup(text);
  if (/^(?:cancel|stop|never mind|forget it|no|nee|annuleer|laat maar|doe maar niet|vergeet het)$/.test(text))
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
  if (!last && !charger && /^(?:no|nee)[ ,]/.test(text)) return null;
  if (/^(?:no|nee) (?!i mean(?:t)? |ik bedoel(?:de)? |liever |toch |in )/.test(text)) return null;
  text = text
    .replace(correction, '')
    .replace(/^(?:i mean(?:t)?|ik bedoel(?:de)?|liever|toch)[ ,]+/, '')
    .replace(/ (?:instead|dan)$/, '');
  if (choosing) {
    const word = text
      .replace(/^(?:the|de|het|number|nummer|option|optie) /, '')
      .replace(/ (?:one|option|optie)$/, '');
    const index = positions.get(word);
    if (index !== undefined) return { kind: 'pick', index };
  }
  if (last && /^(?:the other one|(?:de|die) andere)$/.test(text))
    return { kind: 'target', request: { ...last, subject: '', scope: 'other' } };
  const refinement =
    /^(?:and |en )?(?:(?:what|how) about |hoe zit (?:het|dat) met |ook |(?:do )?(?:the )?same (?:in |for )|do (?:that|it) (?:in |for )|(?:doe )?(?:hetzelfde|dat)(?: ook)? in |dan )/;
  const extra = !!(last || charger) && (refinement.test(text) || /^(?:and|en) /.test(text));
  if (extra)
    text = text
      .replace(refinement, '')
      .replace(/^(?:and|en) /, '')
      .replace(/ (?:too|ook)$/, '');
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
  const duration = until ? 'ask' : secondsOf(length?.[2] ?? (last?.duration ? text : ''));
  if (length && !duration) return null;
  if (duration) text = until?.[1] ?? length?.[1] ?? '';
  const question = read(text);
  if (question) {
    if (duration || schedule || (!last && /\b(?:there|daar)$/.test(text))) return null;
    return { kind: 'target', request: scoped(question) };
  }
  if (!last && /\b(?:there|daar|that room|die kamer)\b/.test(text)) return null;
  if (
    negative.test(text.replace(/ (?:and a half|en een half|en half|of an hour|of them)\b/, '')) ||
    /[,](?!\d)/.test(text)
  )
    return null;
  if (risky.test(text))
    return charger ? { kind: 'charger', why: false, past: false, subject: subjectOf(text) } : null;
  let request = command(text, last);
  if (!request && last && !text && (duration || schedule)) request = { ...last, subject: '' };
  if (
    !request &&
    last &&
    text &&
    !duration &&
    !schedule &&
    (extra || corrected || choosing || !raw.trim().endsWith('?'))
  ) {
    const subject = subjectOf(text);
    if (!subject) return null;
    request = { ...last, subject, scope: 'repeat' };
    // “And the blinds?” after a temperature or light question asks for their state in that room.
    const kind = deviceKind(subject);
    if (
      extra &&
      kind &&
      ((last.intent.action === 'temperature' && kind !== 'climate') ||
        (last.intent.action === 'state' && kind !== 'light'))
    )
      request.intent = { action: 'state' };
  }
  if (!request)
    return charger && text ? { kind: 'charger', why: false, past: false, subject: subjectOf(text) } : null;
  if (duration) request.duration = duration;
  if (schedule) request.schedule = schedule.schedule;
  if (!request.subject && /\b(?:it|hem|that one|this one)\b/.test(text)) request.single = true;
  if (corrected && last?.duration && !duration) request.duration = last.duration;
  if ((corrected || extra) && last && !request.subject && !request.schedule && last.schedule)
    request.schedule = last.schedule;
  return { kind: 'target', request: scoped(request) };
}
