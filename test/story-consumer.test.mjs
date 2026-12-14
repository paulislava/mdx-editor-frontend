import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, cp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const installed = join(project, 'node_modules');

async function linkPackage(modules, name, target) {
  const link = join(modules, name);
  await mkdir(dirname(link), { recursive: true });
  await symlink(target, link, 'dir');
}

test('public Story template renders FAQ in a consumer with legacy unist-util-visit', async () => {
  const consumer = await mkdtemp(join(tmpdir(), 'mdx-story-consumer-'));
  const modules = join(consumer, 'node_modules');
  const pkg = join(modules, '@paulislava/mdx-editor-frontend');
  const manifest = JSON.parse(await readFile(join(project, 'package.json'), 'utf8'));
  try {
    await mkdir(pkg, { recursive: true });
    await cp(join(project, 'dist'), join(pkg, 'dist'), { recursive: true });
    await cp(join(project, 'package.json'), join(pkg, 'package.json'));
    await linkPackage(modules, 'react', join(installed, 'react'));
    await linkPackage(modules, 'react-dom', join(installed, 'react-dom'));
    await linkPackage(modules, 'unist-util-visit', join(installed, 'unist-util-visit-legacy'));
    for (const dependency of Object.keys(manifest.dependencies || {})) {
      await linkPackage(join(pkg, 'node_modules'), dependency, join(installed, dependency));
    }
    const entry = join(consumer, 'entry.mjs');
    await writeFile(
      entry,
      "export { getTemplate } from '@paulislava/mdx-editor-frontend/story';\n"
    );
    const result = await build({
      entryPoints: [entry],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['react', 'react/jsx-runtime'],
      write: false,
      logLevel: 'silent',
    });
    const filename = join(consumer, 'bundle.cjs');
    const bundled = new Module(filename);
    bundled.filename = filename;
    bundled.paths = Module._nodeModulePaths(consumer);
    bundled._compile(result.outputFiles[0].text, filename);
    const { getTemplate } = bundled.exports;
    const dom = new JSDOM('<div id="root"></div>', { url: 'https://example.test' });
    const globals = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT'];
    const previous = Object.getOwnPropertyDescriptors(globalThis);
    const errors = [];
    const oldError = console.error;
    let root;
    try {
      Object.defineProperties(globalThis, {
        window: { configurable: true, value: dom.window },
        document: { configurable: true, value: dom.window.document },
        navigator: { configurable: true, value: dom.window.navigator },
        IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
      });
      console.error = (...args) => errors.push(args.map(String).join(' '));
      const Faq = ({ children }) => React.createElement('div', { 'data-testid': 'faq' }, children);
      const Section = ({ children }) => React.createElement('section', null, children);
      const Template = getTemplate({ Faq }, Section);
      root = createRoot(dom.window.document.getElementById('root'));
      await act(async () => {
        root.render(React.createElement(Template, { source: '<Faq>Вопрос</Faq>' }));
        await new Promise((resolve) => setTimeout(resolve, 100));
      });
      assert.equal(
        dom.window.document.querySelectorAll('[data-testid="faq"]').length,
        2,
        dom.window.document.body.textContent
      );
      assert.deepEqual(errors, []);
    } finally {
      try {
        if (root) await act(async () => root.unmount());
      } finally {
        console.error = oldError;
        dom.window.close();
        for (const name of globals) {
          if (previous[name]) Object.defineProperty(globalThis, name, previous[name]);
          else delete globalThis[name];
        }
      }
    }
  } finally {
    await rm(consumer, { recursive: true, force: true });
  }
});
