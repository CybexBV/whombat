/**
 * Pausing Home while a real watering run is under way (Home API 2.58): the question that comes first, on the phone. A
 * pause holds back Home's own stop too, so “Stop and pause” stops the water, waits until nothing runs and then pauses.
 * Only pausing stays possible, and a rehearsal never asks.
 */
import { homeWorkflowReadyWords, homeWorkflowsWords } from '@whombat/client/home-box-app';
import { useHomeWaterPause } from '@whombat/client/home-box-app/react';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { useI18n } from '../../i18n';
import { CirclePause } from '../../ui/icons';
import { NoteLine } from './HomeWorkflowsParts';
import { HouseholdButton, HouseholdSheet, HouseholdText } from './householdParts';

/** The pause to call instead of pausing, and the question it may ask. */
export function useWaterPause(pause: () => void) {
  const here = useHomeBoxScope();
  const { rawLocale } = useI18n();
  const open = here?.state.phase === 'open' ? here.state : null;
  const minor = open?.api && open.api.major === 2 ? open.api.minor : 0;
  const water = useHomeWaterPause(open ? (here?.app ?? null) : null, minor, pause);
  const w = homeWorkflowReadyWords(rawLocale).pause;
  const cancel = homeWorkflowsWords(rawLocale).control.cancel;
  const { state } = water;
  return {
    ask: water.ask,
    question: (
      <HouseholdSheet
        visible={state.ask !== 'no'}
        icon={CirclePause}
        title={w.watering}
        close={cancel}
        onClose={water.cancel}
        actions={
          <>
            <HouseholdButton
              label={state.ask === 'stopping' ? w.stopping : w.stopAndPause}
              kind="primary"
              busy={state.ask === 'stopping'}
              onPress={() => void water.stopAndPause()}
              grow
            />
            <HouseholdButton label={w.pauseOnly} onPress={water.pauseOnly} grow />
            <HouseholdButton label={cancel} onPress={water.cancel} grow />
          </>
        }
      >
        <HouseholdText text={w.line} />
        {state.ask === 'asking' && state.stuck ? <NoteLine text={w.notStopped} warn /> : null}
      </HouseholdSheet>
    ),
  };
}
