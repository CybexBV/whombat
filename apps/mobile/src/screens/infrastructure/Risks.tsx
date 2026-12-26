import { infrastructureRiskRows, infrastructureRiskSources } from '@whombat/client';
import type { InfrastructureNode, InfrastructureRisk } from '@whombat/core';
import { useDeferredValue, useMemo, useState } from 'react';
import { FlatList, View } from 'react-native';
import { useI18n } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button, QuietText, Section } from '../../ui/primitives';
import { SearchField } from '../SearchScreen';
import type { Page } from './DependencyMap';
import { PathList } from './DependencyPaths';
import { Disclosure } from './Disclosure';
import { NodeLink } from './NodeLink';

/** Keep the box's service-first order, even while looking for what one service depends on. */
export function Risks(page: Page) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { T, head, view, refreshControl, contentContainerStyle } = page;
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  const search = useDeferredValue(query);
  const { rows, matches, firstExtraIndex, note } = useMemo(
    () => infrastructureRiskRows(view, search, rawLocale, expanded),
    [view, search, rawLocale, expanded],
  );
  const toggle = expanded ? T.showLess : T.showAll;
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
              <Text size={17} weight={600} accessibilityRole="header">
                {T.risks}
              </Text>
              <Text size={14} lh={1.4} color={theme.colors.ink2}>
                {T.risksHint}
              </Text>
              {note ? (
                <Text size={13.5} lh={1.4} color={theme.colors.mut}>
                  {note}
                </Text>
              ) : null}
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
        <QuietText>
          {view.risks?.length && matches ? T.noResults : note ? T.noRisksPartial : T.noRisks}
        </QuietText>
      }
      ListFooterComponent={
        firstExtraIndex !== undefined ? (
          <Button
            label={toggle}
            variant="quiet"
            wrap
            accessibilityLabel={`${toggle}, ${T.risks}`}
            accessibilityState={{ expanded }}
            onPress={() => setExpanded(!expanded)}
            style={{ marginHorizontal: 16 }}
          />
        ) : null
      }
      keyExtractor={({ node }) => node.id}
      renderItem={({ item: { node, risk, rank } }) => (
        <Section>
          <View style={{ paddingHorizontal: 16, paddingVertical: 8, gap: 4 }}>
            <NodeLink page={page} node={node} label={node.name} detail={`${rank} · ${T.kind[node.kind]}`} />
            <Text size={15.5} lh={1.4}>
              {T.riskUses(risk)}
            </Text>
            <Disclosure label={T.showWhy} less={T.showLess} context={node.name}>
              <Text size={13.5} lh={1.4} color={theme.colors.mut}>
                {T.riskSummary(risk)}
              </Text>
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
