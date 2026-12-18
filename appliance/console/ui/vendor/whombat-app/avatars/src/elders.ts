/**
 * The council's elders (app archive/council-web.md, archive/council-phone.md): each member of a council painted as an old, wise wombat
 * from Dusty's world, seated to the chest at the council's table, in front of the burrow's painted wall
 * (docs/design-handoff/dusty/approved/council/). Each wears its maker's colour, so a glance tells who sits where: Claude
 * the weaver in her orange shawl, ChatGPT the tinker in his green waistcoat, Gemini the scholar in his blue cardigan, any
 * other the wanderer (`councilElders`); the plaque in front says who it is. How it sits says how it is doing
 * (`ElderPose`): every elder has one painting per pose.
 *
 * Pure: names and a small SVG string, which the web puts inline and the phone draws with `SvgXml`. The pictures' files
 * are `elderUrls.ts` on the web and `require()`d on the phones.
 */

/**
 * How an elder sits: waiting (awake, its turn still to come), thinking (working), answered (with its scroll), agrees,
 * doubts (one brow up), resting (dozing: it didn't answer).
 */
export type ElderPose = 'waiting' | 'thinking' | 'answered' | 'agrees' | 'doubts' | 'resting';

export const ELDER_POSES = [
  'waiting',
  'thinking',
  'answered',
  'agrees',
  'doubts',
  'resting',
] as const satisfies readonly ElderPose[];

/** The four elders in seat order; seats past the fourth start again. */
export const ELDERS = ['scholar', 'tinker', 'weaver', 'wanderer'] as const;

export type ElderName = (typeof ELDERS)[number];

/** The elder in a seat (0 for the first). */
export function elderAt(seat: number): ElderName {
  const n = ELDERS.length;
  return ELDERS[((Math.trunc(seat) % n) + n) % n] ?? 'scholar';
}

/** A council member's maker, for its elder's colours. */
export type ElderMaker = 'claude' | 'openai' | 'gemini';

/** The elder who wears each maker's colour. */
export const ELDER_OF_MAKER: Readonly<Record<ElderMaker, ElderName>> = {
  claude: 'weaver',
  openai: 'tinker',
  gemini: 'scholar',
};

/** Who takes a seat whose maker has no colour of its own, or whose maker's elder already sits: the wanderer first. */
const SPARE: readonly ElderName[] = ['wanderer', 'scholar', 'tinker', 'weaver'];

/**
 * A member's maker from what the card knows of it (its mark, its provider's name, its model): null for one without
 * colours of its own.
 */
export function elderMakerOf(...hints: readonly (string | null | undefined)[]): ElderMaker | null {
  const text = hints.filter(Boolean).join(' ').toLowerCase();
  if (/\b(claude|anthropic|opus|sonnet|haiku|fable)\b/.test(text)) return 'claude';
  if (/\b(openai|chatgpt|codex|gpt)/.test(text)) return 'openai';
  if (/\b(gemini|google)\b/.test(text)) return 'gemini';
  return null;
}

/**
 * The elders at a council's table, one per seat in the seats' order: each the elder in its maker's colour. Two seats
 * of one maker can't both wear it: the first does, the other takes a free elder, as does a maker without colours.
 */
export function councilElders(makers: readonly (ElderMaker | null)[]): ElderName[] {
  const taken = new Set<ElderName>();
  const own = makers.map((maker) => {
    const elder = maker ? ELDER_OF_MAKER[maker] : null;
    if (!elder || taken.has(elder)) return null;
    taken.add(elder);
    return elder;
  });
  return own.map((elder, seat) => {
    if (elder) return elder;
    const spare = SPARE.find((e) => !taken.has(e)) ?? elderAt(seat);
    taken.add(spare);
    return spare;
  });
}

/**
 * The paintings are square, the body cut flat along the bottom edge where the table hides it. The head starts about a
 * ninth of the way down, which leaves room for the marks over its shoulder.
 */
export const ELDER_RATIO = 1;

/** The marks' box, drawn over the top right of an elder: about a sixth of its width. */
export const ELDER_MARK_VIEWBOX = { width: 34, height: 30 } as const;

/**
 * What the app draws over a painted elder (the paintings carry no symbols): three thought dots while it thinks, a
 * sleeper's z while it rests, nothing otherwise. In `currentColor`; the parts that may move carry `data-elder`
 * (`dot1`…`dot3`, `z1`, `z2`): the web fades the dots in turn with CSS, the phone draws them still.
 */
export function elderMarkSvg(pose: ElderPose): string | null {
  const open = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${ELDER_MARK_VIEWBOX.width} ${ELDER_MARK_VIEWBOX.height}" aria-hidden="true" focusable="false">`;
  if (pose === 'thinking')
    return `${open}<g fill="currentColor"><circle data-elder="dot1" cx="5" cy="25" r="3.4"/><circle data-elder="dot2" cx="16" cy="17" r="4"/><circle data-elder="dot3" cx="28" cy="7" r="4.8"/></g></svg>`;
  if (pose === 'resting')
    return `${open}<g fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path data-elder="z1" d="M3 18h7l-7 8h7"/><path data-elder="z2" d="M17 3h10l-10 11h10"/></g></svg>`;
  return null;
}
