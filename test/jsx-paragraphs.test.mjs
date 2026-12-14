import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import { compileMdx } from '../dist/compiler.js';
import { createMdxElement } from '../dist/runtime.js';
import { getTemplate } from '../dist/Story.js';

const require = createRequire(import.meta.url);
const mdx1 = require('mdx-legacy-compiler');
const { MDXProvider, mdx } = require('@mdx-js/react');
const babel = require('@babel/core');
const components = {
  h1: ({ children }) => React.createElement('h2', null, children),
  p: ({ children }) => React.createElement('p', { 'data-body': true }, children),
  TextL: ({ children }) => React.createElement('div', { 'data-typography': 'TextL' }, children),
  Grid: ({ children }) => React.createElement('section', null, children),
  BodyM: ({ children }) => React.createElement('div', { 'data-typography': 'BodyM' }, children),
  Link: ({ children, href }) => React.createElement('a', { href }, children),
  Button: () => React.createElement('button', null, 'списке'),
};
const compile = (source, options = {}) =>
  compileMdx(source, {
    knownComponents: new Set(Object.keys(components)),
    unknownComponents: 'error',
    ...options,
  });
const render = async (source, options) =>
  renderToStaticMarkup(await createMdxElement(await compile(source, options), { components }));
async function legacy(source) {
  const code = await mdx1(source, { skipExport: true });
  const result = await babel.transformAsync(code, {
    presets: [require('@babel/preset-react'), require('@babel/preset-env')],
    configFile: false,
    babelrc: false,
  });
  const Content = new Function('React', 'mdx', `${result.code}; return MDXContent;`)(React, mdx);
  return renderToStaticMarkup(
    React.createElement(MDXProvider, { components }, React.createElement(Content))
  );
}
const heading =
  '<h1 style={{ margin: "0 0 24px", textAlign: "center" }}>\n      Рекомендации участникам\n    </h1>';
const hr =
  '<TextL color="#0808088F" style={{margin: \'0\'}}>\n  Поговорим о ваших интересах, опыте и мотивации, а затем расскажем\n  о SberDevices и командах.\n</TextL>\n';

for (const [label, source] of [
  ['real heading', heading],
  ['real HR TextL', hr],
  ['generic Grid', '<Grid>\nBody\n</Grid>'],
]) {
  test(`opt-in retains legacy direct typography for ${label}`, async () => {
    const expected = await legacy(source);
    assert.doesNotMatch(expected, /<p/);
    const native = await render(source);
    assert.match(native, /<p data-body="true">/);
    assert.equal(await render(source, { legacyTightJsxParagraphs: false }), native);
    const compatible = await render(source, { legacyTightJsxParagraphs: true });
    assert.doesNotMatch(compatible, /<p/);
    const text = (html) =>
      new JSDOM(html).window.document.body.textContent.replace(/[\r\n\t ]+/g, ' ');
    assert.equal(text(compatible), text(expected));
    if (label === 'real heading') assert.equal(compatible, expected);
    if (label === 'real HR TextL') assert.match(compatible, /расскажем\nо SberDevices/);
  });
}

for (const [label, source] of [
  [
    'Student footer address',
    '<BodyM>\n© 1997—2026 ПАО Сбербанк.\n<br />\n<Link href="/address">Россия, Москва</Link>\n</BodyM>',
  ],
  [
    'Student footer license',
    '<BodyM>\nПАО Сбербанк. Генеральная лицензия Банка России на\n<br />\nосуществление банковских операций №1481 от 11.08.2015\n</BodyM>',
  ],
  [
    'leading JSX sibling',
    '<BodyM>\n<Link href="/policy">Политика</Link>\n<br />\nПродолжение текста\n</BodyM>',
  ],
]) {
  test(`opt-in retains MDX1 mixed children for ${label}`, async () => {
    for (const newline of ['\n', '\r\n']) {
      const input = source.replaceAll('\n', newline);
      const expected = await legacy(input);
      assert.doesNotMatch(expected, /<p/);
      const native = await render(input);
      assert.match(native, /<p data-body="true">/);
      assert.equal(await render(input, { legacyTightJsxParagraphs: false }), native);
      assert.equal(await render(input, { legacyTightJsxParagraphs: true }), expected);
    }
  });
}

test('explicit spacing, paragraphs and Markdown blocks retain the native structure', async () => {
  for (const source of [
    '<TextL>\n\nParagraph\n</TextL>',
    '<TextL>\n\nParagraph\n\n</TextL>',
    '<TextL>\n<p>Explicit paragraph</p>\n</TextL>',
    '<Grid>\n# Nested heading\n</Grid>',
    '<Grid>\n- first\n- second\n</Grid>',
    '<Grid>\n| A | B |\n| - | - |\n| x | y |\n</Grid>',
    '<Grid>\n```js\nconst x = { value: 1 };\n```\n</Grid>',
    '<TextL>\n{/* hidden */}\n\nParagraph\n</TextL>',
    '<BodyM>\n\nFirst\n<br />\nSecond\n</BodyM>',
    '<BodyM>\nFirst\n\n<br />\nSecond\n</BodyM>',
    '<BodyM>\nFirst\n<br />\n\nSecond\n</BodyM>',
    '<BodyM>\nFirst\n<br />\n<p>Explicit paragraph</p>\n</BodyM>',
    '<Grid>\nFirst\n<br />\n# Heading\n</Grid>',
  ])
    assert.equal(
      await render(source, { legacyTightJsxParagraphs: true }),
      await render(source),
      source
    );
});

