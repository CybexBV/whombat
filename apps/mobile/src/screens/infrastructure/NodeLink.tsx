import { isBrandMark } from '@whombat/brand';
import type { InfrastructureNode } from '@whombat/core';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { BrandMark } from '../../ui/BrandMark';
import { Box, CircuitBoard, HardDrive, Monitor, Network, Plug, Server } from '../../ui/icons';
import { RowChevron } from '../../ui/ListRow';
import { Touchable } from '../../ui/Touchable';
import type { Page } from './DependencyMap';

const GLYPHS = {
  server: Server,
  vm: Monitor,
  container: Box,
  storage: HardDrive,
  network: Network,
  device: CircuitBoard,
  service: Plug,
};

export function NodeTile({
  node,
  marks,
  large = false,
}: {
  node?: InfrastructureNode;
  marks: Page['marks'];
  large?: boolean;
}) {
  const theme = useTheme();
  const mark =
    (node?.thingId && marks.get(node.thingId)) ||
    (node?.catalogId && isBrandMark(node.catalogId) ? node.catalogId : null);
  const Glyph = node ? GLYPHS[node.kind] : Network;
  const size = large ? 44 : 40;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: large ? 12 : 11,
        backgroundColor: theme.colors.sf2,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {mark ? (
        <BrandMark mark={mark} size={size - 18} />
      ) : (
        <Glyph size={size - 20} strokeWidth={1.75} color={theme.colors.ink2} />
      )}
    </View>
  );
}

/** Evidence can still name an item that isn't on the current map. Only live destinations get a chevron. */
export function NodeLink({
  page,
  node,
  label,
  detail,
}: {
  page: Pick<Page, 'T' | 'marks' | 'select' | 'currentId'>;
  node?: InfrastructureNode;
  label: string;
  detail?: string;
}) {
  const theme = useTheme();
  const link = node && node.id !== page.currentId;
  const row = { flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: 12 } as const;
  const content = (
    <>
      {node ? <NodeTile node={node} marks={page.marks} /> : null}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text size={15.5} weight={600} lh={1.35}>
          {label}
        </Text>
        {detail ? (
          <Text size={13.5} lh={1.4} color={theme.colors.mut}>
            {detail}
          </Text>
        ) : null}
      </View>
      {link ? <RowChevron /> : null}
    </>
  );
  return link ? (
    <Touchable
      onPress={() => page.select(node)}
      accessibilityLabel={[label, detail, page.T.map].filter(Boolean).join(', ')}
      feedback="wash"
      ringRadius={10}
      style={row}
    >
      {content}
    </Touchable>
  ) : (
    <View style={row}>{content}</View>
  );
}
