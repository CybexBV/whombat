/**
 * Where Whombat sends what belongs to Whombat Home (docs/decisions/product-apps.md): a home has its own app, so Whombat
 * never draws a home's pages. A home's row, a Home link or a Home notification that still reaches Whombat opens Home
 * at that home through its https link (`managed/homeProductLink.ts`): the Home app where it is installed, else Home in
 * the browser. Whombat's own page stays as it was underneath.
 */
import { type HomeProductTarget, openHomeProduct } from '../managed/homeProductLink';

type Open = (start: HomeProductTarget) => void;

/** Opens Whombat Home at a home (or its entry), from a Whombat's page. */
export function useOpenHomePages(): Open {
  return openHomeProduct;
}

/** The same way to Whombat Home, for what reaches Whombat from outside a page (a link, a tap). */
export const homePagesOver = {
  /** Opens Whombat Home there; always taken, so Whombat never opens a home's pages itself. */
  open(start: HomeProductTarget): boolean {
    openHomeProduct(start);
    return true;
  },
  /** Nothing to close: Whombat draws no home's pages over its own. */
  close(): void {},
};
