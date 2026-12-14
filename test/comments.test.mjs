import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { evaluate } from '@mdx-js/mdx';
import { normalizeMdxComments } from '../dist/comments.js';

const require = createRequire(import.meta.url);
const mdx1 = require('mdx-legacy-compiler');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { MDXProvider, mdx } = require('@mdx-js/react');
const babel = require('@babel/core');
const runtime = require('react/jsx-runtime');
const components = {
  Grid: ({ children }) => React.createElement('section', null, children),
  Button: () => React.createElement('button', null, 'Записаться'),
};
const whole = `{/* <!-- <Grid>\n<DsplS>Скрыто</DsplS>\n</Grid> --> */}`;
const mixed = `${whole}\n\n<Grid>Экскурсия<Button /></Grid>`;
async function legacy(source) {
  const code = await mdx1(await normalizeMdxComments(source), { skipExport: true });
  const result = await babel.transformAsync(code, { presets: [require('@babel/preset-react'), require('@babel/preset-env')], configFile: false, babelrc: false });
  const Content = new Function('React', 'mdx', `${result.code}; return MDXContent;`)(React, mdx);
  return renderToStaticMarkup(React.createElement(MDXProvider, { components }, React.createElement(Content)));
}
async function preview(source) {
  const result = await evaluate(source, runtime);
  return renderToStaticMarkup(React.createElement(result.default, { components }));
}
test('whole, mixed and nested multiline comments hide their contents with active MDX parity', async () => {
  for (const [source, active] of [[whole, false], [mixed, true], ['<Grid>Экскурсия{/* <!-- <Unknown /> --> */}<Button /></Grid>', true], ['<Grid>\n{/* <!-- <Unknown>\n<Bad />\n</Unknown> --> */}\nЭкскурсия\n<Button />\n</Grid>', true]]) {
    const before = await preview(source); const after = await legacy(source);
    for (const html of [before, after]) {
      assert.doesNotMatch(html, /Скрыто|DsplS|Unknown|Bad|<!--/);
      assert.equal(html.includes('Экскурсия'), active); assert.equal(html.includes('Записаться'), active);
      assert.equal((html.match(/<section/g) || []).length, active ? 1 : 0);
    }
  }
});
test('inline comments remove only comments without changing adjacent text or indentation', async () => {
  for (const [source, expected] of [['<Grid>before{/* hidden */}after</Grid>', '<Grid>beforeafter</Grid>'], ['before{/* multi\nline */}after', 'beforeafter'], ['{/* c */}<Unknown />', '<Unknown />'], ['{/* c */}text', 'text'], ['before {/* one */ /* two */} after', 'before  after']]) {
    assert.equal(await normalizeMdxComments(source), expected);
  }
  for (const source of ['before{/* hidden */}after', 'before{/* multi\nline */}after']) assert.equal(await legacy(source), await preview(source));
});
test('code, attributes, strings, malformed and legacy syntax remain unchanged', async () => {
  for (const source of ['```mdx\n{/* <Unknown /> */}\n```','text `{/* hi */}`','<Grid value="{/* hi */}" />','<Grid value={"{/* hi */}"} />','{"{/* hi */}"}','{/* comment */ 1}','<https://example.com>','{/* missing close','{/* a */}</>; <Unknown />; <>{/* b */}']) assert.equal(await normalizeMdxComments(source), source);
});
test('active malformed JSX still fails MDX1 compilation after normalization', async () => {
  const source = '{/* hidden */}\n\n<Grid><Button></Grid>';
  await assert.rejects(legacy(source), /closing tag/i);
});
test('a leading comment cannot hide an active unknown component from JSX validation', async () => {
  const normalized = await normalizeMdxComments('{/* c */}<Unknown />');
  const code = await mdx1(normalized, { skipExport: true });
  await assert.rejects(babel.transformAsync(code, {
    configFile: false, babelrc: false,
    presets: [require('@babel/preset-react')],
    plugins: [() => ({ visitor: { JSXOpeningElement(path) {
      if (path.node.name.type === 'JSXIdentifier' && path.node.name.name === 'Unknown') throw path.buildCodeFrameError('unknown component');
    } } })],
  }), /unknown component/);
});

test('null and undefined inputs keep the MDX 1 empty-document behavior', async () => {
  const emptyHtml = await legacy('');
  for (const source of [null, undefined]) {
    assert.equal(await normalizeMdxComments(source), '');
    assert.equal(await legacy(source), emptyHtml);
  }
});
