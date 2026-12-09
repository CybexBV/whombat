/**
 * Side-effect-free entry for `@whombat/client` runtime i18n helpers.
 * `clientTree` reads each area's own catalog directly; `clientTranslator`/`tClient`/`tpClient` read only flat keys.
 * The full merged `EN`/`NL` catalogs (including every `./messages/` word tree) live in `./catalogFull` so bundlers
 * never pull unused screen catalogs into the boot bundle.
 */
export {
  CLIENT_EN as EN,
  CLIENT_NL as NL,
  type ClientMessageKey,
  clientTranslator,
  tClient,
  tpClient,
} from './catalogFlat';
export { clientTree } from './tree';
