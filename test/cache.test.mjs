import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasLegacyMdx } from '../dist/cache.js';
import * as compiler from '../dist/compiler.js';
import { createMdxElement } from '../dist/runtime.js';
import { renderToStaticMarkup } from 'react-dom/server';

const currentLegacyRevision = 9;
const legacyOptions = { legacyTightJsxParagraphs: true };
test('legacy renderer rejects serialized sources compiled before the current JSX semantics', () => {
  const source = {
    mdxVersion: 3,
    legacyTightJsxParagraphs: true,
    compiledSource: 'previous compiler output',
    renderedOutput: '<a href="mailto:a@b.ru"><a href="mailto:a@b.ru">a@b.ru</a></a>',
  };
  for (const revision of [undefined, null, 0, 1, 2, 3, 4, 5, 6, 7, 8, '4', '5', '6', '7', '8', '9', 10]) {
    const saved = JSON.parse(
      JSON.stringify({ ...source, legacyTightJsxParagraphsRevision: revision })
    );
    assert.equal(hasLegacyMdx({ pageData: { nested: [saved] } }, legacyOptions), true);
  }
});

test('current primary and fallback compilations share serialized legacy revision metadata', async () => {
  for (const unknownComponents of ['error', 'remove']) {
    const compiledSource = await compiler.compileMdx('<a href="mailto:a@b.ru">\na@b.ru\n</a>', {
      ...legacyOptions,
      knownComponents: new Set(),
      unknownComponents,
    });
    const renderedOutput = renderToStaticMarkup(await createMdxElement(compiledSource));
    assert.equal(renderedOutput, '<a href="mailto:a@b.ru">a@b.ru</a>');
    assert.equal(typeof compiler.getMdxSourceMetadata, 'function');
    assert.deepEqual(compiler.getMdxSourceMetadata(legacyOptions), {
      mdxVersion: 3,
      legacyTightJsxParagraphs: true,
      legacyTightJsxParagraphsRevision: currentLegacyRevision,
    });
    const saved = JSON.parse(
      JSON.stringify({
        ...compiler.getMdxSourceMetadata(legacyOptions),
        compiledSource,
        renderedOutput,
      })
    );
    assert.equal(hasLegacyMdx({ pageData: { nested: [saved] } }, legacyOptions), false);
    assert.equal(hasLegacyMdx(saved, { legacyTightJsxParagraphs: false }), true);
  }
});

test('native compiler metadata keeps native cache entries compatible without a legacy revision', async () => {
  for (const options of [{}, { legacyTightJsxParagraphs: false }]) {
    const compiledSource = await compiler.compileMdx('mail@example.com', {
      ...options,
      knownComponents: new Set(),
      unknownComponents: 'error',
    });
    const renderedOutput = renderToStaticMarkup(await createMdxElement(compiledSource));
    assert.match(renderedOutput, /href="mailto:mail@example.com"/);
    const metadata = compiler.getMdxSourceMetadata(options);
    assert.deepEqual(metadata, { mdxVersion: 3, legacyTightJsxParagraphs: false });
    const saved = JSON.parse(JSON.stringify({ ...metadata, compiledSource, renderedOutput }));
    assert.equal(hasLegacyMdx(saved, { legacyTightJsxParagraphs: false }), false);
    assert.equal(hasLegacyMdx(saved), false);
    assert.equal(hasLegacyMdx(saved, legacyOptions), true);
  }
});
test('cache detection rejects nested legacy sources and accepts only MDX 3 sources', () => {
  const source = { compiledSource: 'body', renderedOutput: '<p>body</p>' };
  assert.equal(hasLegacyMdx({ pageData: { nested: [source] } }), true);
  assert.equal(hasLegacyMdx({ source: { ...source, mdxVersion: 1 } }), true);
  assert.equal(hasLegacyMdx({ source: { ...source, mdxVersion: 4 } }), true);
  assert.equal(hasLegacyMdx({ source: { ...source, mdxVersion: 3 } }), false);
  assert.equal(hasLegacyMdx({ compiledSource: 'ordinary field' }), false);
  const cyclic = {};
  cyclic.self = cyclic;
  assert.equal(hasLegacyMdx(cyclic), false);
  cyclic.source = source;
  assert.equal(hasLegacyMdx(cyclic), true);
  for (const value of [null, undefined, false, '', 0]) assert.equal(hasLegacyMdx(value), false);
});

