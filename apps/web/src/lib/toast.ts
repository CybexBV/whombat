import { type ToastApi, useToast } from '../components/Toast';

/** The page's toasts, or null where there are none (a card drawn on its own, as in a test). */
export function useToastIfAny(): ToastApi | null {
  try {
    // biome-ignore lint/correctness/useHookAtTopLevel: useToast reads its context before it throws, so every render calls the same hooks in the same order, with or without a provider.
    return useToast();
  } catch {
    return null;
  }
}
