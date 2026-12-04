/**
 * The one seam between the bank link and who it reads the bank through (docs/architecture/finance.md, “The bank
 * link”). Today that is the owner's own Ponto integration: its client ID and secret, sealed with the link like every
 * other connection the box signs into (never in the Vault), give a token that may only read. Ponto Connect through a
 * Whombat Link add-on reads the same data API with a token it holds instead, so it plugs in here without new screens or
 * another reader.
 */
import type { BankLinkProvider } from '@whombat/core';
import type { Services } from '../../services';
import { type FetchLike, PONTO_API, PontoReader, pontoToken } from './ponto';

/** What the link reads with: the accounts and their lines, as the provider holds them. */
export type BankLinkReader = PontoReader;

export interface BankLinkCredentials {
  clientId: string;
  clientSecret: string;
}

/** The seal's binding of each credential to its link (so one copied onto another row doesn't open). */
export const bankLinkAad = (linkId: string, part: 'client_id' | 'client_secret'): string =>
  `finance_bank_link:${linkId}:${part}`;

export function sealCredentials(
  services: Pick<Services, 'custody'>,
  linkId: string,
  c: BankLinkCredentials,
): { clientIdEnc: string; clientSecretEnc: string } {
  return {
    clientIdEnc: services.custody.seal(bankLinkAad(linkId, 'client_id'), c.clientId),
    clientSecretEnc: services.custody.seal(bankLinkAad(linkId, 'client_secret'), c.clientSecret),
  };
}

export function openCredentials(
  services: Pick<Services, 'custody'>,
  row: { id: string; clientIdEnc: string; clientSecretEnc: string },
): BankLinkCredentials {
  return {
    clientId: services.custody.open(bankLinkAad(row.id, 'client_id'), row.clientIdEnc),
    clientSecret: services.custody.open(bankLinkAad(row.id, 'client_secret'), row.clientSecretEnc),
  };
}

/** How the box reaches the provider; tests replace it with recorded answers. */
interface Reach {
  fetch: FetchLike;
  base: string;
}

const reaches = new WeakMap<object, Reach>();

/** Points a server's bank links at recorded answers instead of the provider (tests only). */
export function setBankLinkReach(services: object, reach: Reach): void {
  reaches.set(services, reach);
}

function reachOf(services: object): Reach {
  return reaches.get(services) ?? { fetch: (url, init) => fetch(url, init), base: PONTO_API };
}

/**
 * A reader for a link's credentials: refused (`BankLinkError`) when the provider refuses them or the token could start
 * payments, which the box never uses.
 */
export async function openReader(
  services: object,
  provider: BankLinkProvider,
  credentials: BankLinkCredentials,
): Promise<BankLinkReader> {
  switch (provider) {
    case 'ponto': {
      const { fetch, base } = reachOf(services);
      const { token } = await pontoToken(fetch, credentials, base);
      return new PontoReader(fetch, token, base);
    }
  }
}
