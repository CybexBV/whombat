/**
 * A room's Scenes widget in the screen editor (Home API 2.1): its words under *On a locked screen* and *Touching it on
 * the screen*, named after the room as Home names it.
 */
import { type DeskWidget, type DeskWidgetView, fillDeskWords, homeboxTarget } from '@whombat/client/desk';
import { homeRulesWords } from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import { useAppServices } from '../../../app/providers';
import { DESK_SCREENS_TEXT } from '../../../i18n/clientWords';
import { useLocaleWords } from '../../../i18n/words';
import e from './Editor.module.css';

const E = DESK_SCREENS_TEXT.editor;

/**
 * A room's scenes' *On a locked screen* or *Touching it on the screen*: its buttons work either way, a button sets its
 * scene and anywhere else opens every scene of the room, named as Home names it.
 */
export function ScenesField({
  widget,
  view,
  words,
}: {
  widget: DeskWidget;
  view: DeskWidgetView | undefined;
  words: 'locked' | 'touch';
}) {
  const W = useLocaleWords(homeRulesWords).widget;
  const { homeBox } = useAppServices();
  const overview = useHomeOverview(homeBox, true);
  const id = homeboxTarget(widget.ref)?.id ?? null;
  const named = overview.data?.floors.flatMap((f) => f.rooms).find((r) => r.id === id)?.name;
  const room = named ?? (view?.kind === 'homebox' ? view.side : undefined) ?? id ?? '';
  return (
    <div className={e.field}>
      <span className={e.fieldLabel}>{words === 'locked' ? E.lock : E.touch}</span>
      <span className={e.fieldHint}>{fillDeskWords(W[words], { room })}</span>
    </div>
  );
}
