import type { TargetRequest } from '@whombat/home-api/v2';

/** A valid review might answer another tap. Bind it to everything the person asked for before offering Confirm. */
export function sameTargetRequest(asked: TargetRequest, got: TargetRequest): boolean {
  if (
    got.target !== asked.target ||
    got.revision !== asked.revision ||
    got.request !== asked.request ||
    got.proposal !== asked.proposal
  )
    return false;
  const want = asked.choice;
  const choice = got.choice;
  switch (want.kind) {
    case 'resume':
      return choice.kind === 'resume';
    case 'extend':
      return choice.kind === 'extend' && choice.seconds === want.seconds;
    case 'set':
      return (
        choice.kind === 'set' &&
        choice.seconds === want.seconds &&
        choice.intent.action === want.intent.action &&
        choice.intent.value === want.intent.value
      );
  }
}
