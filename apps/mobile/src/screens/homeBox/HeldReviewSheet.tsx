/**
 * Home's review of a control it held, on the phone (Home API 2.46; `@whombat/client/home-box-app`'s `heldReview`): a
 * switch, slider or Stop anywhere in the Home section that would replace someone's choice sends nothing, and this sheet
 * shows Home's current and proposed ends with Confirm, the way a pilot room reviews a light. Only Confirm sends it;
 * Cancel leaves the other choice as it is. Every Home screen's scope (`HomeBoxScope`) has one; the screen in front takes
 * the review, so it shows once. An Ask me connector setting's review names the setting and its exact choice instead of
 * the ends.
 */

import { type HeldReviewView, homeDeviceTimeZone, homeRoomWords } from '@whombat/client/home-box-app';
import { useHeldReview } from '@whombat/client/home-box-app/react';
import type { LucideIcon } from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useBurrowTimeZone } from '../../data/BurrowProvider';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { useI18n } from '../../i18n';
import { type AppNavigation, useAppNavigation } from '../../navigation/appNavigation';
import { Blinds, Power, Square } from '../../ui/icons';
import { Sheet } from '../../ui/sheet';
import { Ends, Frame, Hint } from './RoomPilotSheets';
import { PilotActions, PilotButton } from './roomPilotParts';

/**
 * The review's mark by what its control does: only a blind has a position and a Stop, so the blind's mark Home's rooms
 * show and the Stop button's square. A switch and anything else keeps the power mark.
 */
const HELD_MARKS: Partial<Record<HeldReviewView['action'], LucideIcon>> = { position: Blinds, stop: Square };

/**
 * What a screen reader hears on Confirm: the review's title (Confirm's own word and the device), and for an Ask me
 * setting also the setting and the exact choice the review shows, so the very value is what is confirmed.
 */
const confirmSpoken = (view: HeldReviewView): string =>
  view.rows ? [view.title, ...view.rows.map(([, value]) => value)].join(' · ') : view.title;

export function HomeHeldReviewHere({ here }: { here: HomeBoxHere }) {
  // The scope also draws without a burrow (a demo home): then the phone's own time zone.
  const { rawLocale } = useI18n();
  const zone = useBurrowTimeZone();
  const o = useMemo(() => ({ locale: rawLocale, timeZone: zone ?? homeDeviceTimeZone() }), [rawLocale, zone]);
  const w = homeRoomWords(o.locale);
  const held = useHeldReview(here.app, o, useInFront());
  // The last review stays drawn while the sheet slides away.
  const last = useRef(held.view);
  if (held.view) last.current = held.view;
  const view = held.view ?? last.current;
  // Nothing is drawn until Home first holds a control.
  if (!view) return null;
  return (
    <Sheet
      visible={held.view !== null}
      onClose={held.cancel}
      label={view.title}
      closeLabel={w.act.close}
      dismissible={!held.busy}
      maxHeight="90%"
    >
      <Frame
        icon={HELD_MARKS[view.action] ?? Power}
        title={view.title}
        sub={view.sub}
        close={w.act.close}
        onClose={held.cancel}
      >
        <Ends
          rows={
            view.rows ?? [
              [w.review.resumes, view.current],
              [w.review.after, view.proposed],
            ]
          }
        />
        <Hint text={view.hint} />
        <PilotActions top={24}>
          <PilotButton label={w.act.cancel} onPress={held.cancel} grow disabled={held.busy} />
          <PilotButton
            label={view.confirm}
            spoken={confirmSpoken(view)}
            kind="primary"
            grow
            busy={held.busy}
            disabled={held.busy}
            onPress={() => void held.confirm()}
          />
        </PilotActions>
      </Frame>
    </Sheet>
  );
}

/**
 * Whether this screen is the one in front: every Home screen has its own scope, and only the one in front takes Home's
 * review (iOS shows no sheet over a screen behind another). A navigation that can't say counts as in front.
 */
function useInFront(): boolean {
  const navigation: Partial<Pick<AppNavigation, 'isFocused' | 'addListener'>> = useAppNavigation();
  const [inFront, setInFront] = useState(() => navigation.isFocused?.() ?? true);
  useEffect(() => {
    if (!navigation.isFocused || !navigation.addListener) return;
    setInFront(navigation.isFocused());
    const focus = navigation.addListener('focus', () => setInFront(true));
    const blur = navigation.addListener('blur', () => setInFront(false));
    return () => {
      focus();
      blur();
    };
  }, [navigation]);
  return inFront;
}
