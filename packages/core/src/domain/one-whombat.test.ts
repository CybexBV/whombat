import { describe, expect, it } from 'vitest';
import { chatSubjectLine, chatTitleFrom } from './conversation.js';
import { jsonPointerGet, parseThingId, thingHref, thingId } from './home.js';
import { limitText } from './tool-limits.js';

describe('task chats (CT-337)', () => {
  it('titles a chat by its first line, at most 60 characters', () => {
    expect(chatTitleFrom('## Keep an eye on the heat pump\nIt makes noise at night')).toBe(
      'Keep an eye on the heat pump',
    );
    expect(chatTitleFrom('   \n\n')).toBe('New chat');
    expect(chatTitleFrom('- **Fix** _my_app.py_ on pve-02')).toBe('Fix my_app.py on pve-02');
    expect(chatTitleFrom('-5 °C tonight, `turn` the heat up?')).toBe('-5 °C tonight, turn the heat up?');
    expect(chatTitleFrom('> ## Quote')).toBe('Quote');
    const long = chatTitleFrom(
      'Why does pve-02 keep running out of memory every night around three in the morning since the update',
    );
    expect([...long].length).toBeLessThanOrEqual(60);
    expect(long.endsWith('…')).toBe(true);
    expect(chatSubjectLine({ kind: 'server', id: 'pve-02', name: 'pve-02' })).toContain('server pve-02');
  });
});

describe('Home (CT-336)', () => {
  it('names things and reads JSON pointers', () => {
    expect(thingId('server', 'pve-02')).toBe('server:pve-02');
    expect(parseThingId('device:con_abc')).toEqual({ kind: 'device', id: 'con_abc' });
    expect(parseThingId('planet:x')).toBeNull();
    expect(thingHref('server', 'pve-02')).toBe('/things/server%3Apve-02');
    const doc = { data: [{ temp: 21.5 }], 'a/b': { '~': 1 } };
    expect(jsonPointerGet(doc, '/data/0/temp')).toBe(21.5);
    expect(jsonPointerGet(doc, '/a~1b/~0')).toBe(1);
    expect(jsonPointerGet(doc, '/data/1/temp')).toBeUndefined();
    expect(jsonPointerGet(doc, '')).toBe(doc);
  });
});

describe('tool limits (CT-341)', () => {
  it('words a limit plainly', () => {
    expect(limitText({ min: 16, max: 24 }, '°C')).toBe('only between 16 and 24 °C');
    expect(limitText({ choices: ['eco', 'comfort', 'boost'] }, undefined, { eco: 'Eco' })).toBe(
      'only Eco, comfort or boost',
    );
  });
});
