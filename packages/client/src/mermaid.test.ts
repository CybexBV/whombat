import { describe, expect, it } from 'vitest';
import { mermaidScriptElement } from './mermaid';

describe('a diagram page’s runtime element', () => {
  it('escapes the runtime’s address in its element', () => {
    expect(mermaidScriptElement('/m.js?a="b"&c')).toBe('<script src="/m.js?a=&quot;b&quot;&amp;c"></script>');
  });
});
