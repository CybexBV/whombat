/**
 * The electricity price as a condition in the phone's automation editor (Home API 2.60): “Only when the price is below”
 * with the owner's limit, which is saved right after the automation itself. When only the limit didn't arrive, the
 * page says so and tries that again, so the automation is never saved twice.
 */
import { type HomeIfOneForm, homePriceWay } from '@whombat/client/home-box';
import type { RulePrice } from '@whombat/client/home-box-app/react';
import { createContext, type ReactNode, useContext } from 'react';
import { View } from 'react-native';
import { FormField } from '../../ui/formField';
import { Button } from '../../ui/primitives';
import { Hint } from './HomeRuleEditorInputs';

export const RulePriceHere = createContext<RulePrice | null>(null);

/** `test`: the editor's own rows, for a condition that asks for another answer than “below”. */
export function PriceRows({
  cond,
  test,
}: {
  cond: Extract<HomeIfOneForm, { if: 'value' }>;
  test: ReactNode;
}) {
  const price = useContext(RulePriceHere);
  const way = homePriceWay(cond.value);
  if (!price || !way) return <>{test}</>;
  const w = price.words;
  const states = cond.test?.is === 'state' ? cond.test.states : [];
  const below = states.length === 1 && states[0] === 'below';
  const typed = price.text(way);
  return (
    <>
      {below && price.may ? null : test}
      {price.may ? (
        <View style={{ paddingHorizontal: 16, paddingVertical: 6 }}>
          <FormField
            label={below ? w.below : w.limit}
            hint={w.unit}
            error={typed.trim() !== '' && price.wrong(way) ? w.bad : null}
            keyboardType="numbers-and-punctuation"
            autoCorrect={false}
            maxLength={9}
            value={typed}
            onChangeText={(text) => price.set(way, text)}
            testID={`home-rule-price-${way}`}
          />
        </View>
      ) : null}
      {price.note ? <Hint text={price.note} /> : null}
    </>
  );
}

/** Instead of Save, once the automation is there and its limit isn't. */
export function PriceNotSaved({ price, open }: { price: RulePrice; open: (rule: string) => void }) {
  const rule = price.waiting;
  if (!rule || !price.failed) return null;
  const w = price.words;
  return (
    <View style={{ gap: 10 }} testID="home-rule-price-failed" accessibilityLiveRegion="polite">
      <Hint text={w.notSaved} />
      <Hint text={price.failed} />
      <Button
        label={price.again}
        busy={price.busy}
        onPress={() => void price.save(rule).then((done) => done && open(rule))}
      />
      <Button variant="secondary" label={w.open} disabled={price.busy} onPress={() => open(rule)} />
    </View>
  );
}
