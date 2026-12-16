/**
 * The AI menu for T3 Code on the phone (a checklist's chip, `/code`, a prompt): its models as the chat's model rows
 * draw them. Pure.
 */
import type { ChatModelRow, DelegationAiMenuView } from '@whombat/client';

/** The menu's models as the chat's model rows draw them: the default first (id null), then each with its company. */
export function delegationAiModelRows(menu: DelegationAiMenuView, first: string): ChatModelRow[] {
  return [
    { id: null, label: first, description: null, isDefault: false, picked: menu.selected === '' },
    ...menu.models.map((m) => ({
      id: m.key,
      label: m.label,
      description: m.provider,
      isDefault: false,
      picked: m.key === menu.selected,
    })),
  ];
}
