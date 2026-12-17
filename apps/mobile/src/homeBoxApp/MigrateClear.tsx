/**
 * Clearing the Home Assistant import on the phone (Home API 2.23, the owner's alone), opened from Settings: the preview
 * the Home box gives as the page opens, what goes for everyone and what stays, an explicit tick, then the destructive
 * button. A refusal says what to do first; a changed import shows the new numbers to confirm again. Restart onboarding
 * from scratch stays the harmless way back into the move.
 */
import { homeClearImportView, homeMigrateProblemText, homeMoveInWords } from '@whombat/client/home-box-app';
import { useHomeClearImport } from '@whombat/client/home-box-app/react';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { ErrorLine } from '../managed/ui';
import { HomeCard } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Check } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { Kicker, type MoveCtx, MoveFrame, MoveTitle } from './migrateFrame';

export function ClearImport({ ctx, done }: { ctx: MoveCtx; done: () => void }) {
  const theme = useTheme();
  const words = homeMoveInWords(ctx.o.locale).clear;
  const flow = useHomeClearImport(ctx.here.app, done);
  const [sure, setSure] = useState(false);
  // Every new preview (the numbers changed) needs a new yes.
  useEffect(() => {
    if (flow.result) setSure(false);
  }, [flow.result]);
  const view = flow.result ? homeClearImportView(flow.result, flow.stale, ctx.o) : null;
  const state = flow.result ? (flow.stale ? 'stale' : flow.result.state) : flow.error ? 'error' : 'checking';
  return (
    <MoveFrame
      ctx={ctx}
      onBack={ctx.leave}
      testID={`home-clear-import-${state}`}
      foot={
        <>
          {view?.canClear ? (
            <Button
              label={words.submit}
              size="lg"
              busy={flow.clearing}
              disabled={!sure}
              onPress={flow.clear}
              style={{ backgroundColor: theme.colors.bad }}
            />
          ) : null}
          {(!view && flow.error) || view?.kind === 'blocked' ? (
            <Button
              label={words.retry}
              size="lg"
              variant="secondary"
              busy={flow.looking}
              onPress={flow.again}
            />
          ) : null}
          <Button
            label={words.cancel}
            size="lg"
            variant="secondary"
            disabled={flow.clearing}
            onPress={ctx.leave}
          />
        </>
      }
    >
      <Kicker w={ctx.w} />
      <MoveTitle title={words.title} lead={words.body} />
      {!view && !flow.error ? (
        <Text size={14} color={theme.colors.mut} accessibilityRole="text">
          {words.checking}
        </Text>
      ) : null}
      {view && (view.lines.length || view.canClear) ? (
        <HomeCard>
          <View style={{ padding: 16, gap: 6 }} testID="home-clear-import-counts">
            <Text size={15} weight={600} lh={1.4}>
              {words.removes}
            </Text>
            {view.lines.map((l) => (
              <Text key={l.key} size={14} lh={1.5}>
                {`· ${l.text}`}
              </Text>
            ))}
            <Text size={13.5} color={theme.colors.ink2} lh={1.5}>
              {words.also}
            </Text>
          </View>
        </HomeCard>
      ) : null}
      {view?.kind === 'preview' ? (
        <Text size={13.5} color={theme.colors.ink2} lh={1.5}>
          {words.keeps}
        </Text>
      ) : null}
      {view?.note ? (
        <HomeCard>
          <View
            style={{ padding: 16 }}
            testID="home-clear-import-note"
            accessibilityLiveRegion={view.kind === 'empty' ? 'polite' : 'assertive'}
          >
            <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
              {view.note}
            </Text>
          </View>
        </HomeCard>
      ) : null}
      {flow.error ? <ErrorLine text={homeMigrateProblemText(flow.error, ctx.o)} /> : null}
      {view?.canClear ? (
        <Touchable
          accessibilityRole="checkbox"
          accessibilityLabel={words.understand}
          accessibilityState={{ checked: sure, disabled: flow.clearing }}
          disabled={flow.clearing}
          feedback="wash"
          ringRadius={10}
          onPress={() => setSure(!sure)}
          testID="home-clear-import-sure"
          style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44, paddingVertical: 6 }}
        >
          <View
            style={{
              width: 22,
              height: 22,
              borderRadius: 6,
              borderWidth: 1.5,
              borderColor: sure ? theme.colors.btn : theme.colors.line2,
              backgroundColor: sure ? theme.colors.btn : 'transparent',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {sure ? <Check size={15} color={theme.colors.btnfg} strokeWidth={2.5} /> : null}
          </View>
          <Text size={14} lh={1.45} style={{ flex: 1 }}>
            {words.understand}
          </Text>
        </Touchable>
      ) : null}
    </MoveFrame>
  );
}
