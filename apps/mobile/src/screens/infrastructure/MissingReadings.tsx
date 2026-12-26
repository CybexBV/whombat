import type { InfrastructureGap, InfrastructureNode } from '@whombat/core';
import { useState } from 'react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';
import { SearchField } from '../SearchScreen';
import type { Page } from './DependencyMap';
import { Disclosure } from './Disclosure';
import { NodeLink } from './NodeLink';

interface Readings {
  page: Omit<Page, 'head'>;
  gaps: InfrastructureGap[];
  current?: InfrastructureNode;
}

export function MissingReadings(props: Readings) {
  const {
    page: { T, view },
    current,
  } = props;
  // With only the older yes/no flag, the number of missing readings is unknown.
  return (
    <View style={{ paddingHorizontal: 14 }}>
      <Disclosure
        warning
        label={view.gaps?.length ? T.gapsCount(props.gaps.length) : T.partial}
        context={current?.name ?? T.overview}
      >
        <ReadingsList {...props} />
      </Disclosure>
    </View>
  );
}

const BATCH = 5;

/** Keep the map within reach even if a whole network hasn't reported in. */
function ReadingsList({ page, current, gaps }: Readings) {
  const theme = useTheme();
  const { T, nodes, view } = page;
  const [limit, setLimit] = useState(BATCH);
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const matches = needle
    ? gaps.filter((gap) => {
        const name = (gap.nodeId && nodes.get(gap.nodeId)?.name) || T.gapUnknown;
        return [name, T.gapReason(gap)].some((s) => s.toLowerCase().includes(needle));
      })
    : gaps;
  return (
    <View style={{ gap: 10, paddingBottom: 12 }}>
      <Text size={13.5} lh={1.4} color={theme.colors.mut}>
        {current ? T.relatedGaps : T.gapsHint}
      </Text>
      {gaps.length > BATCH || query ? (
        <SearchField
          value={query}
          onChange={(value) => {
            setQuery(value);
            setLimit(BATCH);
          }}
          label={T.gaps}
          clearLabel={T.clearSearch}
          autoFocus={false}
        />
      ) : null}
      {!matches.length ? <Text color={theme.colors.mut}>{T.noResults}</Text> : null}
      {matches.slice(0, limit).map((gap) => {
        const node = gap.nodeId ? nodes.get(gap.nodeId) : undefined;
        const name = node?.name ?? T.gapUnknown;
        const reason = T.gapReason(gap);
        const date = gap.lastAt && T.observed(gap.lastAt, view.timeZone);
        const action = T.gapAction(gap);
        return (
          <View
            key={JSON.stringify([gap.nodeId, gap.area, gap.reason])}
            style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, paddingTop: 6, gap: 4 }}
          >
            <NodeLink page={page} node={node} label={name} />
            <Text size={14} lh={1.4} color={theme.colors.warnText}>
              {reason}
            </Text>
            {date ? (
              <Text size={13} lh={1.4} color={theme.colors.mut}>
                {date}
              </Text>
            ) : null}
            <Text size={14} lh={1.4} color={theme.colors.ink2}>
              {action}
            </Text>
          </View>
        );
      })}
      {matches.length > limit ? (
        <Button
          variant="quiet"
          label={T.showMore}
          accessibilityLabel={`${T.showMore}, ${T.gaps}`}
          onPress={() => setLimit(limit + BATCH)}
          wrap
        />
      ) : null}
    </View>
  );
}
