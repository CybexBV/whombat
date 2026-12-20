/** A home's saved place is an address only. Rebuild every parameter so links, editors and alert refs can't replay. */
import { HOME_BOX_TABS, HOME_SETTINGS_SECTIONS } from '../navigation/homeBoxPlaces';
import type { HomeOnlyRoute } from './homeOnly';

const id = (v: unknown): v is string =>
  typeof v === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,127}$/.test(v);
const page = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9-]{1,32}$/.test(v);

export function homePlace(
  box: string,
  route: { name: string; params?: object | undefined },
): HomeOnlyRoute | null {
  const params = route.params as Record<string, unknown> | undefined;
  if (!params || !box || (params.box ?? params.homeBox) !== box) return null;
  switch (route.name) {
    case 'HomeBox': {
      const tab = HOME_BOX_TABS.find((name) => name === params.tab);
      return {
        name: 'HomeBox',
        params: { box, ...(tab ? { tab } : page(params.page) ? { page: params.page } : {}) },
      };
    }
    case 'HomeRoom':
      return id(params.room) ? { name: 'HomeRoom', params: { homeBox: box, room: params.room } } : null;
    case 'HomeDevice':
      return id(params.device)
        ? { name: 'HomeDevice', params: { homeBox: box, device: params.device } }
        : null;
    case 'HomeRule':
      return id(params.rule) ? { name: 'HomeRule', params: { homeBox: box, rule: params.rule } } : null;
    case 'HomeBoxDashboard':
      return id(params.dashboard)
        ? {
            name: 'HomeBoxDashboard',
            params: { box, dashboard: params.dashboard, ...(page(params.page) && { page: params.page }) },
          }
        : null;
    case 'HomeBoxDashboards':
    case 'HomeBoxPeople':
      return { name: route.name, params: { box } };
    case 'HomeBoxSettings': {
      const section = HOME_SETTINGS_SECTIONS.find((name) => name === params.section);
      return { name: route.name, params: { box, ...(section && { section }) } };
    }
    case 'HomeBoxAssistant':
      return params.setup ? null : { name: 'HomeBoxAssistant', params: { box } };
    default:
      return null;
  }
}
