/**
 * Doors and gates in a Home box's Settings on the phone, for its owner (Home API 2.55): the gates, garage doors and
 * locks there are, what each still needs, what Home found, and adding one. While this version of Home doesn't move them
 * yet, the part says so before anything else.
 */
import { accessNotDriven, accessSetupList, homeAccessWords } from '@whombat/client/home-box-app';
import { type HomeAccessPlace, useAccessSetup } from '@whombat/client/home-box-app/react';
import { useState } from 'react';
import { View } from 'react-native';
import { Card } from '../managed/ui';
import { type AccessPanel, AccessPanels } from '../screens/homeBox/access/AccessPanels';
import { AccessNote, AccessProblem, AccessQuiet } from '../screens/homeBox/access/accessFields';
import { AccessMark, useAccessPlace } from '../screens/homeBox/access/accessParts';
import { HomeSmallButton } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import type { HomeBoxHere } from './here';

/** For the owner of a Home box from 2.55; nothing for anyone else. */
export function HomeAccessSetupPart({ here }: { here: HomeBoxHere }) {
  const place = useAccessPlace(here);
  return place.spoken && place.owner ? <AccessSetup place={place} /> : null;
}

function AccessSetup({ place }: { place: HomeAccessPlace }) {
  const theme = useTheme();
  const { o } = place;
  const w = homeAccessWords(o.locale);
  const ws = w.setup;
  const state = useAccessSetup(place);
  const [panel, setPanel] = useState<AccessPanel | null>(null);
  const { answer } = state;
  const rows = answer ? accessSetupList(answer, o) : [];
  const notDriven = answer ? accessNotDriven(answer.drives, o) : null;
  const line = { borderTopWidth: 1, borderTopColor: theme.colors.line } as const;
  return (
    <Card label={ws.title}>
      <View style={{ padding: 16, gap: 10 }} testID="access-setup">
        <AccessQuiet>{ws.line}</AccessQuiet>
        {notDriven ? <AccessNote testID="access-not-driven">{notDriven}</AccessNote> : null}
        {state.wrongRoute ? (
          <AccessNote testID="access-route">{ws.wrongRoute}</AccessNote>
        ) : state.failed ? (
          <>
            <AccessProblem text={state.failed} />
            <HomeSmallButton label={w.act.again} onPress={state.retry} />
          </>
        ) : !answer ? (
          <AccessQuiet>{place.connected ? ws.loading : w.line.unreachable}</AccessQuiet>
        ) : (
          <>
            {rows.length === 0 && answer.suggestions.length === 0 ? (
              <AccessQuiet>{ws.none}</AccessQuiet>
            ) : null}
            {rows.map((r) => (
              <View
                key={r.device}
                style={{ paddingTop: 12, gap: 10, ...line }}
                testID={`access-setup-${r.device}`}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                  <AccessMark view={{ icon: r.kind, tone: r.tone === 'warn' ? 'open' : 'none' }} />
                  <View style={{ flex: 1 }}>
                    <Text size={15.5} weight={600}>
                      {r.name}
                    </Text>
                    <Text
                      size={13}
                      lh={1.4}
                      color={r.tone === 'warn' ? theme.colors.warnText : theme.colors.mut}
                    >
                      {r.needs ?? ws.ready}
                    </Text>
                  </View>
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {(
                    [
                      ...(r.test ? ([['test', ws.test]] as const) : []),
                      ['form', ws.edit],
                      ['rights', ws.rights],
                      ['remove', ws.remove],
                    ] as const
                  ).map(([kind, label]) => (
                    <HomeSmallButton
                      key={kind}
                      label={label}
                      accessibilityLabel={`${label}, ${r.name}`}
                      onPress={() => setPanel({ kind, device: r.device })}
                    />
                  ))}
                </View>
              </View>
            ))}
            {answer.suggestions.length ? (
              <View style={{ gap: 8, paddingTop: 12, ...line }}>
                <Text size={15.5} weight={700} accessibilityRole="header">
                  {ws.found}
                </Text>
                <AccessQuiet>{ws.foundLine}</AccessQuiet>
                {answer.suggestions.map((g) => (
                  <View
                    key={g.id}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}
                    testID={`access-suggestion-${g.id}`}
                  >
                    <AccessMark view={{ icon: g.kind, tone: 'unknown' }} />
                    <View style={{ flex: 1 }}>
                      <Text size={15.5} weight={600}>
                        {g.name}
                      </Text>
                      <Text size={13} color={theme.colors.mut}>
                        {w.kinds[g.kind]}
                      </Text>
                    </View>
                    <HomeSmallButton
                      label={ws.use}
                      accessibilityLabel={`${ws.use}, ${g.name}`}
                      onPress={() => setPanel({ kind: 'form', device: null, suggestion: g })}
                    />
                  </View>
                ))}
              </View>
            ) : null}
            <HomeSmallButton label={ws.add} onPress={() => setPanel({ kind: 'form', device: null })} />
          </>
        )}
      </View>
      <AccessPanels place={place} state={state} panel={panel} onPanel={setPanel} />
    </Card>
  );
}
