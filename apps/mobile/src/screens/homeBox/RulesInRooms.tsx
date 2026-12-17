/**
 * Automations and scenes where the rooms are (Home API 2.1; docs/design-handoff/home-automations/ NOTES 12, 13, 15): the
 * Scenes card under a room's tiles (or the whole home's under Rooms' tiles), and Automations here closing a room's page.
 * Drawn only for a Home box that runs them.
 */
import {
  type HomeViewOptions,
  homeMediaScenesSpoken,
  homeRoomRulesCount,
  homeRulesAssistantAsk,
  homeRulesWords,
} from '@whombat/client/home-box';
import { useHomeRules, useHomeScenes } from '@whombat/client/home-box-app/react';
import { View } from 'react-native';
import { useHomeSceneRowsById } from './HomeSceneMedia';
import { HomeSwitchReviewSheet } from './operationReview';
import { HomeRoomRulesCard, HomeRuleNote, HomeScenesCard } from './rules';
import { type HomeRulesHere, type HomeRulesNavigation, useHomeRulesKit } from './rulesHere';
import type { RuleRow } from './rulesTypes';

/**
 * A room's scenes, or the whole home's (`room: null`), as the card under the tiles. The room's page brings its scene
 * buttons along (`scenes`); otherwise they are read. From 2.39 the scenes' rows are read too, so a button with player
 * steps says so and its press asks with the steps it shows. Edit with the assistant asks about these scenes.
 */
export function HomeScenesHere({
  rules,
  room,
  roomName,
  scenes,
  paused,
  o,
  navigation,
  back,
  look = 'card',
}: {
  rules: HomeRulesHere;
  room: string | null;
  /** The room's name, as the chat's first words say it. */
  roomName: string | null;
  /** `dusk`: inside a room's dusk header (`HomeScenesCard`). */
  look?: 'card' | 'dusk';
  scenes?: readonly { scene: string; name: string }[] | null;
  paused: boolean;
  o: HomeViewOptions;
  navigation: HomeRulesNavigation;
  /** This page's name, for Back from the chat. */
  back: string;
}) {
  const w = homeRulesWords(o.locale);
  const read = useHomeScenes(rules.app, room, !scenes || homeMediaScenesSpoken(rules.minor));
  const shown = scenes ?? read.data ?? null;
  const rows = useHomeSceneRowsById(read.data);
  const kit = useHomeRulesKit(rules, o);
  const { assistant, words, asking } = kit;
  if (!shown) return null;
  const ask = () =>
    void asking.ask(
      homeRulesAssistantAsk({ kind: 'scenes', room: roomName }, rules.home, o),
      back,
      navigation,
    );
  const mayAsk = rules.may && assistant && words;
  return (
    <>
      <HomeScenesCard
        app={rules.app}
        scenes={shown}
        rows={rows}
        sub={room ? w.scenes.sub : w.scenes.wholeHome}
        paused={paused}
        look={look}
        names={kit.names}
        o={o}
        edit={mayAsk && shown.length ? { label: words.edit, look: assistant.look, onPress: ask } : null}
        empty={mayAsk ? { text: w.scenes.none, label: words.new, look: assistant.look, onPress: ask } : null}
        editor={
          rules.may
            ? {
                onNew: () =>
                  navigation.push('HomeSceneEdit', {
                    room,
                    ...(roomName !== null && { roomName }),
                    back,
                    homeBox: rules.scope.box,
                  }),
                onOpen: (scene) =>
                  navigation.push('HomeSceneEdit', {
                    scene,
                    room,
                    ...(roomName !== null && { roomName }),
                    back,
                    homeBox: rules.scope.box,
                  }),
              }
            : null
        }
      />
      {asking.failed ? <HomeRuleNote text={w.agent.failed} /> : null}
    </>
  );
}

/** Automations here, closing a room's page: the room's automations, the same rows as the tab's, and All automations. */
export function HomeRoomRulesHere({
  rules,
  room,
  o,
  navigation,
  homeBox,
  back,
  onAll,
}: {
  rules: HomeRulesHere;
  room: string;
  o: HomeViewOptions;
  navigation: HomeRulesNavigation;
  homeBox: string;
  /** This page's name, for Back from an automation or the chat. */
  back: string;
  onAll: () => void;
}) {
  const w = homeRulesWords(o.locale);
  const list = useHomeRules(rules.app, { room });
  const kit = useHomeRulesKit(rules, o);
  const { assistant, options, asking, switching } = kit;
  const here = list.data?.rules ?? [];
  if (here.length === 0) return null;
  return (
    <View style={{ gap: 10 }}>
      <HomeSwitchReviewSheet rules={rules} kit={kit} />
      {switching.error ? <HomeRuleNote text={w.note.failed} /> : null}
      {asking.failed ? <HomeRuleNote text={w.agent.failed} /> : null}
      <HomeRoomRulesCard
        rules={here}
        count={homeRoomRulesCount(here, o)}
        options={options}
        o={o}
        onAll={onAll}
        onOpen={(rule) => navigation.push('HomeRule', { rule: rule.rule, back, homeBox })}
        {...(rules.may && {
          onChange: (rule: RuleRow) => navigation.push('HomeRuleEdit', { rule: rule.rule, back, homeBox }),
        })}
        {...(assistant && {
          onEdit: (rule) =>
            void asking.ask(
              homeRulesAssistantAsk({ kind: 'rule', name: rule.name }, rules.home, o),
              back,
              navigation,
            ),
        })}
      />
    </View>
  );
}
