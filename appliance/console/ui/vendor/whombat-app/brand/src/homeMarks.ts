/**
 * Smart-home vendor marks for Whombat Home (Home API 2.5, docs/decisions/home.md): drawn locally as SVGs so offline
 * Home boxes and apps never fetch icons from a CDN.
 *
 * Victron Energy (`victron`, `victron_evcs`), Home Assistant (`homeassistant`), and ESPHome (`esphome`) already live
 * in `connectionMarks.ts`. Here we add Shelly, Philips Hue, Sonos, and Zigbee from Simple Icons 16 (CC0-1.0,
 * unchanged 24-unit geometry; trademarks stay their owners'). Matter's symbol comes from the Connectivity Standards
 * Alliance's logo (black, so `currentColor`) and HomeWizard's bolt from homewizard.com's own logo (its lime-to-blue
 * gradient as one colour, since a mark holds no gradient). KNX and Menerga resolve to `null` until their brand
 * trademark terms are cleared, and a P1 meter port has no maker, so the apps render the meter's plain icon instead.
 * Home Connect, the online accounts' provider, has no mark on purpose: its maker allows its logo in an app only with
 * written consent Whombat doesn't have, so an account shows its status icon and names Home Connect in words
 * (`assets/marks/SOURCES.md`, “Not drawn”, keeps the evidence). Draw it only once that consent is given.
 */
import type { BrandMarkDefinition, BrandMarkName } from './marks.js';

export const HOME_MARKS = ['shelly', 'philips_hue', 'sonos', 'zigbee', 'matter', 'homewizard'] as const;
export type HomeMarkName = (typeof HOME_MARKS)[number];

const simpleMark = (name: string, fill: string, d: string): BrandMarkDefinition => ({
  name,
  viewBox: '0 0 24 24',
  shapes: [{ fill, d }],
});

