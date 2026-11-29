/**
 * Dusty's card of the server or connection a chat card or an Inbox item is about (painted-dusty.md), small. Nothing
 * when the app doesn't hold that thing, or it has no picture (a device).
 */
import { DustyCard } from './DustyCard';
import { useThingCard } from './useThingCard';

export function ThingPicture({ id }: { id: string | null | undefined }) {
  const card = useThingCard()(id);
  return card ? <DustyCard card={card} small /> : null;
}