test('a renderer requiring legacy typography rejects old unmarked MDX3 cache entries', () => {
  const source = { compiledSource: 'body', renderedOutput: '<p>body</p>', mdxVersion: 3 };
  const options = { legacyTightJsxParagraphs: true };
  assert.equal(hasLegacyMdx(source, options), true);
  assert.equal(hasLegacyMdx({ ...source, legacyTightJsxParagraphs: false }, options), true);
  assert.equal(hasLegacyMdx({ ...source, legacyTightJsxParagraphs: true }, options), true);
  assert.equal(
    hasLegacyMdx(
      {
        ...source,
        legacyTightJsxParagraphs: true,
        legacyTightJsxParagraphsRevision: currentLegacyRevision,
      },
      options
    ),
    false
  );
});

test('an explicit native renderer accepts unmarked or false sources and rejects legacy mode', () => {
  const source = { compiledSource: 'body', renderedOutput: '<p>body</p>', mdxVersion: 3 };
  const options = { legacyTightJsxParagraphs: false };
  assert.equal(hasLegacyMdx(source, options), false);
  assert.equal(hasLegacyMdx({ ...source, legacyTightJsxParagraphs: false }, options), false);
  assert.equal(hasLegacyMdx({ ...source, legacyTightJsxParagraphs: true }, options), true);
});

test('explicit modes reject corrupt stored markers and detect mismatches inside cycles', () => {
  const source = { compiledSource: 'body', renderedOutput: '<p>body</p>', mdxVersion: 3 };
  for (const legacyTightJsxParagraphs of [true, false]) {
    const options = { legacyTightJsxParagraphs };
    for (const marker of [undefined, null, 0, 1, '', 'false', 'true', {}, []]) {
      assert.equal(hasLegacyMdx({ ...source, legacyTightJsxParagraphs: marker }, options), true);
    }
    const matched = {
      ...source,
      legacyTightJsxParagraphs,
      ...(legacyTightJsxParagraphs
        ? { legacyTightJsxParagraphsRevision: currentLegacyRevision }
        : {}),
    };
    const cyclic = { pageData: { nested: [matched] } };
    cyclic.self = cyclic;
    assert.equal(hasLegacyMdx(cyclic, options), false);
    cyclic.pageData.nested.push({ ...source, legacyTightJsxParagraphs: !legacyTightJsxParagraphs });
    assert.equal(hasLegacyMdx(cyclic, options), true);
  }
});

test('default detection remains mode agnostic and non-MDX objects are never invalidated', () => {
  const source = { compiledSource: 'body', renderedOutput: '<p>body</p>', mdxVersion: 3 };
  for (const marker of [undefined, true, false, null, 'corrupt']) {
    assert.equal(hasLegacyMdx({ ...source, legacyTightJsxParagraphs: marker }), false);
    assert.equal(hasLegacyMdx({ ...source, legacyTightJsxParagraphs: marker }, {}), false);
    assert.equal(
      hasLegacyMdx(
        { ...source, legacyTightJsxParagraphs: marker },
        { legacyTightJsxParagraphs: undefined }
      ),
      false
    );
  }
  for (const options of [{ legacyTightJsxParagraphs: true }, { legacyTightJsxParagraphs: false }]) {
    assert.equal(hasLegacyMdx({ ...source, mdxVersion: 1 }, options), true);
    assert.equal(hasLegacyMdx({ ...source, mdxVersion: 4 }, options), true);
    assert.equal(
      hasLegacyMdx({ compiledSource: 'ordinary field', legacyTightJsxParagraphs: true }, options),
      false
    );
    assert.equal(
      hasLegacyMdx(
        { renderedOutput: '<p>ordinary</p>', legacyTightJsxParagraphs: 'corrupt' },
        options
      ),
      false
    );
    for (const value of [null, undefined, false, 0, 'plain'])
      assert.equal(hasLegacyMdx(value, options), false);
  }
});
