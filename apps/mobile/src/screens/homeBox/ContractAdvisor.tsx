import type { ContractAdvisorState } from '@whombat/client/home-box-app/react';
import { Linking, View } from 'react-native';
import { Text } from '../../theme/Text';
import { FormField } from '../../ui/formField';
import { Button } from '../../ui/primitives';
import { Note } from './EnergyContractParts';
import { HomeCard } from './parts';

export function ContractAdvisor({ state: a }: { state: ContractAdvisorState }) {
  const { words: w, result: r } = a;
  return (
    <>
      <Text size={18} weight={700} accessibilityRole="header">
        {r ? w.result : w.title}
      </Text>
      <Button size="lg" wrap variant="secondary" label={w.close} onPress={a.close} />
      {r ? (
        <>
          <Text weight={700} accessibilityLiveRegion="polite">
            {r.summary}
          </Text>
          <Note text={r.period} />
          <Note text={r.coverage} />
          <Note text={w.scope} />
          {r.provisional ? <Note text={w.provisional} /> : null}
          <Button size="lg" wrap variant="secondary" label={w.back} onPress={a.back} />
          {r.rows.map((row) => (
            <HomeCard key={row.index}>
              <View style={{ padding: 16, gap: 10 }}>
                <Text weight={700} accessibilityRole="header">
                  {row.label}
                </Text>
                {row.total ? (
                  <Text size={22} weight={700}>
                    {row.total}
                  </Text>
                ) : null}
                {row.savings ? <Text weight={600}>{row.savings}</Text> : null}
                {row.explanation ? <Note text={row.explanation} /> : null}
                {row.details.map((line) => (
                  <Note key={line} text={line} />
                ))}
                {row.simulations.map((line) => (
                  <Text key={line}>{line}</Text>
                ))}
              </View>
            </HomeCard>
          ))}
        </>
      ) : (
        <>
          {a.groups.map((group) => (
            <HomeCard key={group.title}>
              <View style={{ padding: 16, gap: 12 }}>
                <Text weight={700} accessibilityRole="header">
                  {group.title}
                </Text>
                {group.controls.map((c) => {
                  if (c.kind === 'field')
                    return (
                      <FormField
                        key={c.label}
                        label={c.input === 'date' ? `${c.label} (${w.dateFormat})` : c.label}
                        editable={!a.busy}
                        autoCorrect={false}
                        keyboardType={c.input === 'decimal' ? 'numbers-and-punctuation' : 'default'}
                        value={c.value}
                        onChangeText={c.edit}
                      />
                    );
                  if (c.kind === 'button')
                    return (
                      <Button
                        size="lg"
                        wrap
                        key={c.label}
                        disabled={a.busy}
                        accessibilityState={c.selected === undefined ? {} : { selected: c.selected }}
                        variant={c.selected ? 'primary' : 'secondary'}
                        label={c.label}
                        onPress={c.run}
                      />
                    );
                  if (c.kind === 'link')
                    return (
                      <Button
                        size="lg"
                        wrap
                        key={c.url}
                        variant="secondary"
                        label={c.label}
                        onPress={() => void Linking.openURL(c.url).catch(() => {})}
                      />
                    );
                  return <Note key={c.label} text={c.label} />;
                })}
              </View>
            </HomeCard>
          ))}
          {a.error ? <Text accessibilityRole="alert">{a.error}</Text> : null}
          <Button
            size="lg"
            wrap
            disabled={a.busy}
            label={a.busy ? w.busy : w.run}
            onPress={() => void a.run()}
          />
        </>
      )}
    </>
  );
}
