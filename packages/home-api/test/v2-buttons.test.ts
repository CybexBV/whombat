import { describe, expect, it } from 'vitest';
import { instantiateTemplate, type TemplateParam } from '../src/v2/index.js';
import { SCENE_IDS } from '../src/v2/rules-examples.js';

describe('Home API 2.54: a template with a button', () => {
  it('starts on the button and press the person chose, not the template’s own', () => {
    const body = {
      kind: 'steps',
      when: [{ on: 'button', button: { value: 'hall-keypad.top' }, press: { is: 'short' } }],
      onlyIf: [],
      do: [{ do: 'scene', scene: SCENE_IDS.kitchenDinner }],
      until: null,
    };
    const params = [
      {
        param: 'button',
        kind: 'button',
        name: 'Button',
        required: true,
        at: [{ part: 'when', index: 0, field: 'button' }],
      },
    ] as unknown as TemplateParam[];
    const chosen = { button: { value: 'study-remote.button-2' }, press: { is: 'scene', number: 4 } } as const;
    const made = instantiateTemplate({ body: body as never, params }, [
      { param: 'button', value: { kind: 'button', ...chosen } },
    ]);
    expect(made).toMatchObject({ ok: true, body: { when: [{ on: 'button', ...chosen }] } });
  });
});
