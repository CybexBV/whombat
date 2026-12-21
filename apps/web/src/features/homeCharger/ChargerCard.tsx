/**
 * A car charger as one card, whoever made it: what leads, the drawing and three facts, with how Home charges the car
 * under them. The whole card opens the modal with this charge, the plan and the past months; the choice sits above that button.
 */
import { type ChargerMode, homeChargerWords } from '@whombat/client/home-box-app';
import { type HomeChargerPlace, useHomeCharger } from '@whombat/client/home-box-app/react';
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { type ChargerOpen, HomeChargerModal } from './ChargerModal';
import { SceneCard } from './ChargerScene';
import { ChargerTile, ChipOf, ChoiceNote, Facts, Lead, Modes } from './chargerParts';
import s from './HomeCharger.module.css';

export function ChargerCard({ place }: { place: HomeChargerPlace }) {
  const state = useHomeCharger(place);
  const [opened, setOpened] = useState<ChargerOpen | null>(null);
  const { view, charger, read } = state;
  const w = homeChargerWords(place.o.locale);
  if (!view || !charger) {
    if (read.data) return <p className={s.quiet}>{w.none}</p>;
    if (!read.isError) return null;
    return (
      <p className={s.quiet} role="alert">
        {state.failed}
        <Button size="sm" onClick={() => void read.refetch()}>
          {w.retry}
        </Button>
      </p>
    );
  }
  const { choice } = view;
  const pick = (mode: ChargerMode) => {
    state.forget();
    if (mode === choice.mode) return;
    // Cheapest needs to know how much and when: the first time, the Plan tab asks.
    if (mode === 'cheapest' && !charger.control.goal) setOpened({ tab: 'plan', choosing: true });
    else state.choose({ mode });
  };
  return (
    <>
      <article className={s.card} data-home-charger={view.stage}>
        <button
          type="button"
          className={s.hit}
          aria-label={view.open}
          aria-haspopup="dialog"
          onClick={() => setOpened({})}
        />
        <header className={s.head}>
          <ChargerTile view={view} />
          <div className={s.names}>
            <h3>{view.name}</h3>
            {view.room ? <small>{view.room}</small> : null}
          </div>
          <span className={s.end}>
            <ChipOf chip={view.chip} />
            <span className={s.more} aria-hidden="true">
              <Icon icon={ChevronRight} size={18} />
            </span>
          </span>
        </header>
        <div className={s.bay}>
          <Lead lead={view.lead} />
          <SceneCard scene={view.scene} className={s.scene} />
        </div>
        <Facts facts={view.facts.slice(0, 3)} />
        <div className={s.choice}>
          {choice.titled ? <span className={s.label}>{choice.title}</span> : null}
          <Modes choice={choice} state={state} onPick={pick} />
          <ChoiceNote wait={choice.wait} error={opened ? null : state.error} />
        </div>
      </article>
      <HomeChargerModal place={place} opened={opened} onClose={() => setOpened(null)} />
    </>
  );
}