export const HOME_MARK_DEFINITIONS: Record<HomeMarkName, BrandMarkDefinition> = {
  shelly: simpleMark(
    'Shelly',
    '#4495D1',
    'M12 0C5.373 0 0 5.373 0 12a12 12 0 0 0 .033.88c1.07-.443 2.495-.679 4.322-.679h5.762c-.167.61-.548 1.087-1.142 1.436-.532.308-1.14.463-1.823.463h-.927c-.89 0-1.663.154-2.32.463-.859.403-1.286 1-1.286 1.789 0 .893.59 1.594 1.774 2.1a7.423 7.423 0 0 0 2.927.581c1.318 0 2.416-.29 3.297-.867 1.024-.664 1.535-1.616 1.535-2.857 0-.854-.325-2.08-.976-3.676-.65-1.597-.975-2.837-.975-3.723 0-2.79 2.305-4.233 6.916-4.324.641-.01 1.337-.005 1.916-.004.593 0 1.144.05 1.66.147A12 12 0 0 0 12 0zm4.758 5.691c-1.206 0-1.809.502-1.809 1.506 0 .514.356 1.665 1.067 3.451.71 1.787 1.064 3.186 1.064 4.198 0 2.166-1.202 3.791-3.607 4.875-1.794.797-3.892 1.197-6.297 1.197-1.268 0-2.442-.114-3.543-.316A12 12 0 0 0 12 24c6.627 0 12-5.373 12-12a12 12 0 0 0-.781-4.256 3.404 3.404 0 0 1-.832.77h-4.371l1.425-2.828a299.94 299.94 0 0 0-2.683.005Z',
  ),
  philips_hue: simpleMark(
    'Philips Hue',
    '#0065D3',
    'M20.672 9.6c-2.043 0-3.505 1.386-3.682 3.416h-.664c-.247 0-.395.144-.395.384 0 .24.148.384.395.384h.661c.152 2.09 1.652 3.423 3.915 3.423.944 0 1.685-.144 2.332-.453.158-.075.337-.217.292-.471a.334.334 0 0 0-.15-.242c-.104-.065-.25-.072-.422-.02a7.93 7.93 0 0 0-.352.12c-.414.146-.771.273-1.599.273-1.75 0-2.908-1.023-2.952-2.605v-.025h5.444c.313 0 .492-.164.505-.463v-.058C23.994 9.865 21.452 9.6 20.672 9.6zm2.376 3.416h-5l.004-.035c.121-1.58 1.161-2.601 2.649-2.601 1.134 0 2.347.685 2.347 2.606zM9.542 10.221c0-.335-.195-.534-.52-.534s-.52.2-.52.534v2.795h1.04zm4.29 3.817c0 1.324-.948 2.361-2.16 2.361-1.433 0-2.13-.763-2.13-2.333v-.282h-1.04v.34c0 2.046.965 3.083 2.868 3.083 1.12 0 1.943-.486 2.443-1.445l.02-.036v.861c0 .334.193.534.519.534.325 0 .52-.2.52-.534v-2.803h-1.04zm.52-4.351c-.326 0-.52.2-.52.534v2.795h1.04v-2.795c0-.335-.195-.534-.52-.534zM3.645 9.6c-1.66 0-2.31 1.072-2.471 1.4l-.135.278V7.355c0-.347-.199-.562-.52-.562-.32 0-.519.215-.519.562v5.661h1.039v-.015c0-1.249.72-2.592 2.304-2.592 1.29 0 2.001.828 2.001 2.332v.275h1.04v-.246c0-2.044-.973-3.17-2.739-3.17zM0 16.558c0 .347.199.563.52.563.32 0 .519-.216.519-.563v-2.774H0zm5.344 0c0 .347.2.563.52.563s.52-.216.52-.563v-2.774h-1.04z',
  ),
  sonos: simpleMark(
    'Sonos',
    'currentColor',
    'M12.988 12.36l-2.813-2.634v4.429h.837V11.7l2.813 2.633V9.905h-.837zM6.464 9.665A2.3 2.3 0 0 0 4.13 12c0 1.257 1.077 2.334 2.334 2.334A2.3 2.3 0 0 0 8.798 12a2.3 2.3 0 0 0-2.334-2.334m0 3.83A1.482 1.482 0 0 1 4.968 12c0-.838.658-1.496 1.496-1.496S7.96 11.162 7.96 12s-.658 1.496-1.496 1.496M2.694 12c-.24-.18-.54-.3-.958-.419-.838-.24-.838-.479-.838-.598 0-.24.299-.48.718-.48.36 0 .658.18.778.24l.06.06.658-.479-.06-.06s-.538-.598-1.436-.598c-.419 0-.838.12-1.137.359-.3.24-.479.598-.479.958s.18.718.479.957c.24.18.538.3.957.42.838.239.838.478.838.598 0 .239-.299.478-.718.478-.359 0-.658-.18-.778-.239l-.06-.06-.658.479.06.06s.538.598 1.436.598c.42 0 .838-.12 1.137-.359.3-.24.48-.598.48-.957 0-.36-.18-.659-.48-.958m14.843-2.334A2.3 2.3 0 0 0 15.202 12a2.337 2.337 0 0 0 2.334 2.334A2.3 2.3 0 0 0 19.87 12a2.337 2.337 0 0 0-2.334-2.334m0 3.83A1.482 1.482 0 0 1 16.04 12c0-.838.658-1.496 1.496-1.496s1.496.658 1.496 1.496-.718 1.496-1.496 1.496m3.77-1.556c.24.18.54.3.958.42.838.239.838.478.838.598 0 .239-.299.478-.718.478-.36 0-.658-.18-.778-.239h-.06l-.658.479.06.06s.538.598 1.436.598c.419 0 .838-.12 1.137-.359s.479-.598.479-.958-.18-.718-.479-.957c-.24-.18-.538-.3-.957-.42-.838-.239-.838-.478-.838-.598 0-.239.299-.478.718-.478.359 0 .658.18.778.239l.06.06.658-.479-.06-.06s-.538-.598-1.436-.598c-.42 0-.838.12-1.137.359-.3.24-.48.598-.48.957-.059.36.12.659.48.898',
  ),
  zigbee: simpleMark(
    'Zigbee',
    '#EB0443',
    'M11.988 0a11.85 11.85 0 00-8.617 3.696c7.02-.875 11.401-.583 13.289-.34 3.752.583 3.558 3.404 3.558 3.404L8.237 19.112c2.299.22 6.897.366 13.796-.631a11.86 11.86 0 001.912-6.469C23.945 5.374 18.595 0 11.988 0zm.232 4.31c-2.451-.014-5.772.146-9.963.723C.854 7.003.055 9.41.055 12.012.055 18.626 5.38 24 11.988 24c3.63 0 6.85-1.63 9.053-4.182-7.286.948-11.813.631-13.75.388-3.775-.56-3.557-3.404-3.557-3.404L15.691 4.474a38.635 38.635 0 00-3.471-.163Z',
  ),
  matter: {
    name: 'Matter',
    viewBox: '0 -0.84 74.32 74.32',
    shapes: [
      {
        fill: 'currentColor',
        d: 'M65.715 32.905c-7.996 2.19-15.164 7.406-19.636 15.152s-5.407 16.568-3.306 24.587l7.835-4.526a23.9 23.9 0 0 1 1.105-11.836l18.309 10.569 4.303-2.487v-4.967L56.016 48.829a23.92 23.92 0 0 1 9.699-6.879zm-57.108 0v9.045a23.91 23.91 0 0 1 9.699 6.879L0 59.398v4.967l4.303 2.487 18.306-10.569c1.39 3.868 1.726 7.938 1.108 11.836l7.832 4.526c2.101-8.02 1.167-16.841-3.306-24.587A32.52 32.52 0 0 0 8.607 32.905zM37.161 0l-4.303 2.484v21.138c-4.046-.731-7.736-2.476-10.804-4.961l-7.838 4.522c5.895 5.83 14 9.429 22.946 9.429s17.051-3.599 22.946-9.429l-7.835-4.522a23.92 23.92 0 0 1-10.807 4.961V2.484z',
      },
    ],
  },
  homewizard: {
    name: 'HomeWizard',
    viewBox: '-4.2 0 33.2 33.2',
    shapes: [
      {
        fill: '#3CCBC0',
        fillRule: 'evenodd',
        d: 'M22.59.564c1.57 0 2.45 1.809 1.48 3.044l-6.386 8.139h4.905c1.635 0 2.486 1.935 1.402 3.139l-.033.036-16.872 17.86a2.497 2.497 0 0 1-4.175-2.531l3.583-10.363H1.885c-1.434 0-2.336-1.537-1.651-2.785l.021-.038L7.527 4.47A7.811 7.811 0 0 1 14.292.564h8.297zm-3.87 3.764h-4.428a4.047 4.047 0 0 0-3.505 2.024L5.145 16.124h3.992c1.28 0 2.183 1.25 1.791 2.46l-.012.037-2.523 7.295 9.83-10.405h-4.408c-1.554 0-2.432-1.772-1.51-3.006l.03-.038 6.385-8.139z',
      },
    ],
  },
};

