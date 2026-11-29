import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DUSTY_CARDS } from '@whombat/avatars/cards';
import { describe, expect, it } from 'vitest';

// The phone's tests don't load React Native: these read the files as Metro bundles them.
const here = import.meta.dirname;
const source = (file: string) => readFileSync(join(here, file), 'utf8');
const ART = join(here, '../../../../packages/avatars/art/cards');

describe('Dusty’s cards on the phone', () => {
  it('bundle the 3× file of every card', () => {
    const files = source('cardFiles.ts');
    const required = [
      ...files.matchAll(/(\w+): require\('@whombat\/avatars\/art\/cards\/([\w@]+\.webp)'\)/g),
    ];
    expect(required.map(([, id]) => id)).toEqual([...DUSTY_CARDS]);
    for (const [, id, file] of required) {
      expect(file).toBe(`${id}@3x.webp`);
      expect(existsSync(join(ART, file as string))).toBe(true);
    }
  });

  it('are hidden from screen readers and draw a mark only on the screen card', () => {
    const card = source('DustyCard.tsx');
    expect(card).toContain('accessibilityElementsHidden');
    expect(card).toContain('importantForAccessibility="no-hide-descendants"');
    expect(card).toMatch(/card\.card === 'screen'[\s\S]*<BrandMark/);
    expect(card).toContain('if (!card) return null;');
  });

  it('are not on a server’s or a connection’s page', () => {
    for (const page of ['../screens/ServerScreen.tsx', '../screens/ThingPageScreen.tsx'])
      expect(source(page)).not.toContain('<DustyCard');
  });

  it('show small on an Inbox item and the chat cards about one server or connection', () => {
    const sheet = source('../screens/NeedsYouSheet.tsx');
    expect(sheet).toContain('thingCard(thingId(item.subject.kind, item.subject.id))');
    expect(sheet).toContain('<DustyCard card={picture} small />');
    expect(source('ThingPicture.tsx')).toContain('<DustyCard card={card} small />');
    expect(source('../ui/chat.tsx')).toContain('<ThingPicture id={card.thing} />');
    expect(source('../ui/taskCard.tsx')).toContain("<ThingPicture id={thingId('server', task.serverId)} />");
    expect(source('../ui/lookPlanCard.tsx')).toContain(
      "variant === 'thread' && research ? <ThingPicture id={research.key} />",
    );
    const messages = source('../data/messages.ts');
    expect(messages).toContain("thing: thingId('server', card.serverId),");
    expect(messages).toContain('thing: card.watch.thing,');
  });
});
