import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import React from 'react';
import { renderToStaticMarkup, renderToString } from 'react-dom/server';
import { compileMdx } from '../dist/compiler.js';
import { createMdxElement, useHydratedMdx } from '../dist/runtime.js';
const require = createRequire(import.meta.url);
const components = { Grid: ({ children }) => React.createElement('section', null, children) };
const compile = (source, options = {}) => compileMdx(source, { knownComponents: new Set(['Grid']), unknownComponents: 'error', ...options });
const markup = async (source, options = {}, runtimeOptions = {}) => renderToStaticMarkup(await createMdxElement(await compile(source, options), { components, ...runtimeOptions }));
test('modern Markdown nested in JSX renders as a heading', async () => {
  assert.match(await markup('<Grid>\n# Nested heading\n</Grid>'), /<section><h1>Nested heading<\/h1><\/section>/);
});
test('native comments keep active source and original error positions', async () => {
  for (const source of ['{/* <!-- <Unknown /> --> */}\n\n<Grid>active</Grid>', '<Grid>before{/* multi\nline */}after</Grid>']) {
    const html = await markup(source);
    assert.doesNotMatch(html, /Unknown|multi|line|<!--/);
    assert.match(html, /active|beforeafter/);
  }
  assert.doesNotMatch(await markup('{/* all\n<Unknown />\n*/}'), /Unknown/);
  await assert.rejects(compile('{/* first\nsecond\nthird */}\n\n<Unknown />'), (error) => error.line === 5 && /Unknown/.test(error.message));
  await assert.rejects(compile('{/* first\nsecond */}\n\n{true && <Unknown />}'), (error) => error.line === 4 && error.column === 10);
});

test('component policy covers expressions, callbacks and JSX props', async () => {
  for (const source of ['<Unknown />', '{true && <Unknown />}', '{[1].map(() => <Unknown />)}', '<Grid child={<Unknown />} />', '{true && <div><Unknown /><b>known sibling</b></div>}']) {
    await assert.rejects(compile(source), /Unknown/);
    assert.doesNotMatch(await markup(source, { unknownComponents: 'remove' }), /Unknown/);
  }
  assert.match(await compile('<Unknown />', { knownComponents: null }), /Unknown/);
  await assert.rejects(compile('<Grid><Broken></Grid>', { knownComponents: null }), /closing tag/i);
  const Group = { Item: () => React.createElement('strong', null, 'member') };
  assert.match(await markup('<Group.Item />', {}, { scope: { Group } }), /<strong>member<\/strong>/);
  assert.match(await markup('export const Local = () => <b>local</b>\n\n<Local />'), /<b>local<\/b>/);
  assert.match(await markup('{[() => <b>callback</b>].map((Local, index) => <Local key={index} />)}'), /callback/);
});

test('scope, module await, GFM and explicit lowercase components work', async () => {
  assert.match(await markup('export const answer = await Promise.resolve(value)\n\n{answer}', {}, { scope: { value: 42 } }), /42/);
  const custom = { ...components, a: ({ children }) => React.createElement('a', { 'data-custom': 'link' }, children), img: () => React.createElement('i', null, 'custom-image') };
  const html = await markup('<a href="/">link</a>\n\n<img src="/image.png" />\n\n~~removed~~\n\n| A |\n| - |\n| cell |', {}, { components: custom });
  assert.match(html, /data-custom="link"/); assert.match(html, /custom-image/); assert.match(html, /<del>removed<\/del>/); assert.match(html, /<table>/);
});

test('remote imports and re-exports fail explicitly', async () => {
  for (const source of ['import Thing from "./thing.js"\n\n<Thing />', 'export { value } from "./thing.js"', 'export * from "./thing.js"', '{import("./thing.js")}']) {
    await assert.rejects(compile(source, { knownComponents: null }), /Импорт и реэкспорт не поддерживаются/);
  }
});

