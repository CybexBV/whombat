/**
 * Routines on a Home box at Home API 2.13 (docs/design-handoff/home-everywhere/, `?view=routines`), the one page for
 * them: every routine by room (`RoutinesList`), then the person's own preference (private) and the household's goals,
 * what Home plans, and what makes routines (`RoutinesMore`: templates, helpers, groups, flows). Home 2.13 has no call
 * that saves a household preference, so choosing a temperature only previews it: the preview says nothing was saved,
 * notes a conflict with the household's goal, and ends with Done. There is never a Save here. Where the app was handed
 * optional help, its own cards come first (`AssistanceEntry`).
 */
import { formatHomeNumber, type HomeViewOptions } from '@whombat/client/home-box';
import {
  householdComfortGoal,
  householdPreferencePreview,
  householdPreferenceStep,
  householdRoutinesView,
  houseTargetList,
} from '@whombat/client/home-box-app';
import { CircleAlert, History, Minus, Plus, SlidersHorizontal, Thermometer } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';
import { useHomeBase } from '../homeBoxApp/context';
import { AssistanceEntry } from './AssistanceEntry';
import { RoutinesList, RoutinesMore } from './HomeRules';
import x from './HomeRules.module.css';
import s from './Household.module.css';
import type { Words } from './homeParts';
import { useHomeRulesHere } from './homeRulesContext';
import {
  Announcer,
  Banner,
  Button,
  Card,
  GLYPHS,
  MoreButton,
  Notice,
  PlaceHead,
  Row,
  Rows,
  Sheet,
  StateNotice,
  Tag,
  useAnnouncer,
  useHouseholdRead,
  useHouseholdWords,
  useStamp,
} from './householdParts';

type Picking = { step: 'pick' | 'preview'; celsius: number };

