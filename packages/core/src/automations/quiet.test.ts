import { describe, expect, it } from 'vitest';
import {
  AutomationDefinition,
  type AutomationDefinitionInput,
  type AutomationRecipeInput,
} from '../domain/automation.js';
import { AUTOMATION_AUTHORING_GUIDE } from './authoring.js';
import { automationFlow, planSections } from './plan.js';
import { recipeDefinition, recipeOf } from './recipes.js';
import { validateDefinition } from './validate.js';

const names = { agent: 'Dusty', conversationTitle: (id: string) => (id === 'cnv_chat' ? 'Chat' : undefined) };

const tickets: AutomationRecipeInput = {
  when: {
    kind: 'schedule',
    schedule: { kind: 'interval', everyMinutes: 15 },
    timeZone: 'Europe/Amsterdam',
  },
  job: 'custom',
  instructions: 'Look for new tickets in the help desk and sort them. Nothing new: NO_REPLY.',
  conversationId: 'cnv_chat',
};

const made = (recipe: AutomationRecipeInput) => AutomationDefinition.parse(recipeDefinition(recipe));

const custom = (steps: AutomationDefinitionInput['steps']) =>
  AutomationDefinition.parse({
    version: 1,
    conversationId: 'cnv_chat',
    triggers: [{ kind: 'schedule', schedule: { kind: 'interval', everyMinutes: 15 }, timeZone: 'UTC' }],
    steps,
  });

const postsLine = (d: AutomationDefinition) =>
  planSections(d, [], names).find((s) => s.id === 'posts')?.lines[0]?.text ?? '';
const doesDetail = (d: AutomationDefinition) =>
  planSections(d, [], names).find((s) => s.id === 'does')?.lines[0]?.detail ?? null;

describe('a quiet agent step', () => {
  it('comes from a quiet recipe, which reads back as that recipe', () => {
    const d = made({ ...tickets, quiet: true });
    expect(d.steps[0]).toMatchObject({ kind: 'dispatch_agent', quiet: true });
    expect(recipeOf(d)?.quiet).toBe(true);
    expect(validateDefinition(d).ok).toBe(true);
  });

  it('is off unless asked, and a recipe that says off makes the same definition as one that says nothing', () => {
    const plain = made(tickets);
    expect(plain.steps[0]).not.toHaveProperty('quiet');
    expect(made({ ...tickets, quiet: false })).toEqual(plain);
    expect(recipeOf(plain)).not.toBeNull();
  });

  it('is said on the plan card: where the runs show and what the agent does', () => {
    const loud = made(tickets);
    const quiet = made({ ...tickets, quiet: true });
    expect(postsLine(quiet)).not.toBe(postsLine(loud));
    expect(postsLine(quiet)).toContain('Chat');
    expect(postsLine(quiet)).toContain('Dusty');
    expect(doesDetail(loud)).toBeNull();
    expect(doesDetail(quiet)).toBeTruthy();
    // The page that says what happens step by step reads the same line.
    const [start] = automationFlow(quiet, [], names);
    expect(start?.kind === 'when' ? start.details : []).toContain(postsLine(quiet));
  });

  it('in Dutch too', () => {
    const quiet = made({ ...tickets, quiet: true });
    const nl = planSections(quiet, [], { ...names, locale: 'nl-NL' }).find((s) => s.id === 'posts');
    expect(nl?.lines[0]?.text).not.toBe(postsLine(quiet));
    expect(nl?.lines[0]?.text).toContain('Dusty');
  });

  it('keeps the usual thread line when another step posts anyway', () => {
    const steps: AutomationDefinitionInput['steps'] = [
      { id: 'ask', kind: 'dispatch_agent', prompt: 'Look', quiet: true },
      { id: 'tell', kind: 'post_message', text: 'Done: {{steps.ask.reply}}' },
    ];
    const mixed = custom(steps);
    const loud = custom([
      { ...steps[0], quiet: false } as (typeof steps)[number],
      steps[1] as (typeof steps)[number],
    ]);
    expect(postsLine(mixed)).toBe(postsLine(loud));
    expect(doesDetail(mixed)).toBeTruthy();
  });

  it('is in the guide the agent writes automations from', () => {
    expect(AUTOMATION_AUTHORING_GUIDE).toContain('quiet?');
    expect(AUTOMATION_AUTHORING_GUIDE).toContain('quiet?:true');
  });
});