test('SSR to client hydration preserves first HTML, hooks, click handlers and latest inputs', async () => {
  const { JSDOM } = require('jsdom');
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://example.test' });
  const previous = { window: global.window, document: global.document, navigator: global.navigator, IS_REACT_ACT_ENVIRONMENT: global.IS_REACT_ACT_ENVIRONMENT };
  global.window = dom.window; global.document = dom.window.document;
  Object.defineProperty(global, 'navigator', { configurable: true, value: dom.window.navigator });
  global.IS_REACT_ACT_ENVIRONMENT = true;
  const pending = new Map(); let nextId = 0;
  window.requestIdleCallback = (callback) => { pending.set(++nextId, callback); return nextId; };
  window.cancelIdleCallback = (id) => pending.delete(id);
  const { hydrateRoot } = require('react-dom/client');
  const act = React.act || require('react-dom/test-utils').act;
  let root;
  const originalHasOwn = Object.hasOwn;
  try {
    let calls = 0;
    function BrowserButton({ label }) { assert.ok(window.document); calls++; const [count, setCount] = React.useState(0); return React.createElement('button', { onClick: () => setCount(count + 1) }, `${label}:${count}`); }
    const compiledSource = await compile('<BrowserButton label={label} />', { knownComponents: new Set(['BrowserButton']) });
    const slowCompiledSource = await compile('export const ignored = await gate\n\n<BrowserButton label="old" />', { knownComponents: new Set(['BrowserButton']) });
    const source = { mdxVersion: 3, compiledSource, renderedOutput: '<p>saved HTML</p>', styleTag: '<style>ignored</style>', scope: { label: 'first', hasOwnProperty: 'shadowed' } };
    const hydratedComponents = { BrowserButton, hasOwnProperty: 'shadowed' };
    Object.hasOwn = undefined; // Chromium 88 has no Object.hasOwn.
    function View({ value, options = {} }) { return useHydratedMdx(value, { components: hydratedComponents, ...options }); }
    assert.equal(renderToString(React.createElement(View, { value: source })), '<div><p>saved HTML</p></div>');
    assert.equal(calls, 0, 'SSR must not execute interactive components');
    const container = document.getElementById('root'); container.innerHTML = '<div><p>saved HTML</p></div>';
    const recoverable = [];
    await act(async () => { root = hydrateRoot(container, React.createElement(View, { value: source }), { onRecoverableError: (error) => recoverable.push(error) }); });
    assert.equal(calls, 0); assert.equal(container.innerHTML, '<div><p>saved HTML</p></div>');
    await act(async () => { for (const callback of pending.values()) callback(); pending.clear(); await new Promise((resolve) => setTimeout(resolve, 5)); });
    assert.equal(container.querySelector('button').textContent, 'first:0');
    await act(async () => container.querySelector('button').dispatchEvent(new window.MouseEvent('click', { bubbles: true })));
    assert.equal(container.querySelector('button').textContent, 'first:1'); assert.deepEqual(recoverable, []);
    const nextScope = { label: 'second' };
    await act(async () => root.render(React.createElement(View, { value: source, options: { scope: nextScope } })));
    await act(async () => { for (const callback of pending.values()) callback(); pending.clear(); await new Promise((resolve) => setTimeout(resolve, 5)); });
    assert.equal(container.querySelector('button').textContent, 'second:0');
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const slowSource = { ...source, compiledSource: slowCompiledSource, scope: { gate } };
    await act(async () => root.render(React.createElement(View, { value: slowSource })));
    await act(async () => { for (const callback of pending.values()) callback(); pending.clear(); });
    await act(async () => root.render(React.createElement(View, { value: source })));
    await act(async () => { for (const callback of pending.values()) callback(); pending.clear(); release(); await new Promise((resolve) => setTimeout(resolve, 5)); });
    assert.equal(container.querySelector('button').textContent, 'first:0');
    const errors = [];
    const brokenSource = { ...source, compiledSource: 'throw new Error("evaluation failed")' };
    await act(async () => root.render(React.createElement(View, { value: brokenSource, options: { onError: (error) => errors.push(error.message) } })));
    await act(async () => { for (const callback of pending.values()) callback(); pending.clear(); await new Promise((resolve) => setTimeout(resolve, 5)); });
    assert.deepEqual(errors, ['evaluation failed']);
    await act(async () => root.render(React.createElement(View, { value: source })));
    await act(async () => { for (const callback of pending.values()) callback(); pending.clear(); await new Promise((resolve) => setTimeout(resolve, 5)); });
    await act(async () => container.querySelector('button').dispatchEvent(new window.MouseEvent('click', { bubbles: true })));
    assert.equal(container.querySelector('button').textContent, 'first:1');
    await act(async () => root.render(React.createElement(View, { value: source, options: { components: { ...hydratedComponents } } })));
    assert.equal(container.querySelector('button')?.textContent, 'first:1', 'a fresh equivalent component map must preserve state without a raw-HTML flash');
    assert.equal(pending.size, 0, 'equivalent component maps must not schedule another evaluation');
    const Replacement = () => React.createElement('button', null, 'new component');
    const replacementComponents = { BrowserButton: Replacement };
    await act(async () => root.render(React.createElement(View, { value: source, options: { components: replacementComponents } })));
    await act(async () => { for (const callback of pending.values()) callback(); pending.clear(); await new Promise((resolve) => setTimeout(resolve, 5)); });
    assert.equal(container.querySelector('button').textContent, 'new component');
    const Provider = ({ children, title }) => React.createElement('article', { 'data-provider': title }, children);
    const provider = { component: Provider, props: { title: 'outer' } };
    await act(async () => root.render(React.createElement(View, { value: source, options: { provider } })));
    await act(async () => { for (const callback of pending.values()) callback(); pending.clear(); await new Promise((resolve) => setTimeout(resolve, 5)); });
    assert.equal(container.querySelector('article').getAttribute('data-provider'), 'outer');
    assert.equal(container.querySelector('article button').textContent, 'first:0');
    let unmountRelease;
    const unmountSource = { ...slowSource, scope: { gate: new Promise((resolve) => { unmountRelease = resolve; }) } };
    await act(async () => root.render(React.createElement(View, { value: unmountSource })));
    await act(async () => { for (const callback of pending.values()) callback(); pending.clear(); });
    const callsBeforeUnmount = calls;
    await act(async () => root.unmount()); root = null;
    await act(async () => { unmountRelease(); await new Promise((resolve) => setTimeout(resolve, 5)); });
    assert.equal(calls, callsBeforeUnmount, 'late async completion must not render after unmount');
  } finally {
    Object.hasOwn = originalHasOwn;
    if (root) await act(async () => root.unmount()); dom.window.close();
    for (const [key, value] of Object.entries(previous)) Object.defineProperty(global, key, { configurable: true, writable: true, value });
  }
});