const HOME_BRAND_TO_MARK: Readonly<Record<string, BrandMarkName>> = {
  shelly: 'shelly',
  victron: 'victron',
  'victron-evcs': 'victron_evcs',
  victron_evcs: 'victron_evcs',
  charger: 'victron',
  'home-assistant': 'homeassistant',
  homeassistant: 'homeassistant',
  esphome: 'esphome',
  'unifi-protect': 'unifi_protect',
  frigate: 'frigate',
  'philips-hue': 'philips_hue',
  hue: 'philips_hue',
  sonos: 'sonos',
  zigbee: 'zigbee',
  matter: 'matter',
  homewizard: 'homewizard',
};

/**
 * Resolve a Home API `brand` slug (or legacy `maker`) to a bundled `@whombat/brand` mark name, or `null` when the
 * app should show a clean device icon + text badge instead (e.g. `knx`, `menerga`, or an unknown future brand).
 */
export function homeBrandMarkName(brand?: string | null, maker?: string | null): BrandMarkName | null {
  if (brand) {
    const key = brand.trim().toLowerCase();
    if (Object.hasOwn(HOME_BRAND_TO_MARK, key)) return HOME_BRAND_TO_MARK[key] ?? null;
  }
  if (maker) {
    const key = maker.trim().toLowerCase();
    if (Object.hasOwn(HOME_BRAND_TO_MARK, key)) return HOME_BRAND_TO_MARK[key] ?? null;
  }
  return null;
}
