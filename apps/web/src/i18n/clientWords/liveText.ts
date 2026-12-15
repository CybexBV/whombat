/**
 * How a package's words follow the page's language (`../clientWords.ts`): one object whose every read picks
 * the words of the language shown at that moment.
 */
import { currentLocale } from '../provider';

type Path = readonly PropertyKey[];

function isTree(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function at(root: unknown, path: Path): unknown {
  let value = root;
  for (const key of path) value = isTree(value) ? Reflect.get(value, key) : undefined;
  return value;
}

/**
 * The package's words under one name, read in the page's language at every use. Building them has no effect
 * outside the object it gives back, so each call is marked pure (`#__PURE__`): a bundle leaves out the words
 * nobody reads.
 */
export function liveText<T extends object>(make: (locale?: string) => T): T {
  const english = make();
  let cache: { tag: string | undefined; words: T } = { tag: undefined, words: english };
  const now = (): T => {
    const tag = currentLocale();
    if (cache.tag !== tag) cache = { tag, words: tag ? make(tag) : english };
    return cache.words;
  };
  const branches = new Map<string, object>();
  const branch = (path: Path): object => {
    const id = path.map(String).join('\u0000');
    const known = branches.get(id);
    if (known) return known;
    const target = at(english, path);
    // Copy the target shallowly so frozen cached word trees never violate Proxy [[Get]] invariants
    // when returning child proxies or another locale's strings.
    const made = new Proxy(isTree(target) ? { ...target } : {}, {
      get(_target, key) {
        const value = at(now(), [...path, key]);
        return isTree(value) ? branch([...path, key]) : value;
      },
    });
    branches.set(id, made);
    return made;
  };
  return branch([]) as T;
}
