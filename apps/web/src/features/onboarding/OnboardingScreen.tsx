import { WhombatAvatar } from '@whombat/avatars/react';
import { WhombatLogo } from '@whombat/brand/react';
import {
  ApiError,
  agentLookBackground,
  InvalidRequestError,
  takenAgentsOf,
  whombatWithAgentLook,
  whombatWithAgentName,
} from '@whombat/client';
import { tClient } from '@whombat/client/i18n';
import { boxClaimSteps, defaultWhombatName } from '@whombat/client/managed';
import { useApiMutation, useOnboarding, useSessionProtocol, useSlugCheck } from '@whombat/client/react';
import { clientUsable } from '@whombat/client/signins';
import { api } from '@whombat/core/contracts';
import {
  AGENT_NAME_MAX,
  type AgentLook,
  type AgentProvider,
  agentLookOf,
  agentNameTaken,
  type BurrowAccent,
  type BurrowPurpose,
  DEFAULT_AGENT_LOOK,
  DEFAULT_AGENT_NAME,
  LIVE_PROVIDERS,
  type LiveProvider,
  ONBOARDING_PROVIDER_STEP,
  ONBOARDING_STEP_COUNT,
  suggestAgentLook,
  suggestAgentNames,
} from '@whombat/core/domain';
import {
  burrowAddress,
  DEFAULT_PUBLIC_URL,
  onboardingBackLabel,
  onboardingNextLabel,
  onboardingStepLabel,
  slugify,
  welcomeToast,
} from '@whombat/core/text';
import { AGENT_LOOK_MINOR, protocolAtLeast, UNIFIED_APP_MINOR } from '@whombat/protocol/session';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useAppServices } from '../../app/providers';
import { Button } from '../../components/Button';
import { Input } from '../../components/Input';
import { useToast } from '../../components/Toast';
import { BOX_SETUP_TEXT } from '../../i18n/clientWords';
import { liveT } from '../../i18n/live';
import { currentLocale, useWebI18n } from '../../i18n/provider';
import { useKnownAgents } from '../agent/look';
import { LookTiles, NameIdeas } from '../agent/settings/LookTiles';
import { agentNameProblem } from '../agent/settings/ProfileTab';
import { AiSetup, useClientsStatus, useSignInsStatus } from '../ai';
import { PurposePicker } from '../unified/PurposePicker';
import styles from './OnboardingScreen.module.css';
import { AI_STEP_TEXT, ONBOARDING_STEPS } from './onboardingCopy';

export interface OnboardingScreenProps {
  /** After "Open {burrow}": go to the new burrow. */
  onDone?: (burrowSlug: string) => void;
  /** "Skip for now" at step 1 (no burrow to go to yet). */
  onSkip?: () => void;
  /**
   * Resume an onboarding in progress (`?burrow=&step=`, e.g. after a reload — docs/decisions/web-push-connect.md).
   * Re-fetches onboarding progress for `resumeBurrow` and jumps to `resumeStep` (0–2 since contracts 3.0, CT-1506).
   */
  resumeBurrow?: string;
  resumeStep?: number;
  /** The person's name: on the box's own page the Whombat is named after them (“Mara’s Whombat”). */
  personName?: string | null;
}

const LAST_STEP = ONBOARDING_STEP_COUNT - 1;
const AGENT_STEP = ONBOARDING_PROVIDER_STEP + 1;
const createFailed = () => liveT('onboarding.createFailed');

/**
 * The 3-step onboarding flow (TODO 14.1/14.2; SUB-08, CT-68; Whombat one-agent.md OA-13, one-person.md OP-11; app
 * one-agent.md AP-4954, one-person.md AP-5673): Name your Whombat → Set up your AI → Meet your agent (its name and its
 * look, Dusty or one of his friends, docs/decisions/agent-looks.md, saved with `onboarding.update` when the step is left
 * and given to the agent by `onboarding.complete`; a box from before looks keeps Dusty). No Invite people: a Whombat is
 * one person's. The mock's “Connect your code” is gone (GitHub stays in Settings); “Set up your AI” chooses Claude Code
 * and/or ChatGPT and signs in to each (`features/ai`, docs/decisions/subscriptions.md), or — on a self-hosted server
 * before contracts 0.9, which has no `clients.*` — shows the host's AI provider panel as before. Step 1 creates the burrow
 * (`burrows.create`) and with it the agent; the others refine its already-created `OnboardingState` (clients, provider)
 * and finish with `onboarding.complete`. The mutation endpoints this screen uses aren't in the shared fixtures'
 * `IMPLEMENTED` set — see `docs/decisions/canvas-onboarding.md` (FX-12 in `docs/decisions/fixtures.md` reserves that
 * set for pure-data reads; onboarding is exercised end-to-end with a mocked-server test instead, matching
 * `apps/web/src/app/auth/auth.test.tsx`).
 */
