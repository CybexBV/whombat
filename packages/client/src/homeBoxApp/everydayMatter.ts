/**
 * A Matter device that only pairs over Bluetooth, added with the person's phone first: the phone's own home app (Apple
 * Home or Google Home) sets it up over Bluetooth onto the home's Wi-Fi or Thread, then shares it with a new code, and
 * the Home box adds it over the network with that code (Matter's multi-admin; the existing `matter.commission`). The Home
 * box has neither Bluetooth setup nor a Thread radio, so this says so and how a Thread border router fits in.
 */
import type { MatterCommissionProblem } from '@whombat/home-api/v2';
import { homeEverydayWords } from './everydaySetup';

export type { MatterCommissionProblem } from '@whombat/home-api/v2';

export type EverydayPhone = 'iphone' | 'android';

export interface EverydayMatterGuideView {
  open: string;
  title: string;
  lead: string;
  phone: { label: string; choices: { id: EverydayPhone; label: string }[] };
  /** The three steps on that phone. */
  steps: string[];
  codeLasts: string;
  thread: { title: string; text: string; keep: string; notFound: string | null };
  hide: string;
}

/** The phone the guide starts with: the one it runs on, else an iPhone or Android as the browser says. */
export function everydayPhoneOf(hint: string | null | undefined): EverydayPhone {
  if (!hint) return 'iphone';
  const h = hint.toLowerCase();
  return h.includes('android') ? 'android' : 'iphone';
}

/** Whether the guide opens by itself: the device turned out to pair only over Bluetooth, or couldn't be found. */
export function everydayMatterGuideOpens(problem: MatterCommissionProblem | null | undefined): boolean {
  return problem === 'ble_only' || problem === 'not_found';
}

export function everydayMatterGuideView(
  input: { phone: EverydayPhone; problem?: MatterCommissionProblem | null },
  locale?: string | null,
): EverydayMatterGuideView {
  const w = homeEverydayWords(locale).matter;
  const s = input.phone === 'android' ? w.androidSteps : w.iphoneSteps;
  return {
    open: w.open,
    title: w.title,
    lead: w.lead,
    phone: {
      label: w.phone,
      choices: [
        { id: 'iphone', label: w.iphone },
        { id: 'android', label: w.android },
      ],
    },
    steps: [s.add, s.share, s.type],
    codeLasts: w.codeLasts,
    thread: {
      title: w.threadTitle,
      text: w.thread,
      keep: w.threadKeep,
      notFound: input.problem === 'not_found' ? w.threadNotFound : null,
    },
    hide: w.hide,
  };
}
