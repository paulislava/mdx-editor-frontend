import assert from 'node:assert/strict';
import test from 'node:test';

import { parseVisualMdx, stringifyVisualMdx } from '@paulislava/mdx-editor-frontend/visual-parser';

test('visual parser exposes source positions for project MDX syntax', () => {
  const table = '<BlogTable size={2}>\n  <table><tbody><tr><td>Текст</td></tr></tbody></table>\n</BlogTable>';
  const source = `# Заголовок {#id}\n\n<!-- заметка -->\n\n${table}\n`;
  const { children } = parseVisualMdx(source);

  assert.deepEqual(children.map((node) => node.type), ['heading', 'mdxLegacyHtmlComment', 'mdxJsxFlowElement']);
  assert.equal(children[0].children[1].value, 'id');
  assert.equal(source.slice(children[2].position.start.offset, children[2].position.end.offset), table);
});

test('stringifies GFM formatting and escapes a pipe in table cells', () => {
  const strikethrough = { type: 'delete', children: [{ type: 'text', value: 'strike' }] };
  assert.equal(stringifyVisualMdx({ type: 'paragraph', children: [strikethrough] }), '~~strike~~');
  assert.equal(
    stringifyVisualMdx({ type: 'tableCell', children: [{ type: 'text', value: 'A | B' }] }, true),
    'A \\| B'
  );
});
