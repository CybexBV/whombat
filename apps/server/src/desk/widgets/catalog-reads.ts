/**
 * What *Add a widget* reads before it lists (`desk.widgets`, and the widgets a new page asks for): the fleet, the
 * things' and accounts' groups, the widgets made for Home and a paired Home box's first room and door, side by side,
 * none of them failing the list. `catalog.ts` makes the groups of what they read.
 */
import type { DeskCatalogGroup, DeskWidgetRef } from '@whombat/core';
import type { SessionPrincipal } from '../../managed/trust';
import type { Services } from '../../services';
import { CALM_SOURCE_WAIT_MS } from '../calm';
import { deskFleet } from '../glance';
import type { AskedWidget } from '../screen-pages';
import { type AccountWidgets, isAccountRef } from './accounts';
import { deskCatalog, homeWidgetsGroup, ownGroup, serverGroups } from './catalog';
import { type ScreenHomeWidget, screenHomeWidgets } from './home';
import {
  type HomeboxPort,
  homeboxGroup,
  homeboxGroupFor,
  homeboxHasScenes,
  homeboxLang,
  homeboxTargets,
} from './homebox';
import type { ThingWidgets, WidgetCtx } from './types';

/** Where the groups come from: the things' and accounts' widgets and the paired Home box, if any. */
export interface CatalogReads {
  things: ThingWidgets;
  accounts: AccountWidgets;
  homeBox?: HomeboxPort | null | undefined;
}

const noHomeWidgets = () => [] as ScreenHomeWidget[];

/** Everything *Add a widget* lists (`desk.widgets` without a thing); `principal` is who asks the Home box. */
export async function widgetCatalog(
  services: Services,
  ctx: WidgetCtx,
  principal: SessionPrincipal,
  reads: CatalogReads,
): Promise<DeskCatalogGroup[]> {
  const warn = (what: string) => (err: unknown) => {
    services.log.warn({ err: String(err) }, `desk: the ${what}’ widgets weren’t listed`);
    return [] as DeskCatalogGroup[];
  };
  const { homeBox } = reads;
  const [fleet, things, accounts, widgets, homebox] = await Promise.all([
    deskFleet(services, ctx.viewer.burrowId, CALM_SOURCE_WAIT_MS).catch(() => null),
    reads.things.groups(ctx).catch(warn('things')),
    reads.accounts.groups(ctx).catch(warn('accounts')),
    screenHomeWidgets(services.db, ctx.viewer.principal, ctx.now).catch(noHomeWidgets),
    homeBox?.isPaired()
      ? homeboxTargets(homeBox, principal, homeboxLang(ctx.locale)).catch(() => ({ room: null, door: null }))
      : null,
  ]);
  return deskCatalog({
    assistant: ctx.assistant,
    fleet,
    things,
    accounts,
    widgets,
    homebox: homebox ? homeboxGroup(homebox, ctx.locale, { scenes: homeboxHasScenes(homeBox) }) : null,
    locale: ctx.locale ?? null,
  });
}

/**
 * What *Add a widget* offers for the widgets asked: Whombat's own always, the servers when one is asked, each thing
 * and account asked (its page read now) and Home's widgets when one is asked.
 */
export async function askedCatalog(
  services: Services,
  ctx: WidgetCtx,
  asked: readonly AskedWidget[],
  reads: CatalogReads,
): Promise<DeskCatalogGroup[]> {
  const refs = [...new Set(asked.flatMap((w) => (w.ref ? [w.ref] : [])))].slice(0, 24);
  const things = refs.filter((r) => /^(connection|device|account):/.test(r));
  const warn = (what: string) => (err: unknown) => {
    services.log.warn({ err: String(err) }, `desk: ${what} weren’t listed for a new page`);
    return [] as DeskCatalogGroup[];
  };
  const [fleet, thingGroups, homeWidgets] = await Promise.all([
    refs.some((r) => r.startsWith('server:'))
      ? deskFleet(services, ctx.viewer.burrowId, CALM_SOURCE_WAIT_MS).catch(() => null)
      : null,
    Promise.all(
      things.map((ref) =>
        (isAccountRef(ref as DeskWidgetRef)
          ? reads.accounts.groups(ctx, ref as DeskWidgetRef)
          : reads.things.groups(ctx, ref as DeskWidgetRef)
        ).catch(warn(ref)),
      ),
    ),
    refs.some((r) => r.startsWith('widget:'))
      ? screenHomeWidgets(services.db, ctx.viewer.principal, ctx.now).catch(noHomeWidgets)
      : noHomeWidgets(),
  ]);
  const home = homeWidgetsGroup(homeWidgets, ctx.assistant, ctx.locale);
  const homebox = reads.homeBox?.isPaired() ? homeboxGroupFor(refs, ctx.locale) : null;
  return [
    ownGroup(ctx.assistant, ctx.locale),
    ...serverGroups(fleet, ctx.locale),
    ...thingGroups.flat(),
    ...(home ? [home] : []),
    ...(homebox ? [homebox] : []),
  ];
}
