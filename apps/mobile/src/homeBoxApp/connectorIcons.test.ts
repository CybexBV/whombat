import { CONNECTOR_ICONS } from '@whombat/client/home-box-app';
import { expect, it } from 'vitest';
import { CONNECTOR_ICON } from './connectorIcons';

it('draws every icon a connector’s story or logo names', () => {
  expect(CONNECTOR_ICONS.filter((name) => !CONNECTOR_ICON[name])).toEqual([]);
});
