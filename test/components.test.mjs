import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateComponentsTypes } from '../dist/utils/components.js';

test('resolves imported and nested spreads in order without inspecting component bodies', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mdx-components-'));
  const previous = process.cwd();
  try {
    await mkdir(path.join(root, 'src'));
    await writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: {
      baseUrl: '.', paths: { '@/*': ['src/*'] }, strict: true
    }, include: ['src'] }));
    await writeFile(path.join(root, 'src', 'typography.ts'), `
      export function Heading(props: { title: string }) { return { nested: 1 }; }
      export function Other(props: { count: number }) { return null; }
      export const typography = { h1: Heading, shared: Heading } as const;
      export const alias = typography;
    `);
    await writeFile(path.join(root, 'src', 'core.ts'), `
      import { alias as imported, Other } from '@/typography';
      const cycleA = { ...cycleB, cyclic: Other };
      const cycleB = { ...cycleA, fromCycle: Other };
      export const core = ({ ...imported, ...cycleA, shared: Other } satisfies object);
    `);
    await writeFile(path.join(root, 'src', 'components.ts'), `
      import { core as components } from './core';
      import { Heading } from './typography';
      export const base = { before: Heading, ...components, shared: Heading, container: { sneaky: Heading }, after: Heading } as unknown as object;
    `);
    process.chdir(root);
    await generateComponentsTypes({ sources: [{ file: 'src/components.ts', varName: 'base' }], outputFile: 'result.json' });
    const result = JSON.parse(await readFile(path.join(root, 'result.json'), 'utf8'));
    assert.deepEqual(Object.keys(result), ['before', 'h1', 'shared', 'fromCycle', 'cyclic', 'container', 'after']);
    assert.deepEqual(result.h1.map(({ name }) => name), ['title']);
    assert.deepEqual(result.fromCycle.map(({ name }) => name), ['count']);
    assert.deepEqual(result.shared.map(({ name }) => name), ['title']);
    assert.equal(result.nested, undefined);
    assert.equal(result.sneaky, undefined);
  } finally {
    process.chdir(previous);
    await rm(root, { recursive: true, force: true });
  }
});
