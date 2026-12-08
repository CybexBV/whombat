/**
 * The Home box coordinator a managed runtime runs, for the assistant's Home tools (docs/decisions/home.md HOM-108).
 * A module of its own so MCP serving and tools reach it without importing the managed runtime.
 */
import type { HomeBoxService } from './service';

const services = new WeakMap<object, HomeBoxService>();

/** The Home box service bound to `owner` (the server's `Services`), or null where none runs. */
export function homeBoxOf(owner: object): HomeBoxService | null {
  return services.get(owner) ?? null;
}

export function setHomeBoxFor(owner: object, homeBox: HomeBoxService): void {
  services.set(owner, homeBox);
}