export function HouseholdRoutines({ o, w: homeWords }: { o: HomeViewOptions; w: Words }) {
  const w = useHouseholdWords(o);
  const base = useHomeBase();
  const rulesHere = useHomeRulesHere();
  const read = useHouseholdRead(o, { plans: true });
  const { said, say } = useAnnouncer();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const chooseRef = useRef<HTMLButtonElement>(null);
  const [picking, setPicking] = useState<Picking | null>(null);
  const input = read.status === 'ready' ? read.input : null;
  const view = useMemo(() => (input ? householdRoutinesView(input) : null), [input]);

  // The room the preference is for: the first room with its own comfort goal, else the first with a thermostat; and
  // the comfort goal that holds there (the room's own, else the whole home's).
  const { room, comfort } = useMemo(() => {
    if (!input) return { room: null, comfort: null };
    const goals = [...(input.plans?.goals ?? [])]
      .filter((g) => g.wanted.kind === 'comfort')
      .sort((a, b) => a.priority - b.priority);
    const room =
      goals.find((g) => g.room !== null)?.room ??
      houseTargetList(input.house).find((t) => t.kind === 'climate' && t.room !== null)?.room ??
      null;
    return {
      room,
      comfort: goals.find((g) => g.room === room) ?? goals.find((g) => g.room === null) ?? null,
    };
  }, [input]);
  const roomName = room ? (input?.rooms.get(room) ?? null) : null;
  const goal = input ? householdComfortGoal(input.plans?.goals ?? [], room) : null;
  const goalRow = comfort ? (view?.goals.find((g) => g.id === `goal:${comfort.goal}`) ?? null) : null;

  const retry = async () => {
    const rules = rulesHere?.rules;
    const [ok] = await Promise.all([read.retry(), rules?.isError ? rules.refetch() : null]);
    titleRef.current?.focus();
    say(ok ? w.state.fresh : w.state.error);
  };
  const preview =
    picking?.step === 'preview' && input ? householdPreferencePreview(input, room, picking.celsius) : null;
  const stamp = useStamp(read);
  const degrees = (n: number) => `${formatHomeNumber(n, 0, o.locale)} °C`;
  const close = () => setPicking(null);

  return (
    <div className={s.root} data-household-place="routines">
      <PlaceHead title={w.nav.routines} stamp={stamp} cached={read.cached} titleRef={titleRef} />
      {view ? <Banner read={read} w={w} onRetry={retry} /> : null}
      <AssistanceEntry o={o} />
      {read.status === 'lost' ? null : (
        <div className={x.part} data-household-part="routines">
          {/* Home's reply that it can't be reached is the page's, below: not said twice. */}
          <RoutinesList w={homeWords} quiet={read.status === 'error'} />
        </div>
      )}
      {view ? (
        <div className={x.more}>
          <div className={s.columns}>
            <Card
              title={w.routines.preferences}
              extra={<Tag tone="sage">{w.routines.private}</Tag>}
              data="preference"
            >
              <Row
                icon={Thermometer}
                tone="amber"
                title={roomName ?? w.routines.pickTitle}
                detail={view.preference}
              />
              {read.cached ? null : (
                <MoreButton
                  buttonRef={chooseRef}
                  onClick={() => setPicking({ step: 'pick', celsius: Math.round(goal?.maxC ?? 21) })}
                >
                  {w.act.choose}
                </MoreButton>
              )}
            </Card>
            <Card title={w.routines.goals} data="goals">
              {view.goals.length ? (
                <Rows rows={view.goals} base={base} />
              ) : (
                <p className={s.quiet}>{w.routines.noGoals}</p>
              )}
            </Card>
          </div>
          <details className={s.details} data-household-advanced="">
            <summary className={s.summary}>
              <Icon icon={SlidersHorizontal} size={20} />
              {w.routines.plans}
            </summary>
            <div className={s.advanced}>
              {view.plans.length ? (
                <Rows rows={view.plans} base={base} links={false} />
              ) : (
                <p className={s.quiet}>{w.routines.noPlans}</p>
              )}
              <p>{w.routines.advancedDetail}</p>
              <Row
                icon={History}
                title={w.routines.lastDecision}
                detail={w.routines.lastDecisionDetail}
                href={`${base}/activity`}
              />
            </div>
          </details>
        </div>
      ) : read.status === 'unknown' ? null : (
        // A Home box that doesn't answer the household's read has no goals to show, and asking again won't change it.
        <StateNotice read={read} w={w} onRetry={retry} />
      )}
      {read.status === 'lost' ? null : (
        <div className={x.part}>
          <RoutinesMore />
        </div>
      )}
      <Announcer said={said} />
      {picking ? (
        <Sheet
          open
          onClose={close}
          step={picking.step}
          returnTo={chooseRef}
          data={picking.step}
          title={picking.step === 'pick' ? w.routines.pickTitle : (preview?.title ?? '')}
          actions={
            picking.step === 'pick' ? (
              <>
                <Button onClick={close}>{w.act.cancel}</Button>
                <Button primary onClick={() => setPicking({ ...picking, step: 'preview' })}>
                  {w.act.preview}
                </Button>
              </>
            ) : (
              <Button primary onClick={close}>
                {w.act.done}
              </Button>
            )
          }
        >
          {picking.step === 'pick' ? (
            <>
              <p>{goalRow?.title ?? roomName ?? ''}</p>
              <div className={s.picker}>
                <Button
                  label={w.act.lower}
                  onClick={() =>
                    setPicking({ ...picking, celsius: householdPreferenceStep(picking.celsius, -1) })
                  }
                >
                  <Icon icon={Minus} size={20} />
                </Button>
                <output aria-live="polite" data-household-picked={picking.celsius}>
                  {degrees(picking.celsius)}
                </output>
                <Button
                  label={w.act.higher}
                  onClick={() =>
                    setPicking({ ...picking, celsius: householdPreferenceStep(picking.celsius, 1) })
                  }
                >
                  <Icon icon={Plus} size={20} />
                </Button>
              </div>
              <p>{w.routines.pickNote}</p>
            </>
          ) : preview ? (
            <>
              <p className={s.strong}>{preview.unsaved}</p>
              <Row
                icon={GLYPHS[preview.row.glyph]}
                tone={preview.row.tone}
                title={preview.row.title}
                detail={preview.row.detail}
              />
              {preview.conflict ? (
                <Notice icon={CircleAlert} data="conflict">
                  {preview.conflict}
                </Notice>
              ) : null}
              <p>{preview.note}</p>
            </>
          ) : null}
        </Sheet>
      ) : null}
    </div>
  );
}
