interface UnitTest {
  path: string;
  text: string;
}
export function readsTheTree(text: string): boolean;
export function selectReaders(tests: UnitTest[], changed: string[]): string[];
export function unitTests(root: string): UnitTest[];
