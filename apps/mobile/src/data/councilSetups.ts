/**
 * Settings → the assistant → Council on the phone (Whombat docs/decisions/council.md; app council-phone.md): the part's
 * one council, to read — who T3 Code's council sits (a seat T3 Code can't run now muted, with why), that T3 Code's
 * council skill decides who sits and how the council runs and is changed in T3 Code, and why T3 Code's choices are
 * missing when they are. The words are the shared ones (`@whombat/client`'s `COUNCIL_SETUP_WORDS`), so the web says the
 * same. Pure.
 */
import { type CouncilSeatView, councilSeatView, councilSetupWords } from '@whombat/client';
import type { CouncilSeatSetup, CouncilSetupResponse } from '@whombat/core';

/** One seat: its model and thinking in a line, its company, muted when T3 Code can't run it now. */
export interface CouncilSeatLine extends CouncilSeatView {
  key: string;
}

/** The council as the part shows it: T3 Code's council's seats. */
export interface CouncilShown {
  /** Over the seats: T3 Code's council sits on it; with no seats to show, that it sits the AIs its skill names. */
  text: string;
  /** Under the seats: T3 Code's council skill decides who sits and how it runs, changed in T3 Code; null without seats. */
  hint: string | null;
  seats: CouncilSeatLine[];
  /** Under the seats when one of them can't run now. */
  note: string | null;
  /** For screen readers: the whole council in one go. */
  label: string;
}

export interface CouncilPartView {
  intro: string;
  council: CouncilShown;
  /** Why T3 Code's choices are missing (not connected, or out of reach); null when they are there. */
  t3: string | null;
}

function seatLines(
  seats: readonly CouncilSeatSetup[],
  options: CouncilSetupResponse['options'],
  locale?: string,
): CouncilSeatLine[] {
  return seats.map((seat, i) => ({
    key: `${i}:${seat.provider}:${seat.model}`,
    ...councilSeatView(seat, options, locale),
  }));
}

/** The part from `councils.setup`'s answer. */
export function councilPartView(
  data: CouncilSetupResponse,
  assistant: string,
  locale?: string,
): CouncilPartView {
  const w = councilSetupWords(locale);
  const known = data.options !== null;
  // T3 Code's council when it can say who; else the AIs its last council sat.
  const seats = seatLines(
    data.automatic.length > 0 ? data.automatic : (data.setup?.seats ?? []),
    data.options,
    locale,
  );
  const some = seats.length > 0;
  const text = some ? w.sits : w.sitsUnknown;
  const hint = some ? w.sitsHint : null;
  const note = seats.find((seat) => seat.note)?.note ?? null;
  return {
    intro: w.intro(assistant),
    council: {
      text,
      hint,
      seats,
      note,
      label: [text, ...seats.map((seat) => `${seat.provider}: ${seat.line}`), note, hint]
        .filter(Boolean)
        .join('. '),
    },
    t3: data.t3 === 'ready' && known ? null : w.t3[data.t3 === 'ready' ? 'unreachable' : data.t3],
  };
}
