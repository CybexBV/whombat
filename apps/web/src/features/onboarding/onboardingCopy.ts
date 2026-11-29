import { liveT, liveText } from '../../i18n/live';
/**
 * Static step copy for the onboarding flow (`OB` in `Whombat Desktop.dc.html`): Name your Whombat → Set up your AI →
 * Meet your agent (Whombat one-agent.md OA-13, one-person.md OP-11; app one-agent.md AP-4954, one-person.md AP-5673). Step 2 replaces the mock's
 * “Connect your code” (SUB-08, CT-68); step 3 names the one agent and picks its character (its face and way of
 * talking, agent-voices.md AP-5500) instead of hiring a crew.
 * Stays local to this feature — `@whombat/core/text/copy.ts`'s own rule is "static strings stay in the components;
 * everything that interpolates data lives [in copy.ts]". The tips are the agent's, with its name (`tip`).
 */
export interface OnboardingStepCopy {
  /** Step-list title (aside). */
  t: string;
  /** Step-list description (aside). */
  d: string;
  /** Main-area h1. */
  title: string;
  /** Main-area sub copy. */
  sub: string;
  /** The agent's tip bubble for this step, with its name. */
  tip: (agent: string) => string;
}

export const ONBOARDING_STEPS: readonly OnboardingStepCopy[] = ([1, 2, 3] as const).map((n) => {
  const step = `onboarding.step${n}` as const;
  return liveText(
    { t: `${step}.t`, d: `${step}.d`, title: `${step}.t`, sub: `${step}.sub` },
    { tip: (agent: string) => liveT(`${step}.tip`, { agent }) },
  );
});

/**
 * “Set up your AI” without an AI signed in (first-day.md FDY-33): Continue waits for one, and skipping says what it
 * means rather than picking one for the person.
 */
export const AI_STEP_TEXT = liveText({
  skip: 'onboarding.skip',
  /** The box's own page makes the Whombat by itself before its AI step. */
  preparing: 'onboarding.preparing',
  later: 'onboarding.later',
});