test('legacy JSX closing at the next Markdown boundary keeps its exact HTML', async () => {
  const source = '<div style={{borderRadius: "32px"}}>\n<TextM>required: ["query"]</TextM></div>\n\n<Grid>after</Grid>';
  const html = await markup(source, { knownComponents: new Set(['Grid', 'TextM']) }, { components: { ...components, TextM: ({ children }) => React.createElement('span', null, children) } });
  assert.match(html, /<div style="border-radius:32px"><span>required: \[&quot;query&quot;\]<\/span><\/div>/);
  assert.doesNotMatch(html, /<p>/);
  assert.match(html, /<section>after<\/section>/);
});

test('legacy boundary retries preserve code, strings, comments and original error coordinates', async () => {
  const boundary = '<div title="<not-a-tag>">\n<span>{"<also-not-a-tag>"}{/* hidden */}text</span></div>';
  const source = '```jsx\n<div><bad></div>\n```\n\n`<fake />`\n\n' + boundary + '\n\n' + boundary;
  const html = await markup(source);
  assert.match(html, /&lt;div&gt;&lt;bad&gt;&lt;\/div&gt;/);
  assert.match(html, /<code>&lt;fake \/&gt;<\/code>/);
  assert.equal((html.match(/title="&lt;not-a-tag&gt;"/g) || []).length, 2);
  assert.equal((html.match(/&lt;also-not-a-tag&gt;text/g) || []).length, 2);
  assert.doesNotMatch(html, /hidden/);
  const unknown = '<div child={<Unknown />}>\n<span>text</span></div>';
  await assert.rejects(compile(unknown), (error) => error.line === 1 && error.column === unknown.indexOf('<Unknown') + 1);
  const later = boundary + '\n\n' + boundary + '\n\n<Unknown />';
  await assert.rejects(compile(later), (error) => error.line === 7 && error.column === 1);
  await assert.rejects(compile('<div>\n<span>broken</div>'), /closing tag|Expected/);
});

