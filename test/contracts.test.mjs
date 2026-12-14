import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM } from 'jsdom';
const core = process.env.MDX_TEST_CORE ? await import(process.env.MDX_TEST_CORE) : {
  ...await import('../dist/compiler.js'), ...await import('../dist/runtime.js'),
};
const { compileMdx, createMdxElement, useHydratedMdx } = core;
const compile = (source) => compileMdx(source, { knownComponents: null, unknownComponents: 'ignore' });
const html = async (source, options) => renderToStaticMarkup(await createMdxElement(await compile(source), options));

test('contentWrapper wraps interactive content before provider without overriding native layouts', async () => {
  const options = { contentWrapper: { component: 'section', props: { 'data-content': 'inner' } }, provider: { component: 'article', props: { 'data-provider': 'outer' } } };
  assert.equal(await html('export default function Layout({children}) { return <main>{children}</main> }\n\ntext', options), '<article data-provider="outer"><section data-content="inner"><main><p>text</p></main></section></article>');
  assert.equal(await html('text', { ...options, components: { wrapper: ({ children }) => React.createElement('main', null, children) } }), '<article data-provider="outer"><section data-content="inner"><main><p>text</p></main></section></article>');
});

test('trailing heading annotations set IDs and protect code, expressions, comments and attributes', async () => {
  const source = '# Title {#first}\n\nSecond {#second}\n---\n\n```md\n# code {#hidden}\n```\n\n`{#inline}`\n\n<span title="{#attr}">{"{#string}"}{/* {#comment} */}</span>';
  const document = new JSDOM(await html(source)).window.document;
  assert.equal(document.querySelector('h1').id, 'first');
  assert.equal(document.querySelector('h1').textContent, 'Title');
  assert.equal(document.querySelector('h2').id, 'second');
  assert.equal(document.querySelectorAll('[id]').length, 2);
  assert.equal(document.querySelector('span').getAttribute('title'), '{#attr}');
  assert.equal(document.querySelector('span').textContent, '{#string}');
  assert.match(document.querySelector('pre').textContent, /\{#hidden\}/);
  await assert.rejects(compile('outside {#id}'));
  await assert.rejects(compile('# Title {#id} trailing'));
  await assert.rejects(compile('# Title {#one} {#two}'));
});

async function clientCheck(run) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://example.test' });
  const prior = new Map(['window','document','navigator','IS_REACT_ACT_ENVIRONMENT'].map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  Object.defineProperties(globalThis, { window: { configurable: true, value: dom.window }, document: { configurable: true, value: dom.window.document }, navigator: { configurable: true, value: dom.window.navigator }, IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true } });
  const pending = new Map(); let identifier = 0;
  window.requestIdleCallback = (callback) => { pending.set(++identifier, callback); return identifier; };
  window.cancelIdleCallback = (id) => pending.delete(id);
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.getElementById('root'));
  const flush = () => React.act(async () => { for (const callback of pending.values()) callback(); pending.clear(); await new Promise((resolve) => setTimeout(resolve, 5)); });
  try { await run({ root, pending, flush, container: document.getElementById('root') }); }
  finally { await React.act(async () => root.unmount()); dom.window.close(); for (const [name, descriptor] of prior) { if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name]; } }
}

test('nullable sources can become active and empty without hook-order or late async errors', async () => {
  const View = ({ source }) => useHydratedMdx(source);
  assert.equal(renderToStaticMarkup(React.createElement(View, { source: null })), '');
  await clientCheck(async ({ root, pending, flush, container }) => {
    await React.act(async () => root.render(React.createElement(View, { source: null })));
    let release; const gate = new Promise((resolve) => { release = resolve; });
    const source = { mdxVersion: 3, compiledSource: await compile('export const wait = await gate\n\nactive'), renderedOutput: '<p>saved</p>', scope: { gate } };
    await React.act(async () => root.render(React.createElement(View, { source })));
    await flush();
    await React.act(async () => root.render(React.createElement(View, { source: null })));
    assert.equal(container.innerHTML, ''); assert.equal(pending.size, 0);
    await React.act(async () => { release(); await new Promise((resolve) => setTimeout(resolve, 5)); });
    assert.equal(container.innerHTML, '');
  });
});

test('equivalent fresh source and component maps preserve interactive component state', async () => {
  function Counter() { const [count, setCount] = React.useState(0); return React.createElement('button', { onClick: () => setCount(count + 1) }, `click:${count}`); }
  const source = { mdxVersion: 3, compiledSource: await compile('<Counter />'), renderedOutput: '<p>saved</p>', scope: {} };
  const View = ({ value }) => useHydratedMdx(value, { components: { Counter }, onError: () => {} });
  await clientCheck(async ({ root, pending, flush, container }) => {
    await React.act(async () => root.render(React.createElement(View, { value: source })));
    await flush();
    await React.act(async () => container.querySelector('button').dispatchEvent(new window.MouseEvent('click', { bubbles: true })));
    assert.equal(container.querySelector('button').textContent, 'click:1');
    await React.act(async () => root.render(React.createElement(View, { value: { ...source, scope: {} } })));
    assert.equal(container.querySelector('button')?.textContent, 'click:1');
    assert.equal(pending.size, 0);
  });
});
