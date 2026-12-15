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
      export function Heading(props: { title: string; __typename: 'Heading' }) { return { nested: 1 }; }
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

test('serializes registry and aliased component documentation and typed prop metadata', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mdx-components-docs-'));
  const previous = process.cwd();
  try {
    await writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true } }));
    await writeFile(path.join(root, 'components.ts'), `
      type TransitionHandler = (event: { propertyName: string }) => void;
      interface CardProps {
        onTransitionEnd?: TransitionHandler;
        transform: ((value: string) => string) | null;
        /** Заголовок карточки. */
        title: string;
        requiredUndefined: string | undefined;
        /** @description Показывать фон. */
        shaded?: boolean;
        /** Вариант оформления. */
        variant?: '' | 'wide';
        /** Число колонок. */
        columns?: 0 | 2;
      }

      /** Карточка с описанием. */
      export function Card(props: CardProps) { return null; }
      /** @description Подпись. */
      export const Caption = (props: { text: string }) => null;
      export const Undocumented = (props: { size: number }) => null;
    `);
    await writeFile(path.join(root, 'registry.ts'), `
      import { Card as Imported, Caption, Undocumented } from './components';
      const LocalAlias = (Imported as typeof Imported);
      const components = { Imported };
      export const registry = {
        LocalAlias,
        Caption,
        /** Карточка для каталога. */
        CatalogCard: Imported,
        FromObject: components.Imported,
        Undocumented,
      };
    `);
    process.chdir(root);
    await generateComponentsTypes({ sources: [{ file: 'registry.ts', varName: 'registry' }], outputFile: 'result.json' });
    const result = JSON.parse(await readFile(path.join(root, 'result.json'), 'utf8'));
    assert.equal(result.LocalAlias.description, 'Карточка с описанием.');
    assert.equal(result.CatalogCard.description, 'Карточка для каталога.');
    assert.equal(result.FromObject.description, 'Карточка с описанием.');
    assert.equal(result.Caption.description, 'Подпись.');
    assert.ok(Array.isArray(result.Undocumented));

    const { title, shaded, variant, columns, requiredUndefined, onTransitionEnd, transform } = Object.fromEntries(result.LocalAlias.attributes.map((attr) => [attr.name, attr]));
    assert.equal(title.required, true);
    assert.equal(requiredUndefined.required, true);
    assert.equal(shaded.required, false);
    assert.equal(title.description, 'Заголовок карточки.');
    assert.equal(shaded.description, 'Показывать фон.');
    assert.equal(shaded.type, 'boolean');
    assert.equal(onTransitionEnd.type, 'function');
    assert.equal(transform.type, 'function');
    assert.deepEqual(transform.possibleTypes, ['null', 'function']);
    assert.equal(variant.type, 'enum');
    assert.deepEqual(variant.possibleValues, ['', 'wide']);
    assert.equal(columns.type, 'enum');
    assert.deepEqual(columns.possibleValues, [0, 2]);
  } finally {
    process.chdir(previous);
    await rm(root, { recursive: true, force: true });
  }
});

test('labels enum members and union values using type and prop documentation', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'mdx-enum-docs-'));
  const previous = process.cwd();
  try {
    await writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true } }));
    await writeFile(path.join(root, 'types.ts'), `
      export enum Layout {
        /** Автоматически */
        Auto = 0,
        /** Две колонки */
        TwoColumns = 2,
      }

      /**
       * @value "" Без темы
       * @value "0" Строковый ноль
       * @value false Без стилей
       * @value "other" Постороннее значение
       */
      export type Theme = '' | '0' | 0 | false;
    `);
    await writeFile(path.join(root, 'registry.ts'), `
      import { Layout, Theme as ImportedTheme } from './types';
      type LocalTheme = ImportedTheme | 'wide';
      interface CardProps {
        /** @value 0 По умолчанию */
        layout?: Layout;
        /**
         * @value 0 Числовой ноль
         * @value "wide" Широкая панель
         */
        theme?: LocalTheme;
      }
      function Card(props: CardProps) { return null; }
      export const registry = { Card };
    `);
    process.chdir(root);
    await generateComponentsTypes({ sources: [{ file: 'registry.ts', varName: 'registry' }], outputFile: 'result.json' });
    const result = JSON.parse(await readFile(path.join(root, 'result.json'), 'utf8'));
    const { layout, theme } = Object.fromEntries(result.Card.map((attr) => [attr.name, attr]));
    assert.deepEqual(layout.valueDescriptions, [
      { value: 0, description: 'По умолчанию' },
      { value: 2, description: 'Две колонки' },
    ]);
    assert.deepEqual(new Map(theme.valueDescriptions?.map(({ value, description }) => [value, description])), new Map([
      ['', 'Без темы'],
      ['0', 'Строковый ноль'],
      [0, 'Числовой ноль'],
      [false, 'Без стилей'],
      ['wide', 'Широкая панель'],
    ]));
    assert.deepEqual(new Set(theme.valueDescriptions.map(({ value }) => value)), new Set(theme.possibleValues));
  } finally {
    process.chdir(previous);
    await rm(root, { recursive: true, force: true });
  }
});