test('tight opening uses the MDX1 first boundary before later plain paragraphs in legacy mode', async () => {
  const source = '<TextL>\nFirst\n\nSecond\n</TextL>';
  const expected = await legacy(source);
  assert.equal(
    expected,
    '<div data-typography="TextL">First<p data-body="true">Second</p></div>'
  );
  assert.equal(await render(source, { legacyTightJsxParagraphs: true }), expected);
});

test('tight opening retains both plain paragraphs when legacy mode is off', async () => {
  const source = '<TextL>\nFirst\n\nSecond\n</TextL>';
  const expected = '<div data-typography="TextL"><p data-body="true">First</p><p data-body="true">Second</p></div>';
  assert.equal(await render(source), expected);
  assert.equal(await render(source, { legacyTightJsxParagraphs: false }), expected);
});

test('opt-in ignores whitespace-only blank lines before the closing tag as MDX1 did', async () => {
  for (const newline of ['\n', '\r\n']) {
    for (const closingLines of [2, 3, 5]) {
      const source = `<TextL>${newline}Body${newline.repeat(closingLines)}</TextL>`;
      const expected = await legacy(source);
      assert.doesNotMatch(expected, /<p/);
      assert.match(await render(source), /<p/);
      assert.equal(await render(source, { legacyTightJsxParagraphs: true }), expected);
    }
  }
});

test('opt-in keeps inline Markdown, expressions, code and hard line breaks', async () => {
  const html = await render(
    '<TextL>\n**bold** and [link](/docs), {"expression"}, `literal <tag>`  \nnext\n</TextL>',
    { legacyTightJsxParagraphs: true }
  );
  assert.doesNotMatch(html, /<p/);
  assert.match(
    html,
    /<strong>bold<\/strong> and <a href="\/docs">link<\/a>, expression, <code>literal &lt;tag&gt;<\/code><br\/>\nnext/
  );
});

for (const [label, source] of [
  ['email inside explicit anchor', '<a href="mailto:mayaki@sber.ru">\n  mayaki@vbudushee.ru\n</a>'],
  ['email inside inline anchor', '<a href="mailto:mayaki@sber.ru">mayaki@vbudushee.ru</a>'],
  ['email inside bold JSX', '<b>\n  SberU@sber.ru\n</b>'],
  ['literal URLs inside tight JSX', '<TextL>\nhttps://example.com and www.example.com\n</TextL>'],
  ['email inside nested inline JSX', '<TextL>\nContact <b>mail@example.com</b> now\n</TextL>'],
  [
    'explicit NBSP before JSX sibling',
    '<TextL>\n  Если нет в{" "}\n  <Button />, отдельно\n</TextL>',
  ],
]) {
  test(`opt-in preserves MDX1 ${label}`, async () => {
    for (const newline of ['\n', '\r\n']) {
      const input = source.replaceAll('\n', newline);
      const expected = await legacy(input);
      const native = await render(input);
      assert.notEqual(
        native,
        expected,
        'the fixture must exercise an intentional native MDX3 difference'
      );
      assert.equal(await render(input, { legacyTightJsxParagraphs: false }), native);
      assert.equal(await render(input, { legacyTightJsxParagraphs: true }), expected);
    }
  });
}

test('legacy JSX compatibility retains Markdown autolinks, links, tables and strikethrough', async () => {
  for (const source of [
    'mail@example.com and https://example.com and www.example.com',
    '[explicit](https://example.com) and <a href="https://example.com">JSX link</a>',
    '~~removed~~\n\n| A | B |\n| - | - |\n| x | y |',
    '<TextL>\n\nmail@example.com\n\n</TextL>',
    '<TextL>\n[explicit](https://example.com) and ~~removed~~\n</TextL>',
  ]) {
    const native = await render(source);
    const compatible = await render(source, { legacyTightJsxParagraphs: true });
    assert.equal(
      compatible.replace(/<p data-body="true">|<\/p>/g, ''),
      native.replace(/<p data-body="true">|<\/p>/g, '')
    );
  }
});

for (const [label, content] of [
  ['Markdown strong siblings', '**one**\n**two**'],
  ['Markdown link siblings', '[first](/one)\n[second](/two)'],
  ['inline code siblings', '`one`\n`two`'],
]) {
  test(`legacy JSX preserves the soft break between ${label}`, async () => {
    const source = `<TextL>\n${content}\n</TextL>`;
    const native = await render(source);
    const compatible = await render(source, { legacyTightJsxParagraphs: true });
    assert.equal(compatible, native.replace(/<p data-body="true">|<\/p>/g, ''));
  });
}

