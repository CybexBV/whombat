import { useTheAgent } from '@whombat/client/react';
import type { PlanStep } from '@whombat/core/domain';
import { usePlanActions } from '../plans/usePlanActions';
import { PlanCard, type PlanCardProps } from './PlanCard';

/**
 * The plan card in a thread, with “Go ahead” on a step the agent stopped at for the person's word. A member sees the
 * plan and its steps only: the plan, its canvas and its work are the owner's to open and carry on.
 */
export function PlanCardContainer({
  burrow,
  member,
  ...props
}: Omit<PlanCardProps, 'onGoAhead' | 'goingAhead'> & { burrow: string; member: boolean }) {
  const actions = usePlanActions(burrow);
  const { words } = useTheAgent(burrow);
  const goingAhead = actions.pending?.startsWith('retry:') ? actions.pending.slice('retry:'.length) : null;
  const goAhead = (step: PlanStep) => void actions.start(props.plan, step, 'retry');
  if (member)
    return (
      <PlanCard
        plan={props.plan}
        principals={props.principals}
        planHref={null}
        canvas={false}
        assistant={words.name}
      />
    );
  return <PlanCard {...props} onGoAhead={goAhead} goingAhead={goingAhead} assistant={words.name} />;
}
