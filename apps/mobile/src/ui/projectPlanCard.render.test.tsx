/**
 * A software project's plan as its card in the chat, on the phone (Whombat projects.md): the project's start and end,
 * with Open project; the steps to read before the Go ahead; how it ended once it did; never a live status.
 */
import { projectPlanCard } from '@whombat/client';
import type { Plan, PlanProject } from '@whombat/core';
import { describe, expect, it, vi } from 'vitest';
import { codeProjectPlan } from '../fixtures/code';
import { renderOnPhone } from '../test/render';
import { ProjectPlanCard } from './projectPlanCard';

// The card's mark is the strip's (projectCard.tsx), whose links open through the navigator.
vi.mock('../navigation/hooks', () => ({ useOpenUrl: () => vi.fn() }));

const plan = (state: PlanProject['state'] = 'running') => {
  const p = codeProjectPlan(Date.now(), 'bur_burrow-hq', 'cnv_chat');
  return { ...p, project: { ...(p.project as PlanProject), state } } as Plan & { project: PlanProject };
};

async function draw(state: PlanProject['state'], onOpen?: () => void) {
  const phone = await renderOnPhone(<ProjectPlanCard view={projectPlanCard(plan(state))} onOpen={onOpen} />);
  const ids = () =>
    ['View', 'Text'].flatMap((type) => phone.all(type).map((n) => String(n.props.testID ?? '')));
  const has = (id: string) => ids().includes(id);
  const text = () => phone.texts().join('\n');
  return { phone, has, text };
}

describe('a project’s card in the chat, on the phone', () => {
  it('says what the project is and opens it, with no live status of its own', async () => {
    const onOpen = vi.fn();
    const { phone, has, text } = await draw('running', onOpen);
    try {
      expect(text()).toContain('Project · acme/shop');
      expect(text()).toContain('Whombat Home stage two');
      expect(text()).toContain('8 steps');
      expect(text()).toContain('Gemini 4 Neon builds');
      expect(has('project-plan-roadmap')).toBe(false);
      expect(has('project-plan-state')).toBe(false);
      expect(has('project-plan-outcome')).toBe(false);
      for (const word of ['Show more', 'Current step', 'Details', 'Step 5 of 8'])
        expect(text()).not.toContain(word);
      const open = phone.buttons().find((b) => b.label.startsWith('Open project'));
      expect(open?.label).toContain('Whombat Home stage two');
      await open?.press();
      expect(onOpen).toHaveBeenCalled();
    } finally {
      await phone.unmount();
    }
  });

  it('lists the steps to read before the Go ahead', async () => {
    const { phone, has, text } = await draw('roadmap', vi.fn());
    try {
      expect(has('project-plan-roadmap')).toBe(true);
      expect(text()).toContain('Waiting for your go-ahead');
      for (const title of ['Rooms from the hub', 'Rooms page', 'Polish and the Dutch words'])
        expect(text()).toContain(title);
    } finally {
      await phone.unmount();
    }
  });

  it('says how it ended once it did', async () => {
    const { phone, has, text } = await draw('finished', vi.fn());
    try {
      expect(has('project-plan-outcome')).toBe(true);
      expect(text()).toContain('Done');
      expect(has('project-plan-roadmap')).toBe(false);
    } finally {
      await phone.unmount();
    }
  });

  it('has no Open project for someone the project isn’t for', async () => {
    const { phone } = await draw('running');
    try {
      expect(phone.buttons().some((b) => b.label.startsWith('Open project'))).toBe(false);
    } finally {
      await phone.unmount();
    }
  });
});
