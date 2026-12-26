import { infrastructureRiskRows, infrastructureRiskSources } from '@whombat/client';
import type { InfrastructureNode, InfrastructureRisk } from '@whombat/core';
import { useDeferredValue, useMemo, useState } from 'react';
import { FlatList, View } from 'react-native';
import { useI18n } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { QuietText, Section } from '../../ui/primitives';
import { SearchField } from '../SearchScreen';
import type { Page } from './DependencyMap';
import { PathList } from './DependencyPaths';
import { Disclosure } from './Disclosure';
import { MissingReadings } from './MissingReadings';
import { NodeLink } from './NodeLink';

/** Keep the box's service-first order, even while looking for what one service depends on. */
export function Risks(page: Page) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { T, head, view, refreshControl, contentContainerStyle } = page;
  const [query, setQuery] = useState('');
  const search = useDeferredValue(query);
  const { rows, matches } = useMemo(
    () => infrastructureRiskRows(view, search, rawLocale),
    [view, search, rawLocale],
  );
  return (
    <FlatList
      data={rows}
      contentContainerStyle={contentContainerStyle}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      refreshControl={refreshControl}
      ListHeaderComponent={
        <>
          {head}
          {view.risks?.length ? (
            <View style={{ paddingHorizontal: 16, paddingBottom: 14, gap: 8 }}>
              <Text size={14} lh={1.4} color={theme.colors.ink2}>
                {T.risksHint}
              </Text>
              <SearchField
                value={query}
                onChange={setQuery}
                label={T.search}
                clearLabel={T.clearSearch}
                autoFocus={false}
              />
            </View>
          ) : null}
        </>
      }
      ListEmptyComponent={
        <QuietText>{matches ? T.noResults : view.partial ? T.noRisksPartial : T.noRisks}</QuietText>
      }
      keyExtractor={({ node }) => node.id}
      renderItem={({ item: { node, risk, rank, examples } }) => (
        <Section>
          <View style={{ padding: 16, gap: 6 }}>
            <NodeLink page={page} node={node} label={node.name} detail={`${rank} · ${T.kind[node.kind]}`} />
            <Text size={15.5} lh={1.4}>
              {T.riskSummary(risk)}
            </Text>
            {examples.length ? (
              <Text size={14} lh={1.4} color={theme.colors.ink2}>
                {T.riskExamples(examples)}
              </Text>
            ) : null}
            {risk.gapCount ? <MissingReadings page={page} count={risk.gapCount} current={node} /> : null}
            <Disclosure label={T.showWhy} less={T.showLess} context={node.name}>
              <RiskPaths page={page} node={node} risk={risk} matches={matches} />
            </Disclosure>
          </View>
        </Section>
      )}
    />
  );
}

/** Walking every user's dependencies can wait until the owner opens one result. */
function RiskPaths({
  page,
  node,
  risk,
  matches,
}: {
  page: Page;
  node: InfrastructureNode;
  risk: InfrastructureRisk;
  matches: ReadonlySet<string> | null;
}) {
  const from = useMemo(() => infrastructureRiskSources(page.view, risk, matches), [page.view, risk, matches]);
  return <PathList page={page} from={from} to={node} />;
}
