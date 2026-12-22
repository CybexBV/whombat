/**
 * Pausing Home while a real watering run is under way (Home API 2.58): the question that comes first, on the web. A pause
 * holds back Home's own stop too, so “Stop and pause” stops the water, waits until nothing runs and then pauses. Only
 * pausing stays possible, and a rehearsal never asks.
 */
import { homeWorkflowReadyWords, homeWorkflowsWords } from '@whombat/client/home-box-app';
import { useHomeWaterPause } from '@whombat/client/home-box-app/react';
import { currentLocale } from '../../i18n/provider';
import { useHomeBoxHere } from '../homeBoxApp/context';
import { Button, Sheet } from './householdParts';

/** The pause to call instead of pausing, and the question it may ask. */
export function useWaterPause(pause: () => void) {
  const here = useHomeBoxHere();
  const open = here?.state.phase === 'open' ? here.state : null;
  const minor = open && open.api.major === 2 ? open.api.minor : 0;
  const water = useHomeWaterPause(open ? (here?.app ?? null) : null, minor, pause);
  const w = homeWorkflowReadyWords(currentLocale()).pause;
  const { state } = water;
  return {
    ask: water.ask,
    question: (
      <Sheet
        open={state.ask !== 'no'}
        onClose={water.cancel}
        title={w.watering}
        data="water-pause"
        actions={
          <>
            <Button onClick={water.cancel}>{homeWorkflowsWords(currentLocale()).control.cancel}</Button>
            <Button onClick={water.pauseOnly}>{w.pauseOnly}</Button>
            <Button primary onClick={() => void water.stopAndPause()} disabled={state.ask === 'stopping'}>
              {state.ask === 'stopping' ? w.stopping : w.stopAndPause}
            </Button>
          </>
        }
      >
        <p>{w.line}</p>
        {state.ask === 'asking' && state.stuck ? <p role="alert">{w.notStopped}</p> : null}
      </Sheet>
    ),
  };
}