export function OnboardingScreen({
  onDone,
  onSkip,
  resumeBurrow,
  resumeStep,
  personName,
}: OnboardingScreenProps) {
  const { t, tag } = useWebI18n();
  const toast = useToast();
  const { fixtures, managed } = useAppServices();
  const protocol = useSessionProtocol();
  const purposeSupported = !managed || protocolAtLeast(protocol, UNIFIED_APP_MINOR);
  // A box from before looks keeps Dusty: no tiles to pick from there.
  const lookSupported = !managed || protocolAtLeast(protocol, AGENT_LOOK_MINOR);
  // What the person's other Whombats' agents are called and look like, so this one starts different.
  const known = useKnownAgents();
  const taken = useMemo(() => takenAgentsOf(known.boxes, known.device), [known.boxes, known.device]);
  // On the box's own page this setup carries on the claim's count, and only Set up your AI is asked: the Whombat
  // gets the person's name (“Mara’s Whombat”) and the agent stays Dusty, both changed later in Settings.
  const boxPage = managed?.page?.kind === 'box' ? managed.page : null;
  const short = boxPage !== null;
  const lastStep = short ? ONBOARDING_PROVIDER_STEP : LAST_STEP;
  const [step, setStep] = useState(short ? ONBOARDING_PROVIDER_STEP : 0);
  // On a Whombat, a new burrow starts with the organization's name (AP-75); most keep it.
  const suggestedName = managed?.orgName?.trim() || (short ? defaultWhombatName(personName) : '');
  const [burrowName, setBurrowName] = useState(suggestedName);
  const [purpose, setPurpose] = useState<BurrowPurpose | null>(null);
  const [accent, setAccent] = useState<BurrowAccent | null>(null);
  /** The server's `app.whombat.com/{slug}` for the created (or resumed) burrow. */
  const [burrowHostname, setBurrowHostname] = useState<string | null>(null);
  const [debouncedName, setDebouncedName] = useState(suggestedName);
  const [burrowSlug, setBurrowSlug] = useState<string | null>(null);
  const steps = ONBOARDING_STEPS;
  /** “Set up your AI”: the chosen clients, in the order picked (CT-68). */
  const [clients, setClients] = useState<LiveProvider[]>([]);
  /** The agent's provider; null = this Whombat's default (the first ready provider). */
  const [provider, setProvider] = useState<AgentProvider | null>(null);
  /** Opening the burrow failed: the server's reason. */
  const [finishProblem, setFinishProblem] = useState<string | null>(null);
  /** Meet your agent: the name as onboarding saved it (Dusty until changed). */
  const [savedName, setSavedName] = useState(DEFAULT_AGENT_NAME);
  /** The name typed; null until changed. */
  const [agentName, setAgentName] = useState<string | null>(null);
  /** Meet your agent: the look as onboarding saved it (Dusty until changed). */
  const [savedLook, setSavedLook] = useState<AgentLook>(DEFAULT_AGENT_LOOK);
  /** The look picked; null until changed. */
  const [agentLook, setAgentLook] = useState<AgentLook | null>(null);
  const [agentProblem, setAgentProblem] = useState<string | null>(null);
  /** The box's page made the Whombat by itself and that failed: the reason, with Try again. */
  const [createProblem, setCreateProblem] = useState<string | null>(null);

  useEffect(() => {
    const id = setTimeout(() => setDebouncedName(burrowName.trim()), 300);
    return () => clearTimeout(id);
  }, [burrowName]);

  // Only while the burrow doesn't exist yet: once created (or resumed), its own name is "taken".
  const slugCheck = useSlugCheck(
    step === 0 && !burrowSlug && debouncedName ? { query: { name: debouncedName } } : null,
  );

  const createBurrow = useApiMutation(api.burrows.create);
  const updateOnboarding = useApiMutation(api.onboarding.update);
  const completeOnboarding = useApiMutation(api.onboarding.complete);

  // Resume (a reload): re-fetch this burrow's onboarding progress and hydrate
  // local state from it, once, the first time `resumeBurrow` shows up with no burrow set locally yet.
  const resuming = Boolean(resumeBurrow) && !burrowSlug;
  const resumeQuery = useOnboarding(resuming ? { params: { burrow: resumeBurrow as string } } : null);
  const resumeApplied = useRef(false);
  useEffect(() => {
    if (!resuming || !resumeBurrow || !resumeQuery.data || resumeApplied.current) return;
    resumeApplied.current = true;
    const o = resumeQuery.data;
    setBurrowSlug(resumeBurrow);
    setBurrowHostname(o.host);
    setBurrowName(o.burrowName);
    setClients([...o.clients]);
    setProvider(o.provider);
    setSavedName(o.agentName);
    setSavedLook(agentLookOf({ look: o.agentLook }));
    setStep(short ? ONBOARDING_PROVIDER_STEP : Math.min(Math.max(resumeStep ?? o.step, 0), LAST_STEP));
  }, [resuming, resumeBurrow, resumeStep, resumeQuery.data, short]);

  // “Set up your AI”: the clients on this Whombat (CT-72).
  const onAiStep = step === ONBOARDING_PROVIDER_STEP && Boolean(burrowSlug);
  const clientsQuery = useClientsStatus(onAiStep);
  // Whether an AI is signed in: Continue waits for one, and the step is ticked only then (FDY-33). Where the lists
  // can't be read (a server without them) the step is as it was.
  const signInsQuery = useSignInsStatus(Boolean(burrowSlug));
  const aiUnknown = clientsQuery.isError || signInsQuery.isError;
  const aiReady =
    aiUnknown || LIVE_PROVIDERS.some((p) => clientUsable(p, clientsQuery.data, signInsQuery.data));
  // On the box's own page the claim's steps show done above Set up your AI, and the count goes on from them.
  const claimSteps = boxPage
    ? boxClaimSteps({
        atAddress: boxPage.atAddress ?? true,
        fromLink: boxPage.fromLink ?? false,
        knowsAccount: boxPage.knowsAccount ?? false,
      })
    : [];
  const kicker = boxPage
    ? BOX_SETUP_TEXT.stepLabel(claimSteps.length, claimSteps.length + 1)
    : onboardingStepLabel(step, ONBOARDING_STEP_COUNT, currentLocale());
  // The look shown picked: the one chosen, else the saved one; while that is still Dusty and another of the person's
  // Whombats has him already, one nobody has yet (the purpose's first), so the two can be told apart.
  const startLook =
    savedLook === DEFAULT_AGENT_LOOK && taken.looks?.includes(DEFAULT_AGENT_LOOK)
      ? suggestAgentLook(purpose, taken)
      : savedLook;
  const shownLook = lookSupported ? (agentLook ?? startLook) : DEFAULT_AGENT_LOOK;
  // The name in the field: the one typed, else the saved one; while that is still the default and another Whombat's
  // agent has it, the first idea for the look shown.
  const startName =
    savedName === DEFAULT_AGENT_NAME && agentNameTaken(savedName, taken)
      ? (suggestAgentNames(shownLook, taken)[0] ?? savedName)
      : savedName;
  const nameValue = agentName ?? startName;
  const shownName = nameValue.trim() || savedName;
  const nameIdeas = suggestAgentNames(
    shownLook,
    { ...taken, names: [...(taken.names ?? []), savedName] },
    { current: nameValue },
  );
  const nameElsewhere = whombatWithAgentName(known.boxes, known.device, nameValue.trim());

  const nameTrimmed = burrowName.trim();
  // Burrows are path-based on the one public origin: the page's own origin,
  // which is PUBLIC_URL in production. Fixture mode (Storybook, visual tests) shows the live address.
  const origin = fixtures || typeof window === 'undefined' ? DEFAULT_PUBLIC_URL : window.location.origin;
  const localHost = burrowAddress(slugify(nameTrimmed || 'burrow'), origin);
  const checkMatchesName = slugCheck.data && slugCheck.data.name === debouncedName;
  const unavailableReason = checkMatchesName && !slugCheck.data?.available ? slugCheck.data?.reason : null;
  // Once the burrow is created its real slug wins; before that, the live check's slug, or a local guess.
  const previewHost = burrowSlug
    ? (burrowHostname ?? burrowAddress(burrowSlug, origin))
    : checkMatchesName
      ? (slugCheck.data?.host ?? localHost)
      : localHost;

  async function handleCreateBurrow() {
    if (!nameTrimmed || createBurrow.isPending) return;
    const result = await createBurrow.mutateAsync({
      body: {
        name: nameTrimmed,
        ...(purposeSupported && purpose ? { purpose, ...(accent ? { accent } : {}) } : {}),
      },
    });
    if (result.status === 'ok') {
      const { burrow, onboarding } = result.data;
      setBurrowSlug(burrow.slug);
      setBurrowHostname(onboarding.host);
      setSavedName(onboarding.agentName);
      setSavedLook(agentLookOf({ look: onboarding.agentLook }));
      setStep(1);
    } else setCreateProblem(result.status === 'blocked' ? result.message : createFailed());
  }

  // The box's own page makes the Whombat by itself, with the default name, once.
  const autoCreate = useRef(0);
  const [createRun, setCreateRun] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per try (`createRun`)
  useEffect(() => {
    if (!short || burrowSlug || resumeBurrow || autoCreate.current > createRun) return;
    autoCreate.current = createRun + 1;
    setCreateProblem(null);
    handleCreateBurrow().catch((err: unknown) =>
      setCreateProblem(
        err instanceof ApiError || err instanceof InvalidRequestError
          ? (err.fields.name?.[0] ?? err.message)
          : createFailed(),
      ),
    );
  }, [short, burrowSlug, resumeBurrow, createRun]);

  function saveProgress(
    nextStep: number,
    picked: AgentProvider | null = provider,
    chosen: readonly LiveProvider[] = clients,
  ) {
    if (!burrowSlug) return;
    updateOnboarding.mutate({
      params: { burrow: burrowSlug },
      body: {
        step: nextStep,
        burrowName: nameTrimmed,
        clients: [...chosen],
        ...(picked ? { provider: picked } : {}),
      },
    });
  }

  function handleBack() {
    if (step === 0) {
      onSkip?.();
      return;
    }
    const prev = step - 1;
    setStep(prev);
    saveProgress(prev);
  }

  async function handleNext() {
    if (step === 0 && !burrowSlug) {
      await handleCreateBurrow();
      return;
    }
    if (step === AGENT_STEP && !(await saveAgent())) return;
    if (step < lastStep) {
      const next = step + 1;
      setStep(next);
      saveProgress(next);
      return;
    }
    if (!burrowSlug || completeOnboarding.isPending) return;
    setFinishProblem(null);
    let result: Awaited<ReturnType<typeof completeOnboarding.mutateAsync>>;
    try {
      result = await completeOnboarding.mutateAsync({
        params: { burrow: burrowSlug },
        body: provider ? { provider } : {},
      });
    } catch (err) {
      // Refusals show above the buttons.
      if (err instanceof ApiError || err instanceof InvalidRequestError)
        setFinishProblem(err.fields.name?.[0] ?? err.message);
      else setFinishProblem('Couldn’t open your Whombat. Try again in a moment.');
      return;
    }
    if (result.status === 'ok') {
      toast.show(welcomeToast(burrowName, shownName, currentLocale()));
      onDone?.(result.data.burrow.slug);
    }
  }

  function goToStep(i: number) {
    if (i === step) return;
    if (i > 0 && !burrowSlug) return;
    setStep(i);
  }

  /**
   * Leaving Meet your agent saves a changed name or look (`onboarding.update`), the name checked first as Settings →
   * Agent does; “Open {burrow}” gives them to the agent. False keeps the step open with the reason under the name.
   */
  async function saveAgent(): Promise<boolean> {
    if (!burrowSlug) return true;
    const name = nameValue.trim();
    const nameChanged = Boolean(name) && name !== savedName;
    // Only a box that knows looks is sent one.
    const lookChanged = lookSupported && shownLook !== savedLook;
    if (!nameChanged && !lookChanged) return true;
    const problem = nameChanged ? agentNameProblem(name) : null;
    if (problem) {
      setAgentProblem(problem);
      return false;
    }
    const body = {
      ...(nameChanged ? { agentName: name } : {}),
      ...(lookChanged ? { agentLook: shownLook } : {}),
    };
    setAgentProblem(null);
    try {
      const result = await updateOnboarding.mutateAsync({ params: { burrow: burrowSlug }, body });
      if (result.status !== 'ok') {
        setAgentProblem(result.status === 'blocked' ? result.message : t('automations.run.needsApproval'));
        return false;
      }
      setSavedName(result.data.agentName);
      setSavedLook(agentLookOf({ look: result.data.agentLook }));
      setAgentName(null);
      setAgentLook(null);
      return true;
    } catch (err) {
      setAgentProblem(
        err instanceof ApiError || err instanceof InvalidRequestError
          ? (err.fields.agentName?.[0] ?? err.message)
          : t('common.couldntSaveMoment'),
      );
      return false;
    }
  }

  const copy = steps[step];
  if (!copy) return <div className={styles.status}>{t('onboarding.loadFailed')}</div>;

  const finishing = completeOnboarding.isPending || updateOnboarding.isPending;
  const nextDisabled =
    step === 0
      ? !nameTrimmed || createBurrow.isPending || Boolean(unavailableReason)
      : step === ONBOARDING_PROVIDER_STEP
        ? !burrowSlug || (step === lastStep && finishing)
        : step === lastStep
          ? finishing
          : false;
  /** A step left behind is ticked; Set up your AI only once an AI is signed in. */
  const stepDone = (i: number) => i < step && (i !== ONBOARDING_PROVIDER_STEP || aiReady);

  return (
    <div className={styles.screen}>
      <aside className={styles.aside}>
        <WhombatLogo variant="lockup" height={23} label="Whombat" />

        <div className={styles.steps}>
          {claimSteps.map((s) => (
            <div key={s} className={styles.step} data-static="true">
              <span className={styles.stepDot} data-done="true">
                ✓
              </span>
              <span className={styles.stepText}>
                <span className={styles.stepTitle}>{BOX_SETUP_TEXT.steps[s].t}</span>
                <span className={styles.stepDesc}>{BOX_SETUP_TEXT.steps[s].d}</span>
              </span>
            </div>
          ))}
          {steps.map((s, i) =>
            short && i !== ONBOARDING_PROVIDER_STEP ? null : (
              <button
                key={s.t}
                type="button"
                className={styles.step}
                data-current={i === step || undefined}
                onClick={() => goToStep(i)}
              >
                <span
                  className={styles.stepDot}
                  data-done={stepDone(i) || undefined}
                  data-current={i === step || undefined}
                >
                  {stepDone(i) ? '✓' : short ? claimSteps.length + 1 : i + 1}
                </span>
                <span className={styles.stepText}>
                  <span className={styles.stepTitle}>{s.t}</span>
                  <span className={styles.stepDesc}>{s.d}</span>
                </span>
              </button>
            ),
          )}
        </div>

        <div className={styles.tipRow}>
          {/* The agent itself gives the tips, with the name typed so far. */}
          <span className={styles.tipAvatar}>
            <WhombatAvatar size={64} eager label={shownName} look={shownLook} />
          </span>
          <div className={styles.tipBubble}>{copy.tip(shownName)}</div>
        </div>
      </aside>

      <main className={styles.main}>
        <div className={styles.content}>
          <div className={styles.headerBlock}>
            <span className={styles.kicker}>{kicker}</span>
            <h1 className={styles.h1}>{copy.title}</h1>
            <p className={styles.sub}>{copy.sub}</p>
          </div>

          {step === 0 && (
            <div className={styles.nameBlock}>
              <label htmlFor="onboarding-burrow-name" className={styles.label}>
                {t('onboarding.whombatName')}
              </label>
              <Input
                id="onboarding-burrow-name"
                size="display"
                value={burrowName}
                onChange={(e) => setBurrowName(e.target.value)}
                invalid={Boolean(unavailableReason)}
                autoFocus
              />
              {/* The path on the hosted server; a Whombat's own page has no address to show for it. */}
              {!managed && <span className={styles.urlPreview}>{previewHost}</span>}
              {unavailableReason ? (
                <span className={styles.urlNote}>
                  {unavailableReason === 'taken'
                    ? t('onboarding.nameTaken')
                    : unavailableReason === 'reserved'
                      ? t('onboarding.nameReserved')
                      : t('onboarding.nameInvalid')}
                </span>
              ) : (
                slugCheck.isError && (
                  <span className={styles.urlNote}>
                    Couldn’t check that name.{' '}
                    <Button
                      variant="link"
                      className={styles.urlRetry}
                      onClick={() => void slugCheck.refetch()}
                    >
                      Retry
                    </Button>
                  </span>
                )
              )}
              {purposeSupported && (
                <PurposePicker
                  value={purpose}
                  accent={accent}
                  onChange={(next) => {
                    setPurpose(next.purpose);
                    setAccent(next.accent);
                  }}
                />
              )}
            </div>
          )}

          {onAiStep && (clientsQuery.data || clientsQuery.isError) && (
            <AiSetup
              clients={clients}
              onClientsChange={(next) => {
                setClients(next);
                saveProgress(step, provider, next);
              }}
              provider={provider}
              onProviderChange={(next) => {
                setProvider(next);
                saveProgress(step, next);
              }}
            />
          )}
          {onAiStep && !clientsQuery.data && !clientsQuery.isError && (
            <div className={styles.status}>{t('onboarding.checkingAi')}</div>
          )}
          {onAiStep && !aiReady && <p className={styles.aiLater}>{AI_STEP_TEXT.later}</p>}
          {short && !burrowSlug && (
            <div className={styles.status} role={createProblem ? 'alert' : 'status'}>
              {createProblem ?? AI_STEP_TEXT.preparing}{' '}
              {createProblem && (
                <Button variant="link" onClick={() => setCreateRun((n) => n + 1)}>
                  {t('common.tryAgain')}
                </Button>
              )}
            </div>
          )}
          {short && burrowSlug && (
            <p className={styles.aiLater} data-testid="onboarding-named">
              {BOX_SETUP_TEXT.named(burrowName, shownName)}
            </p>
          )}

          {step === AGENT_STEP && (
            <div className={styles.meet}>
              {lookSupported && (
                <div className={styles.meetLooks}>
                  <span id="onboarding-agent-look" className={`${styles.label} ${styles.caps}`}>
                    {tClient(tag, 'agent.look.title')}
                  </span>
                  <LookTiles
                    value={shownLook}
                    onPick={setAgentLook}
                    name="onboarding-agent-look-pick"
                    usedOn={(l) => whombatWithAgentLook(known.boxes, known.device, l)?.name ?? null}
                    labelledBy="onboarding-agent-look"
                  />
                </div>
              )}
              <div className={styles.meetAgent}>
                <span className={styles.meetBust} style={{ background: agentLookBackground(shownLook) }}>
                  <WhombatAvatar size={128} eager state="welcome" label={shownName} look={shownLook} />
                </span>
                <div className={styles.meetFields}>
                  <label htmlFor="onboarding-agent-name" className={styles.label}>
                    NAME
                  </label>
                  <Input
                    id="onboarding-agent-name"
                    size="lg"
                    maxLength={AGENT_NAME_MAX}
                    autoComplete="off"
                    spellCheck={false}
                    value={nameValue}
                    onChange={(e) => {
                      setAgentName(e.target.value);
                      setAgentProblem(null);
                    }}
                    invalid={agentProblem !== null}
                    aria-describedby={agentProblem ? 'onboarding-agent-problem' : undefined}
                  />
                  {agentProblem && (
                    <span id="onboarding-agent-problem" className={styles.urlNote} role="alert">
                      {agentProblem}
                    </span>
                  )}
                  <NameIdeas
                    names={nameIdeas}
                    onPick={(idea) => {
                      setAgentName(idea);
                      setAgentProblem(null);
                    }}
                  />
                  {nameElsewhere?.name ? (
                    <span className={styles.usedOn} role="status" data-name-used-on="">
                      {tClient(tag, 'agent.name.usedOn', {
                        whombat: nameElsewhere.name,
                        name: nameValue.trim(),
                      })}
                    </span>
                  ) : null}
                </div>
              </div>
            </div>
          )}

          {finishProblem && step === lastStep && (
            <p className={styles.finishProblem} role="alert">
              {finishProblem}
            </p>
          )}
          <div className={styles.footer}>
            {short ? (
              <span />
            ) : (
              <Button variant="secondary" size="xl" padY={12} onClick={handleBack}>
                {onboardingBackLabel(step, currentLocale())}
              </Button>
            )}
            <span className={styles.footerEnd}>
              {/* Until an AI is signed in Skip for now is the one way on: no greyed Continue beside it to wonder about. */}
              {onAiStep && !aiReady ? (
                <Button
                  variant="secondary"
                  size="xl"
                  padY={12}
                  disabled={!burrowSlug || finishing}
                  onClick={handleNext}
                >
                  {AI_STEP_TEXT.skip}
                </Button>
              ) : (
                <Button
                  variant="primary"
                  size="xl"
                  padX={22}
                  padY={12}
                  disabled={nextDisabled}
                  onClick={handleNext}
                >
                  {onboardingNextLabel(step, lastStep, burrowName, currentLocale())}
                </Button>
              )}
            </span>
          </div>
        </div>
      </main>
    </div>
  );
}
