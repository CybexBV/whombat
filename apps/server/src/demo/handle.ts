import type { Services } from '../services';
import type { DemoDirector, DemoOptions, PlayResult } from './director';

/**
 * Lazy handle for the demo storyline so production servers never load demo code or fixtures until demo mode runs.
 */
export class DemoHandle {
  readonly options: DemoOptions;
  #director: DemoDirector | null = null;
  #loading: Promise<DemoDirector> | null = null;

  constructor(
    private readonly services: Services,
    options: Partial<DemoOptions> = {},
  ) {
    this.options = { deployDelayMs: 1500, ...options };
  }

  async #load(): Promise<DemoDirector> {
    if (this.#director) return this.#director;
    this.#loading ??= import('./director').then(({ DemoDirector }) => {
      this.#director = new DemoDirector(this.services, this.options);
      return this.#director;
    });
    return this.#loading;
  }

  async play(burrowSlug?: string): Promise<PlayResult> {
    return (await this.#load()).play(burrowSlug);
  }

  async autoplay(burrowSlug?: string): Promise<PlayResult | { status: 'finished'; runNumber: number }> {
    return (await this.#load()).autoplay(burrowSlug);
  }

  async rewind(burrowSlug?: string): Promise<void> {
    return (await this.#load()).rewind(burrowSlug);
  }

  settled(): Promise<unknown> {
    return this.#director ? this.#director.settled() : Promise.resolve();
  }

  close(): void {
    this.#director?.close();
  }
}