test('unwrapped literal autolinks preserve the whitespace between adjacent addresses', async () => {
  for (const newline of ['\n', '\r\n']) {
    const source = '<b>\nfoo@example.com\nbar@example.com\n</b>'.replaceAll('\n', newline);
    const compatible = await render(source, { legacyTightJsxParagraphs: true });
    assert.doesNotMatch(compatible, /<a/);
    assert.match(compatible, /foo@example.com\s+bar@example.com/);
    const text = (html) => new JSDOM(html).window.document.body.textContent.replace(/\s+/g, ' ');
    assert.equal(text(compatible), text(await legacy(source)));
  }
});

for (const [label, source] of [
  ['bold email followed by NBSP', '<p>на почту <b>\n  SberU@sber.ru\n</b> — мы ускорим</p>'],
  ['plain bold text followed by NBSP', '<p>перед <b>\n  важный текст\n</b> — после</p>'],
]) {
  test(`legacy JSX trims only layout whitespace at inline element edges: ${label}`, async () => {
    for (const newline of ['\n', '\r\n']) {
      const input = source.replaceAll('\n', newline);
      const expected = await legacy(input);
      const native = await render(input);
      assert.notEqual(native, expected);
      assert.equal(await render(input, { legacyTightJsxParagraphs: false }), native);
      assert.equal(await render(input, { legacyTightJsxParagraphs: true }), expected);
    }
  });
}

test('legacy JSX link and whitespace compatibility retains later source coordinates', async () => {
  for (const newline of ['\n', '\r\n']) {
    const prefix = '<TextL>\nmail@example.com{" "}\n<Button />\n</TextL>\n\n'.replaceAll(
      '\n',
      newline
    );
    for (const legacyTightJsxParagraphs of [false, true]) {
      await assert.rejects(
        compile(prefix + '<Unknown />', { legacyTightJsxParagraphs }),
        (error) => error.ruleId === 'unknown-component' && error.line === 6 && error.column === 1
      );
      await assert.rejects(
        compile(prefix + '{value +}', { legacyTightJsxParagraphs }),
        (error) => error.ruleId === 'acorn' && error.line === 6 && error.column === 9
      );
    }
  }
});

test('opening boundary uses parsed attribute positions and supports CRLF and fragments', async () => {
  for (const source of [
    '<TextL title={"a > b"}\n\n style={{margin:"0"}}>\nBody\n</TextL>',
    '<TextL {...{title:"a > b"}}>\r\nBody\r\n</TextL>',
    '<>\nBody\n</>',
    '<Grid>\n<TextL>\nBody\n</TextL></Grid>',
  ]) {
    assert.match(await render(source), /<p/);
    assert.doesNotMatch(await render(source, { legacyTightJsxParagraphs: true }), /<p/);
  }
});

test('explicit multiline p remains an explicit paragraph without an automatic nested p', async () => {
  assert.equal(
    await render('<TextL>\n<p>\nExplicit\n</p>\n</TextL>', { legacyTightJsxParagraphs: true }),
    '<div data-typography="TextL"><p data-body="true">Explicit</p></div>'
  );
});

test('both modes preserve original errors after tight JSX', async () => {
  for (const newline of ['\n', '\r\n']) {
    const prefix = ['<TextL>', 'Body', '</TextL>', '', ''].join(newline);
    for (const legacyTightJsxParagraphs of [false, true]) {
      await assert.rejects(
        compile(prefix + '<Unknown />', { legacyTightJsxParagraphs }),
        (e) => e.ruleId === 'unknown-component' && e.line === 5 && e.column === 1
      );
      await assert.rejects(
        compile(prefix + '{value +}', { legacyTightJsxParagraphs }),
        (e) => e.ruleId === 'acorn' && e.line === 5 && e.column === 9
      );
    }
  }
});

test('common Story preview selects the same legacy typography mode as migrated renderers', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://example.test' });
  const previous = Object.getOwnPropertyDescriptors(globalThis);
  Object.defineProperties(globalThis, {
    window: { configurable: true, value: dom.window },
    document: { configurable: true, value: dom.window.document },
    navigator: { configurable: true, value: dom.window.navigator },
    IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
  });
  window.parent.postMessage = () => {};
  const root = createRoot(document.getElementById('root'));
  const View = getTemplate(components, ({ children }) =>
    React.createElement('section', null, children)
  );
  try {
    await React.act(async () => {
      root.render(React.createElement(View, { source: heading }));
      await new Promise((resolve) => setTimeout(resolve, 150));
    });
    assert.equal(document.querySelectorAll('h2').length, 2);
    assert.equal(document.querySelectorAll('h2 p').length, 0);
  } finally {
    await React.act(async () => root.unmount());
    dom.window.close();
    for (const name of ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT']) {
      if (previous[name]) Object.defineProperty(globalThis, name, previous[name]);
      else delete globalThis[name];
    }
  }
});
