import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import legacyMdxReact from '@mdx-js/react';
import { compileMdx } from '../dist/compiler.js';
import { createMdxElement } from '../dist/runtime.js';

const { mdx, MDXProvider } = legacyMdxReact;
const compile = (source) =>
  compileMdx(source, { knownComponents: null, unknownComponents: 'ignore' });
const render = async (source, options) =>
  renderToStaticMarkup(await createMdxElement(await compile(source), options));
const legacy = (element, components) =>
  renderToStaticMarkup(React.createElement(MDXProvider, { components }, element));
const GlobalA = ({ components, ...props }) =>
  React.createElement('a', { ...props, 'data-global': 'a' });
const GlobalSpan = ({ components, ...props }) =>
  React.createElement('mark', { ...props, 'data-global': 'span' });

test('local object overrides jsx type and preserves component props and React key', async () => {
  const received = [];
  const LocalA = (props) => {
    received.push(props);
    const { components, ...rest } = props;
    return React.createElement('a', { ...rest, 'data-local': 'a' });
  };
  const local = Object.freeze({ a: LocalA });
  const Inspect = ({ children }) => {
    assert.equal(children.key, 'stable-key');
    return children;
  };
  const components = Object.freeze({ a: GlobalA, Inspect });
  const expected = legacy(
    React.createElement(
      Inspect,
      null,
      mdx('a', { components: local, title: 'keep', key: 'stable-key' }, 'brand')
    ),
    components
  );
  assert.equal(expected, '<a title="keep" data-local="a">brand</a>');
  received.length = 0;
  assert.equal(
    await render(
      '<Inspect><a components={local} title="keep" key="stable-key">brand</a></Inspect>',
      { components, scope: { local } }
    ),
    expected
  );
  assert.equal(received.length, 1);
  assert.equal(received[0].components, local);
  assert.equal(received[0].title, 'keep');
  assert.equal(received[0].children, 'brand');
  assert.equal(components.a, GlobalA);
});

test('local function receives the global map and overrides jsx without mutating it', async () => {
  const contexts = [];
  const LocalA = ({ components, ...props }) =>
    React.createElement('a', { ...props, 'data-local': 'function' });
  const local = (context) => {
    contexts.push(context);
    assert.equal(context.a, GlobalA);
    assert.equal(context.span, GlobalSpan);
    return Object.freeze({ a: LocalA });
  };
  const components = Object.freeze({ a: GlobalA, span: GlobalSpan });
  const expected = legacy(mdx('a', { components: local }, 'brand'), components);
  contexts.length = 0;
  assert.equal(
    await render('<a components={local}>brand</a>', { components, scope: { local } }),
    expected
  );
  assert.equal(contexts.length, 1);
  assert.deepEqual(components, { a: GlobalA, span: GlobalSpan });
});

test('local object selects jsxs parent without leaking to children or siblings', async () => {
  const LocalA = ({ components, ...props }) =>
    React.createElement('a', { ...props, 'data-local': 'parent' });
  const local = Object.freeze({
    a: LocalA,
    span: () => {
      throw new Error('local map leaked into descendants');
    },
  });
  const components = Object.freeze({ a: GlobalA, span: GlobalSpan });
  const expected = legacy(
    React.createElement(
      React.Fragment,
      null,
      mdx('a', { components: local }, mdx('span', null, 'child'), mdx('b', null, 'second')),
      mdx('a', { href: '/sibling' }, 'sibling')
    ),
    components
  );
  const actual = await render(
    '<><a components={local}><span>child</span><b>second</b></a><a href="/sibling">sibling</a></>',
    { components, scope: { local } }
  );
  assert.equal(actual, expected);
  assert.match(actual, /data-local="parent"/);
  assert.match(actual, /<mark data-global="span">child<\/mark>/);
  assert.match(actual, /<a href="\/sibling" data-global="a">sibling<\/a>/);
  assert.equal(components.a, GlobalA);
});

test('local function replaces its element map for jsxs while siblings retain global mapping', async () => {
  const LocalA = ({ components, ...props }) =>
    React.createElement('a', { ...props, 'data-local': 'function-parent' });
  const replacement = Object.freeze({ a: LocalA });
  const local = () => replacement;
  const components = Object.freeze({ a: GlobalA, span: GlobalSpan });
  const expected = legacy(
    React.createElement(
      React.Fragment,
      null,
      mdx('a', { components: local }, mdx('b', null, 'first'), mdx('i', null, 'second')),
      mdx('span', { components: local }, 'native'),
      mdx('span', null, 'global')
    ),
    components
  );
  const actual = await render(
    '<><a components={local}><b>first</b><i>second</i></a><span components={local}>native</span><span>global</span></>',
    { components, scope: { local } }
  );
  assert.equal(actual, expected);
  assert.match(actual, /<span>native<\/span><mark data-global="span">global<\/mark>/);
  assert.deepEqual(replacement, { a: LocalA });
  assert.equal(components.span, GlobalSpan);
});
