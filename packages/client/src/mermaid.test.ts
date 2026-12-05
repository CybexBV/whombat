import { describe, expect, it } from 'vitest';
import { type DiagramTheme, escapeHtml, mermaidDocument, mermaidScriptElement } from './mermaid';

const THEME: DiagramTheme = {
  dark: false,
  background: '#fffdf9',
  node: '#f1ece4',
  text: '#221d18',
  line: '#6e655c',
  accent: '#7d6353',
  secondary: '#ece5da',
  font: '"Bricolage Grotesque", system-ui, sans-serif',
};

describe('a diagram page’s runtime element', () => {
  it('escapes the runtime’s address in its element', () => {
    expect(mermaidScriptElement('/m.js?a="b"&c')).toBe('<script src="/m.js?a=&quot;b&quot;&amp;c"></script>');
  });
});

describe('a diagram page', () => {
  it('escapes the source, loads the runtime from this origin and starts in strict mode', () => {
    const doc = mermaidDocument(
      'graph TD\n  A["</pre><script>alert(1)</script>"] --> B',
      'http://localhost/assets/mermaid.js',
      THEME,
    );
    expect(doc).toContain(escapeHtml('A["</pre><script>alert(1)</script>"]'));
    expect(doc).not.toContain('<script>alert(1)');
    expect(doc).toContain('<script src="http://localhost/assets/mermaid.js"></script>');
    expect(doc).toContain('"securityLevel":"strict"');
    expect(doc).toContain('"startOnLoad":false');
    expect(doc).toContain('"primaryTextColor":"#221d18"');
  });

  it('keeps theme values from closing the style or script they sit in', () => {
    const doc = mermaidDocument('graph TD; A', '/m.js', {
      ...THEME,
      text: 'red</style><script>x()</script>',
    });
    expect(doc.match(/<\/style>/g)).toHaveLength(1);
    expect(doc).not.toContain('<script>x()');
  });
});
