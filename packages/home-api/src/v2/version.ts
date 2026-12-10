/**
 * Home API 2.0: a Home box shared by several people. The rule is 1.x's (`../version.ts`): the same major or no talk, a
 * minor only adds, both sides speak the lower minor. Major 2 changes who the Home box listens to: it keeps its own list
 * of people, each with several ways in, and checks every person itself. A Whombat no longer speaks for a person; it
 * carries that person's sealed session and does the jobs the owner allows. A 1.x Whombat or app and a 2.x Home box
 * refuse each other with `unsupported_version`, on every channel, in the first frame either side reads.
 */
import type { HomeApiVersion } from '../version.js';

export {
  formatHomeApiVersion,
  type HomeApiAgreement,
  HomeApiVersion,
  homeApiAgreement,
  parseHomeApiVersion,
  WhoMustUpdate,
} from '../version.js';

/**
 * This definition's version. Major 2 is the shared Home box: people with roles and ways in, invites, joining by the
 * letters with the owner's yes, the sealed app session and the jobs a linked Whombat may do. It keeps all of 1.2:
 * the home's pages, setting it up, its backups and control with the owner's pause. 2.1 adds rules and scenes the Home
 * box runs by itself (`rules.ts`), with the Home box as a doer of its own (`system`). 2.2 lets the owner choose the
 * release channel the Home box takes its updates from, Production or Beta (`updates.channel.set`). 2.3 is the Home box
 * without a Whombat: the letters on its app port on the home network (`ws://<address>:4792/letters`, so the person's
 * phone claims it directly) and the code that adds its own Link to the owner's Whombat account (`OwnLink.pending`).
 * 2.4 is the move from Home Assistant (`migration.ts`): a Whombat's own `ha.candidates` and `ha.handOver` for its owner, and
 * on the Home box `migration`, `migration.set`, `import.review`, `import.review.check`, `devices.place`, the daily match
 * score and why control is paused. 2.5 is your passkey on the Home box (`passkeys.ts`): the person's one passkey of
 * Whombat's opens it too, checked by the Home box itself, and lets their other phones and browsers in. 2.6 adds
 * passive-first network discovery (`discovery`, `discovery.scan`, `discovery.add`, `discovery.addManual`,
 * `discovery.ignore`), vendor `brand` slugs, Shelly Gen 4 + hardware ids, configurable Victron VE.Bus unit, and
 * direct home management (`place`, `place.set`, `floors.*`, `rooms.*`, `devices.update`, `devices.delete`). 2.7 is
 * remote help on the Home box (`remote-help.ts`): the owner lets Whombat support in for a while through the box's own
 * Link, confirmed with their passkey (`remoteHelp`, `remoteHelp.confirmBegin`, `remoteHelp.start`, `remoteHelp.stop`,
 * `remoteHelp.visits`, `remoteHelp.transcript`), and hears `remote_help` in `changed`.
 */
export const HOME_API: HomeApiVersion = { major: 2, minor: 7 };
