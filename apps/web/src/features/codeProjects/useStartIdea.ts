/**
 * Go on an idea (Whombat docs/decisions/projects-place.md): the roadmap's own Go ahead. Its approval when one waits,
 * else the plan card's start of its waiting step. Shared by Ideas and the roadmap.
 */
import { useDecideApproval, usePlanWrite } from '@whombat/client/react';
import type { CodeProjectIdea } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { useState } from 'react';
import { useToast } from '../../components/Toast';
import { type PlaceWords, pressFailed } from './parts';

/** Whether an idea can start now: its plan is drafted and something waits for the go. */
export function canStart(idea: CodeProjectIdea): boolean {
  return idea.drafted && (!!idea.approvalNumber || (!!idea.planId && !!idea.stepId));
}

export function useStartIdea(burrow: string, words: PlaceWords, onStarted: () => void) {
  const { t } = words;
  const toast = useToast();
  const decide = useDecideApproval(burrow);
  const startStep = usePlanWrite(api.plans.startStep);
  const [going, setGoing] = useState<string | null>(null);

  const go = async (idea: CodeProjectIdea) => {
    setGoing(idea.projectId);
    try {
      const r = idea.approvalNumber
        ? await decide.mutateAsync({ number: idea.approvalNumber, decision: 'approve' })
        : idea.planId && idea.stepId
          ? await startStep.mutateAsync({
              params: { burrow, planId: idea.planId, stepId: idea.stepId },
              body: {},
            })
          : null;
      if (r && r.status !== 'ok') throw Object.assign(new Error(r.status), { outcome: r });
      toast.show(t('cp.idea.started'));
      onStarted();
    } catch (err) {
      toast.show(pressFailed(err, t('cp.failed')));
    } finally {
      setGoing(null);
    }
  };

  return { go, going };
}
