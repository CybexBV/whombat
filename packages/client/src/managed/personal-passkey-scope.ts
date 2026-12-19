/**
 * Which boxes of your passkey's list an app opens when it signs in. One signed list names every Whombat and every Home
 * box the passkey opens. The Whombat app opens Whombats and the Home app opens Home boxes; neither lets its key in at the
 * other product's boxes, except the boxes the person approved for one integration just now.
 *
 * A box's kind comes from what the device saw itself first (a Whombat it was let in to, a Home box on its own Home list),
 * then control's word (`homeBoxes`, a hint control isn't trusted with beyond this). A box nobody can name is tried only
 * as the asking app's own kind and never as the other one: a Whombat can't open a Home session and a Home box can't
 * take a Whombat enrolment, so a wrong guess opens nothing. Lists from before Home boxes name only Whombats, so the
 * Whombat app reports such a box like any Whombat; the Home app leaves one it couldn't open as skipped, since it may well
 * be a Whombat.
 *
 * The list itself is never cut down to the app's own boxes: the app keeps and edits the whole signed list, so a
 * later revision still names every box the other app opens.
 */
import type { AppProduct } from './app-product';

/** What the app signing in is, and what the person approved besides. */
export interface PersonalSignInScope {
  /** The app signing in: it opens only its own product's boxes. */
  app: AppProduct;
  /**
   * Boxes of the other product the person approved opening in this app for one integration (on the web's Home pages,
   * the Whombat they picked for Ask Whombat or for the Home Assistant move), by PeerId. Only boxes the signed list
   * names count. Leave it out everywhere else.
   */
  integration?: readonly string[];
  /**
   * Only these boxes of the list open, by PeerId; every other box is left closed whatever its kind. Connecting the
   * assistant a person picked for a home sets it to that one Whombat, so the touch opens no unrelated session.
   */
  only?: readonly string[];
}

/** A box's kind as this device can tell it. */
export type PersonalBoxKind = 'whombat' | 'homebox' | 'unknown';

/** What the device and control said about the list's boxes. */
export interface PersonalBoxKnowledge {
  /** Control's `homeBoxes` with the list: a hint. */
  saidHome?: Iterable<string>;
  /** The Home boxes this device keeps itself (its own Home list). */
  knownHome?: Iterable<string>;
  /** The Whombats this device was let in to itself. */
  knownWhombats?: Iterable<string>;
}

/** How a sign-in treats one box of the list. */
export type PersonalBoxAction =
  /** Enrol this device's key there as at a Whombat, and nothing else. */
  | 'whombat'
  /** Open a Home session there with the touch, and nothing else. */
  | 'home'
  /** Today's unscoped sign-in: as a Whombat, and as a Home box when that fails and its address is known. */
  | 'whombat_then_home'
  /** The other product's box: left closed. */
  | 'skip';

/** A box of the list this app left closed. */
export interface PersonalSignInSkip {
  appliance: string;
  host: string | null;
  /** Its kind: the other product's, or `unknown` for one the Home app tried but couldn't open. */
  kind: PersonalBoxKind;
}

const has = (set: Iterable<string> | undefined, peer: string) => (set ? new Set(set).has(peer) : false);

/**
 * The kind of `appliance`: what this device saw itself wins over control's hint, and a box the device saw as both (it
 * can't be) is `unknown`.
 */
export function personalBoxKind(appliance: string, knowledge: PersonalBoxKnowledge): PersonalBoxKind {
  const home = has(knowledge.knownHome, appliance);
  const whombat = has(knowledge.knownWhombats, appliance);
  if (home && whombat) return 'unknown';
  if (home) return 'homebox';
  if (whombat) return 'whombat';
  return has(knowledge.saidHome, appliance) ? 'homebox' : 'unknown';
}

/**
 * How a sign-in in `scope` treats a box of `kind`. Without a scope (the combined web) every box opens as before. A box
 * targeted by an assistant sign-in can only open as a Whombat. With `only`, a box it doesn't name stays closed.
 */
export function personalBoxAction(
  kind: PersonalBoxKind,
  scope: PersonalSignInScope | null | undefined,
  appliance?: string,
): PersonalBoxAction {
  if (scope?.only && (appliance === undefined || !scope.only.includes(appliance))) return 'skip';
  const approved = scope && appliance !== undefined && (scope.integration ?? []).includes(appliance);
  // The chosen assistant may have been reclassified since discovery. Never fall back to a Home session here.
  if (scope?.only && approved && scope.app === 'home') return kind === 'homebox' ? 'skip' : 'whombat';
  if (!scope || approved)
    return kind === 'homebox' ? 'home' : kind === 'whombat' && scope ? 'whombat' : 'whombat_then_home';
  if (scope.app === 'home') return kind === 'whombat' ? 'skip' : 'home';
  return kind === 'homebox' ? 'skip' : 'whombat';
}

/** Whether a box opens in an app scoped to `scope`: the boxes a sign-in may let this device in at. */
export function personalBoxOpens(
  appliance: string,
  knowledge: PersonalBoxKnowledge,
  scope: PersonalSignInScope | null | undefined,
): boolean {
  return personalBoxAction(personalBoxKind(appliance, knowledge), scope, appliance) !== 'skip';
}
