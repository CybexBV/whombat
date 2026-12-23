/**
 * What the bring-along hooks need on the web: the person's Whombats with the sessions the app holds, this browser's key
 * there, and its passkeys. A page without a Whombat behind it (Home alone) has none of them, and offers nothing.
 */

import { useNavigate } from '@tanstack/react-router';
import {
  BRING_PASSKEY_PAGE,
  type BringPasskeys,
  type BringWay,
  type ConnectorLogo,
  connectorLogo,
  homeBoxName,
} from '@whombat/client/home-box-app';
import type { BringProps } from '@whombat/client/home-box-app/react';
import { useMemo } from 'react';
import { useWebI18n } from '../../../i18n/provider';
import { PASSKEYS, webAuthnExists } from '../../../managed/passkeyEnv';
import type { HomeBoxHere } from '../context';
import { useHomeAskChats } from '../HomeQuestion';
import { pageHomePasskeyRpId } from '../passkey';

export function useWebBring(here: HomeBoxHere, enabled = true) {
  const chats = useHomeAskChats(here, enabled);
  const { locale } = useWebI18n();
  const given = here.hub.bring ?? null;
  const passkeys = useMemo(
    (): BringPasskeys => ({
      ...(given?.passkeys ?? {
        platform: webAuthnExists() ? PASSKEYS : null,
        rpId: pageHomePasskeyRpId() as NonNullable<BringPasskeys['rpId']>,
      }),
      page: BRING_PASSKEY_PAGE,
    }),
    [given],
  );
  const props: BringProps = {
    here,
    homeName: homeBoxName(here.entry),
    sources: chats.sources(),
    endpoint: chats.local ? (chats.local.devicePeerId ?? null) : (given?.endpoint ?? null),
    passkeys,
    locale,
    enabled,
  };
  return { props, chats };
}

/** The logo of a connector by its id alone, where its page isn't open. */
export const logoOfFamily = (family: string): ConnectorLogo =>
  connectorLogo({ id: family, brand: BRANDS[family] ?? family.replace(/^c-/, '') });
/** Where the maker's name isn't the connector's own. */
const BRANDS: Readonly<Record<string, string>> = { 'c-victron-charger': 'charger' };

/** Where the one step left is done: a page of Home, or one of the person's Whombat. */
export function useBringWay(here: HomeBoxHere) {
  const navigate = useNavigate();
  const { local } = useHomeAskChats(here);
  const whombat = (device: string, path: string) => {
    // On a Whombat's own address its pages are this very app.
    if (local) void navigate({ to: path } as never);
    else here.hub.openWhombat(device, path);
  };
  return (way: BringWay, family: string) => {
    if (way.to === 'whombat') return whombat(way.device, '/settings?tab=connections');
    if (way.to === 'passkey') return whombat(way.device, way.path);
    const search =
      way.to === 'connection' ? { connector: family, way: 'connection' } : { connector: way.family };
    const ref =
      way.to === 'connection' ? { saved: way.connection } : way.address ? { address: way.address } : {};
    void navigate({ to: `${here.base}/connectors`, search, state: { homeConnect: ref } } as never);
  };
}