test('legacy inline JSX with multiline attributes at a paragraph boundary renders links', async () => {
  const source = '<Grid>\n    Contact <a href="mailto:team@example.test\n?subject=hello\n&body=message">\nteam@example.test\n</a>\n</Grid>';
  const html = await markup(source);
  assert.match(html, /<a href="mailto:team@example.test\n\?subject=hello\n&amp;body=message">/);
  assert.match(html, /team@example.test/);
  assert.doesNotMatch(html, /\{&lt;a/);
});

test('lexical component bindings in loops and catch stay within their scope', async () => {
  const sources = [
    '{(() => { for (var Local of [() => <b>local</b>]) {} return <Local />; })()}',
    '{(() => { const output=[]; for (const Local of [() => <b>local</b>]) { output.push(<Local key="item" />); } return output; })()}',
    '{(() => { const output=[]; for (let Local = () => <b>local</b>, once = true; once; once = false) { output.push(<Local key="item" />); } return output; })()}',
    '{(() => { const output=[]; for (const Local in { span: true }) { output.push(<Local key="item">local</Local>); } return output; })()}',
    '{(() => { try { throw () => <b>local</b>; } catch (Local) { return <Local />; } })()}',
  ];
  for (const source of sources) { assert.match(await markup(source), /local/); assert.match(await markup(source, { unknownComponents: 'remove' }), /local/); }
  await assert.rejects(compile('{(() => { for (const Local of []) {} return <Local />; })()}'), /Local/);
});

test('implicit React supports expressions, Fragment and hooks without source imports', async () => {
  assert.match(await markup('{React.createElement("span", null, "works")}'), /<span>works<\/span>/);
  await assert.rejects(createMdxElement(await compile('text'), { scope: { React: {} } }), /React.*зарезервировано/);
  assert.match(await markup('<React.Fragment><b>fragment</b></React.Fragment>'), /<b>fragment<\/b>/);
  assert.match(await markup('export const Local = () => { const [value] = React.useState("hook"); return <b>{value}</b>; }\n\n<Local />'), /<b>hook<\/b>/);
});

const legacyNumericLinks = [
    '<Grid>\n  1. Visit{" "}\n  <a\n    href="/docs"\n  >\n    docs\n  </a>\n</Grid>',
    '<Grid>\n  2. Visit\u00a0\n  <a href="/docs">\n    docs\n  </a> and continue\n</Grid>',
    '<Grid>\n  1. Visit <a\n    href="/docs"\n    rel="noopener noreferrer"\n  >\n    docs\n  </a>\n</Grid>',
];
for (const [index, source] of legacyNumericLinks.entries()) {
    test(`legacy numeric text with multiline links preserves JSX text: ${index + 1}`, async () => {
        const { JSDOM } = require('jsdom');
        const html = await markup(source);
        const document = new JSDOM(html).window.document;
        assert.equal(document.querySelectorAll('section').length, 1);
        assert.equal(document.querySelectorAll('a[href="/docs"]').length, 1);
        assert.equal(document.querySelector('section').textContent.replace(/\s+/g, ' ').trim(), index === 1 ? '2. Visit docs and continue' : '1. Visit docs');
        assert.doesNotMatch(html, /<ol|<li/);
    });
}
test('numeric JSX compatibility rejects invalid expressions and preserves native Markdown lists', async () => {
    await assert.rejects(compile('<Grid>\n  1. Visit\n  <a\n    href={broken + }\n  >docs</a>\n</Grid>'), /Could not parse|Unexpected|expression/);
    await assert.rejects(compile('<Grid>\n  1. Visit <a\n    href="unterminated'), /Unexpected|closing|end of file/);
    const unknown = legacyNumericLinks[2].replace('</Grid>', '  <Unknown />\n</Grid>');
    const beforeUnknown = unknown.slice(0, unknown.indexOf('<Unknown'));
    await assert.rejects(compile(unknown), (error) => error.line === beforeUnknown.split('\n').length && error.column === beforeUnknown.length - beforeUnknown.lastIndexOf('\n'));
    const modern = await markup('<Grid>\n\n1. first\n2. second\n\n</Grid>');
    assert.match(modern, /<ol>/);
    assert.equal((modern.match(/<li>/g) || []).length, 2);
});

test('MDX exports shadow injected scope values', async () => {
    assert.match(await markup('export const title = "local"\n\n<div>{title}</div>', {}, { scope: { title: 'external' } }), /<div>local<\/div>/);
});

test('MDX exports do not collide with internal runtime bindings', async () => {
    assert.match(await markup('export const __mdxRuntime = "local"\n\n<div>{__mdxRuntime}</div>'), /<div>local<\/div>/);
});

const legacyParagraphSiblings = '<p>first</p>\r\n<p>second\n<a href="/docs">link</a></p>\r\n<p>last\n</p>\n';
test('complete JSX paragraph siblings with mixed CRLF and LF preserve paragraphs and links', async () => {
    const { JSDOM } = require('jsdom');
    const document = new JSDOM(await markup(legacyParagraphSiblings)).window.document;
    assert.deepEqual(Array.from(document.body.children, (element) => element.tagName), ['P', 'P', 'P']);
    assert.deepEqual(Array.from(document.body.children, (element) => element.textContent), ['first', 'secondlink', 'last']);
    assert.equal(document.querySelector('a').getAttribute('href'), '/docs');
    assert.equal(document.querySelector('a').textContent, 'link');
});
test('multiline styled links remain valid when Markdown closes their expression container early', async () => {
    const source = '<Grid>\n  <img src="/marker.png" />\n  Included\u00a0<a\n    href="/docs"\n    target="_blank"\n    style={{ borderBottom: "1px solid rgba(255, 255, 255, 0.96)" }}\n  >\n    docs\n  </a>.\n</Grid>';
    const { JSDOM } = require('jsdom');
    const document = new JSDOM(await markup(source)).window.document;
    assert.equal(document.querySelectorAll('section').length, 1);
    assert.equal(document.querySelectorAll('img').length, 1);
    const link = document.querySelector('a');
    assert.equal(link.getAttribute('href'), '/docs');
    assert.equal(link.getAttribute('target'), '_blank');
    assert.match(link.getAttribute('style'), /border-bottom:1px solid rgba\(255, 255, 255, 0.96\)/);
    assert.equal(document.querySelector('section').textContent.replace(/\s+/g, ' ').trim(), 'Included docs.');
});

test('JSX sibling recovery preserves surrounding Markdown, code and quoted attributes', async () => {
    const source = '# Heading\n\n```jsx\n<p>fenced</p>\n```\n\n`<p>inline</p>`\n\n' + legacyParagraphSiblings.replace('<p>first</p>', '<p title="<p>quoted</p>">first</p>') + '\nAfter **bold**';
    const html = await markup(source);
    const { JSDOM } = require('jsdom');
    const document = new JSDOM(html).window.document;
    assert.equal(document.querySelector('h1').textContent, 'Heading');
    assert.equal(document.querySelector('pre code').textContent.trim(), '<p>fenced</p>');
    assert.ok(Array.from(document.querySelectorAll('code')).some((element) => element.textContent === '<p>inline</p>'));
    assert.equal(document.querySelector('p[title]').getAttribute('title'), '<p>quoted</p>');
    assert.equal(document.querySelector('strong').textContent, 'bold');
    for (const broken of ['<p>first</p>\r\n<p>{value + }</p>\r\n<p>last\n</p>', '<p>first</p>\r\n<p>last\n</div>']) {
        await assert.rejects(compile(broken), /Could not parse|Unexpected|closing tag|Expected/);
    }
    const unknown = legacyParagraphSiblings.replace('second', '<Unknown />second');
    const before = unknown.slice(0, unknown.indexOf('<Unknown'));
    await assert.rejects(compile(unknown), (error) => error.line === before.split('\n').length && error.column === before.length - before.lastIndexOf('\n'));
});

test('recovered VFile diagnostic names use original source coordinates', async () => {
    const source = '<p title={<Unknown />}>first</p>\r\n<p>last\n</p>';
    await assert.rejects(compile(source), (error) => error.line === 1 && error.column === 11 && error.name === '1:11-1:22');
});
