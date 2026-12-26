import { infrastructurePath } from '@whombat/client';
import type { InfrastructureEdge, InfrastructureNode } from '@whombat/core';
import { useMemo } from 'react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { ArrowDown } from '../../ui/icons';
import type { Page } from './DependencyMap';
import { Disclosure } from './Disclosure';
import { NodeLink } from './NodeLink';

interface Paths {
  page: Page;
  from: InfrastructureNode[];
  to: InfrastructureNode;
}

export function DependencyPaths(props: Paths) {
  const {
    page: { T },
    from,
    to,
  } = props;
  if (!from.length) return null;
  return (
    <Disclosure
      label={T.showWhy}
      less={T.showLess}
      context={`${to.name}, ${from.map((node) => node.name).join(', ')}`}
    >
      <PathList {...props} />
    </Disclosure>
  );
}

/** Only walk the map when asked. Show the report behind each step, including steps between two servers. */
export function PathList({ page, from, to }: Paths) {
  const theme = useTheme();
  const { view, T } = page;
  const paths = useMemo(() => {
    const links = new Map<string, InfrastructureEdge[]>();
    for (const edge of view.edges) {
      if (edge.kind === 'backs_up_to') continue;
      const list = links.get(edge.from);
      if (list) list.push(edge);
      else links.set(edge.from, [edge]);
    }
    return from.flatMap((source) => {
      const path = infrastructurePath(view, source.id, to.id);
      if (path.length < 2) return [];
      const steps = path.map((node, i) => {
        const previous = path[i - 1];
        const edge = previous && links.get(previous.id)?.find((e) => e.to === node.id);
        return { node, edge };
      });
      return [{ source, steps }];
    });
  }, [from, to.id, view]);
  if (!paths.length)
    return (
      <Text size={14} color={theme.colors.mut}>
        {T.noLinks}
      </Text>
    );
  return (
    <View style={{ gap: 10, paddingBottom: 8 }}>
      {paths.map(({ source, steps }) => (
        <View
          key={source.id}
          style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, paddingTop: 8, gap: 5 }}
        >
          {steps.map(({ node, edge }) => (
            <View key={node.id} style={{ gap: 5 }}>
              {edge ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                  <View style={{ width: 40, alignItems: 'center' }}>
                    <ArrowDown color={theme.colors.mut} size={16} />
                  </View>
                  <Text size={13.5} lh={1.4} color={theme.colors.ink2} style={{ flex: 1 }}>
                    {`${T.relation[edge.kind]} · ${T.evidence[edge.evidence]}`}
                  </Text>
                </View>
              ) : null}
              <NodeLink page={page} node={node} label={node.name} detail={T.kind[node.kind]} />
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}
