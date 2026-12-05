import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { momentHeight } from './momentHeight';

// The phone's tests don't load React Native: these read the screens as Metro bundles them.
const here = import.meta.dirname;
const source = (file: string) => readFileSync(join(here, '..', file), 'utf8');
const count = (text: string, part: string) => text.split(part).length - 1;

describe('Dusty in the quiet places', () => {
  it('stands as tall as the place wants, smaller on a short screen, and not at all on a very short one', () => {
    expect(momentHeight(140, 844)).toBe(140);
    expect(momentHeight(150, 700)).toBe(150);
    expect(momentHeight(140, 667)).toBe(110);
    expect(momentHeight(100, 667)).toBe(100);
    expect(momentHeight(140, 599)).toBeNull();
  });

  it('is the standing figure, decorative and laid over nothing', () => {
    const moment = source('avatars/DustyMoment.tsx');
    expect(moment).toContain('<DustyFigure');
    expect(moment).not.toMatch(/position:\s*'absolute'|zIndex|row-reverse/);
  });

  it('stands in the look of the Whombat on screen, its own when given, the way every picture of the agent does', () => {
    const figure = source('avatars/DustyFigure.tsx');
    expect(figure).toContain('const around = useAgentLook();');
    expect(figure).toContain('const shown = look ?? around;');
    expect(figure).toMatch(
      /dailyFileFor\(pose as DailyFigure, shown\)[\s\S]{0,40}figureFileFor\(pose as FigureName, shown\)/,
    );
    expect(source('avatars/DustyMoment.tsx')).toContain(
      '<DustyFigure pose={pose} height={size} look={look} />',
    );
    expect(source('avatars/DustyCard.tsx')).toContain('cardFileFor(id, look ?? around)');
    expect(source('avatars/Avatars.tsx')).toContain('avatarSource(state, size, crop, look ?? around)');
    // One provider decides for a Whombat's screens, and gives another Whombat's rows that Whombat's look.
    const burrow = source('data/BurrowProvider.tsx');
    expect(
      burrow.match(/<AgentLookProvider value=\{agentLookOf\((base|value\.base)\.people\.agent\)\}>/g),
    ).toHaveLength(2);
  });

  it('steps aside while the keyboard is up, so the words and buttons stay above it', () => {
    const moment = source('avatars/DustyMoment.tsx');
    expect(moment).toContain('keyboardWillShow');
    expect(moment).toContain('keyboardDidHide');
    expect(moment).toMatch(/if \(size === null \|\| keyboardUp\) return null;/);
  });

  it('stands beside the name on the agent’s page, in the pose of the hour, as its only picture of him', () => {
    const page = source('screens/AgentSettingsScreen.tsx');
    expect(page).toContain('figurePoseAt(new Date().getHours())');
    // The loading head and the page's head.
    expect(count(page, '<DustyFigure pose={pose}')).toBe(2);
    expect(page).not.toContain('<WhombatAvatar');
    expect(source('screens/agent/NameAndFacePart.tsx')).not.toContain('<WhombatAvatar');
  });

  it('takes a day off in an empty Inbox, and when only heads-ups are left', () => {
    const inbox = source('screens/NeedsYouScreen.tsx');
    expect(inbox).toMatch(/view\.empty \?[\s\S]{0,120}<DayOff/);
    expect(inbox).toContain('{youEmpty ? <DayOff title={needsYouWordsHere.nothing} /> : null}');
    const dayOff = source('screens/inbox/DayOff.tsx');
    expect(dayOff).toContain('useState(() => dailyFigureAt(new Date()))');
    expect(dayOff).toContain('<DustyMoment pose={figure}');
    expect(dayOff).toContain('.daily(figure, words)');
  });

  it('searches when a search found nothing, and only then', () => {
    const search = source('screens/SearchScreen.tsx');
    expect(search).toMatch(/view\.kind === 'none' \?[\s\S]{0,80}figure="searching"/);
    expect(count(search, 'figure="')).toBe(1);
  });

  it('plans before the first automation, and brings his toolbox before the first server or connection', () => {
    const automations = source('screens/AutomationsScreen.tsx');
    expect(automations).toContain('<DustyMoment pose="planning"');
    expect(automations).not.toContain('<Zap');
    const place = source('screens/PlaceScreen.tsx');
    expect(place).toContain('nothingYet ? <DustyMoment pose="toolbox"');
    expect(place).toMatch(/nothingYet =[\s\S]{0,120}!lists\.failed/);
    expect(source('screens/ConnectionsScreen.tsx')).toContain('<DustyMoment pose="toolbox"');
  });

  it('brings a crate to empty Files, the only place card that shows him', () => {
    expect(count(source('screens/FilesScreen.tsx'), 'figure="crate"')).toBe(1);
    expect(source('ui/place.tsx')).toContain('<DustyMoment pose={figure}');
    for (const file of ['screens/VaultScreen.tsx', 'screens/SpendScreen.tsx', 'settings/SettingsScreen.tsx'])
      expect(source(file)).not.toContain('figure=');
  });

  it('asks with his card when the agent needs an OK, and an automation keeps its mark', () => {
    const approval = source('screens/ApprovalScreen.tsx');
    // The asking agent's own look is on the card.
    expect(approval).toMatch(
      /!model\.automation && model\.requesterFace \?\s*\(?\s*<DustyCard card=\{ASKING_CARD\} look=\{model\.requesterLook\} \/>/,
    );
    expect(approval).toContain('<AutomationAvatar');
    expect(approval).not.toContain('<WhombatAvatar');
  });

  it('is puzzled on a page that didn’t load and unplugged where a Whombat can’t be reached', () => {
    expect(source('navigation/PageBoundary.tsx')).toContain('<DustyMoment pose="puzzled"');
    const signIn = source('managed/PhoneSignInScreens.tsx');
    expect(signIn).toContain("view.error === 'whombatUnreachable'");
    expect(signIn).toContain('<DustyMoment pose="unplugged"');
    expect(count(source('managed/CommunityApp.tsx'), 'hero={<DustyMoment pose="unplugged" />}')).toBe(2);
    expect(source('managed/ManagedApp.tsx')).toMatch(
      /cloud === 'unreachable'\)[\s\S]{0,80}<GateScreen\s+figure="unplugged"/,
    );
    expect(source('managed/screens.tsx')).toContain('hero={figure ? <DustyMoment pose={figure} />');
  });

  it('welcomes beside the sign-in tip, and only his head on a short screen', () => {
    const screens = source('managed/screens.tsx');
    expect(count(screens, 'tipFigure="welcome"')).toBe(1);
    expect(screens).toMatch(/tipFigure="welcome"\s+hero=\{<PhoneHero \/>\}/);
    const ui = source('managed/ui.tsx');
    expect(ui).toContain('height >= TIP_FIGURE_MIN_SCREEN');
    expect(ui).toMatch(/standing \? <DustyFigure[\s\S]{0,60}: <WhombatAvatar size=\{40\} \/>/);
  });

  it('cheers a Whombat’s first server, by either way of adding it', () => {
    const add = source('screens/AddServerScreen.tsx');
    expect(add).toContain('useFirstServer(status.data?.servers');
    expect(add).toContain("added?.kind === 'added' && firstServer ? <FirstWin />");
    expect(add).toContain('done && firstServer ? <FirstWin />');
    expect(add).toContain('<DustyMoment pose="cheering"');
  });
});
