/** Setups that were started and not finished, wherever a person looks for them. */
import {
  type ConnectorDirectorySetup,
  connectorLogo,
  connectorPageWords,
} from '@whombat/client/home-box-app';
import { View } from 'react-native';
import { Text } from '../theme/Text';
import { Button } from '../ui/primitives';
import type { DirectoryControls } from './connectorControls';
import { ConnectorRow, ROW_ON_PAGE } from './connectorLook';
import { MoreRows } from './HomeConnectorRows';

export function PendingCards({
  controls,
  items,
}: {
  controls: DirectoryControls;
  items: readonly ConnectorDirectorySetup[];
}) {
  const { d, o, choose, available } = controls;
  if (!items.length) return null;
  return (
    <View style={{ gap: 10 }} testID="connector-pending">
      <Text size={18} weight={700} lh={1.25} tracking={-0.01} accessibilityRole="header">
        {connectorPageWords(o.locale).title.half}
      </Text>
      <MoreRows items={items} o={o}>
        {(p, i) => {
          const family = d.families.find((f) => f.id === p.family);
          return family ? (
            <ConnectorRow
              key={p.setup}
              logo={connectorLogo(family)}
              name={p.name}
              detail={[family.title !== p.name ? family.title : null, p.address].filter(Boolean).join(' · ')}
              inset={ROW_ON_PAGE}
              button={
                available(p.action)
                  ? {
                      label: p.action.label,
                      draw: (
                        <Button
                          label={p.action.label}
                          variant={i ? 'secondary' : 'primary'}
                          accessibilityLabel={[p.action.label, p.name, p.address].join(', ')}
                          onPress={() => choose(p.action, family, true)}
                          style={{ paddingHorizontal: 16 }}
                        />
                      ),
                    }
                  : null
              }
            />
          ) : null;
        }}
      </MoreRows>
    </View>
  );
}
