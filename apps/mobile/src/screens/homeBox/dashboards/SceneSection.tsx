import { homeSceneMediaOutcomes } from '@whombat/client/home-box';
import { type DashSectionView, dashSceneNote } from '@whombat/client/home-box-app';
import { View } from 'react-native';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { Sparkles, TriangleAlert } from '../../../ui/icons';
import { Touchable } from '../../../ui/Touchable';
import {
  HomeScenePressNote,
  homeSceneButtonLabel,
  homeSceneHasMedia,
  SceneMediaMark,
  useHomeSceneMediaNames,
} from '../HomeSceneMedia';
import { HomeCard, HomeCardHead } from '../parts';
import type { DashCtx } from './sections';
import { WarnLine } from './WarnLine';
/**
 * Buttons for scenes, two to a row; one that went partly keeps a warn border, and the line under them says what. From
 * 2.39 a button with player steps carries a small speaker and says so, and the line lists each step's outcome.
 */
export function Scenes({
  section,
  ctx,
}: {
  section: Extract<DashSectionView, { kind: 'scenes' }>;
  ctx: DashCtx;
}) {
  const theme = useTheme();
  const title = section.title ?? ctx.w.room.scenes;
  const press = ctx.press?.key.startsWith('scene:') ? ctx.press : null;
  const partly = press?.state === 'done' && press.scene ? press : null;
  const note = partly?.scene ? dashSceneNote(partly.scene, ctx.o) : null;
  const mine = partly !== null && section.scenes.some((x) => `scene:${x.scene}` === partly.key);
  const ran = mine ? (partly?.scene?.output.media ?? null) : null;
  const mediaNames = useHomeSceneMediaNames(!!ran?.length);
  const said = partly?.scene?.names ?? {};
  const steps = ran?.length
    ? homeSceneMediaOutcomes(
        ran,
        partly?.steps,
        { ...mediaNames, player: (p) => said[p] ?? mediaNames.player(p) },
        ctx.o,
      )
    : [];
  const rows = ctx.sceneRows ?? null;
  const spoken = !!rows;
  return (
    <HomeCard>
      <HomeCardHead icon={Sparkles} title={title} />
      <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 10 }}>
        <View accessibilityLabel={title} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {section.scenes.map((x) => {
            const key = `scene:${x.scene}`;
            const part = mine && partly?.key === key;
            const row = rows?.get(x.scene) ?? null;
            return (
              <Touchable
                key={x.scene}
                accessibilityRole="button"
                accessibilityLabel={homeSceneButtonLabel(x.name, row, ctx.o, spoken)}
                accessibilityState={{
                  busy: ctx.press?.key === key && ctx.press.state === 'sending',
                  disabled: ctx.still,
                }}
                disabled={ctx.still}
                onPress={() => ctx.act(key, { kind: 'scene', scene: x.scene, name: x.name })}
                feedback="wash"
                ringRadius={10}
                style={{
                  flexBasis: '40%',
                  flexGrow: 1,
                  minHeight: 44,
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  paddingHorizontal: 10,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: part ? theme.colors.warn : theme.colors.line2,
                  opacity: ctx.still ? 0.5 : 1,
                }}
                testID={`dash-scene-${x.scene}`}
              >
                {part ? <TriangleAlert size={16} color={theme.colors.warnText} strokeWidth={1.75} /> : null}
                <Text size={14} weight={600} numberOfLines={1} style={{ flexShrink: 1 }}>
                  {x.name}
                </Text>
                {homeSceneHasMedia(row, spoken) ? (
                  <SceneMediaMark color={theme.colors.mut} size={13} />
                ) : null}
              </Touchable>
            );
          })}
        </View>
        {mine && note && steps.length ? (
          <HomeScenePressNote line={note} outcomes={steps} testID="dash-scene-note" />
        ) : mine && note ? (
          <WarnLine text={note} />
        ) : null}
      </View>
    </HomeCard>
  );
}
