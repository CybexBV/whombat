/**
 * Routines on a Home box at Home API 2.13 (docs/design-handoff/home-everywhere/, `?view=routines`): the person's own
 * preference (private) and the household's goals before the Home box's routines, then Advanced rules with what Home
 * plans and the way to the existing Automations. Home 2.13 has no call that saves a household preference, so choosing a
 * temperature only previews it: the preview says nothing was saved, notes a conflict with the household's goal, and
 * ends with Done. There is never a Save here. Where the app was handed optional help, its own cards come first
 * (`AssistanceEntry`).
 */
import { formatHomeNumber, type HomeViewOptions, homeRulesWords } from '@whombat/client/home-box';
import {
  householdComfortGoal,
  householdPreferencePreview,
  householdPreferenceStep,
  householdRoutineRow,
  householdRoutinesView,
  houseTargetList,
} from '@whombat/client/home-box-app';
import { CircleAlert, History, Minus, Plus, SlidersHorizontal, Thermometer } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';
import { useHomeBase } from '../homeBoxApp/context';
import { AssistanceEntry } from './AssistanceEntry';
import s from './Household.module.css';
import { useHomeRulesHere } from './homeRulesContext';
import {
  Announcer,
  Banner,
  Button,
  Card,
  GLYPHS,
  More,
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

export function HouseholdRoutines({ o }: { o: HomeViewOptions }) {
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
  const routines = useMemo(
    () =>
      (rulesHere?.rules.data?.rules ?? []).map((r) =>
        householdRoutineRow({ id: r.rule, name: r.name, enabled: r.on }, o.locale),
      ),
    [rulesHere?.rules.data, o.locale],
  );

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
    const ok = await read.retry();
    titleRef.current?.focus();
    say(ok ? w.state.fresh : w.state.error);
  };
  const preview =
    picking?.step === 'preview' && input ? householdPreferencePreview(input, room, picking.celsius) : null;
  const empty = view && !view.goals.length && !view.plans.length && !routines.length;
  const stamp = useStamp(read);
  const degrees = (n: number) => `${formatHomeNumber(n, 0, o.locale)} °C`;
  const close = () => setPicking(null);

  return (
    <div className={s.root} data-household-place="routines">
      <PlaceHead title={w.nav.routines} stamp={stamp} cached={read.cached} titleRef={titleRef} />
      {view ? <Banner read={read} w={w} onRetry={retry} /> : null}
      <AssistanceEntry o={o} />
      {!view || empty ? (
        <StateNotice read={read} w={w} empty={empty ? w.empty.routines : null} onRetry={retry} />
      ) : (
        <>
          <div className={s.columns}>
            <div className={s.column}>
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
            <div className={s.column}>
              <Card title={w.routines.routines} data="routines">
                {routines.length ? (
                  <Rows rows={routines} base={base} />
                ) : (
                  <p className={s.quiet}>{w.routines.noRoutines}</p>
                )}
              </Card>
            </div>
          </div>
          <details className={s.details} data-household-advanced="">
            <summary className={s.summary}>
              <Icon icon={SlidersHorizontal} size={20} />
              {w.act.advanced}
            </summary>
            <div className={s.advanced}>
              <h3>{w.routines.plans}</h3>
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
              <More href={`${base}/automations`}>{homeRulesWords(o.locale).tab.label}</More>
            </div>
          </details>
        </>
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
