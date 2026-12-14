import { compile } from '@mdx-js/mdx';
import type { CompileOptions } from '@mdx-js/mdx';
import remarkGfm from 'remark-gfm';

import { restoreOriginalErrorPosition, wrapLegacyJsxBoundary } from './sourceCompatibility.js';
import { remarkHeadingAnnotations } from './headingAnnotations.js';
import { remarkLegacyHtmlComments } from './legacyHtmlComments.js';
import { remarkLegacyDisplayMath } from './legacyDisplayMath.js';
import { remarkLegacyMalformedText } from './legacyMalformedText.js';
import { remarkLegacyTightJsxParagraphs } from './jsxParagraphs.js';
import { remarkLegacyPortalLayout } from './legacyPortalLayout.js';
import { rehypeLegacyConfirmedHelpLayout } from './legacyConfirmedHelpLayout.js';
import { remarkLegacyListJsx, remarkLegacyTrailingListBreaks } from './legacyListJsx.js';
import { remarkLegacyParenthesisList } from './legacyParenthesisList.js';
import { remarkLegacyInlineEmphasis } from './legacyInlineEmphasis.js';
import { remarkLegacyMixedLooseLists } from './legacyMixedLooseLists.js';
import { remarkLegacyLiteralEmptyBraces } from './legacyLiteralEmptyBraces.js';
import { remarkLegacyReferenceBoundaries } from './legacyReferenceBoundaries.js';
import { remarkLegacyEntityBoundaries } from './legacyEntityBoundaries.js';
import { remarkLegacyJsxAttributeTemplates } from './legacyJsxAttributeTemplates.js';
import { rehypeLegacyListParagraphWhitespace } from './legacyLayoutWhitespace.js';
import {
  remarkLegacyTableCaptions,
  rehypeLegacyTableCaptionWhitespace,
} from './legacyTableCaptions.js';

export { getMdxSourceMetadata } from './sourceMetadata.js';

export type CompileMdxOptions = {
  knownComponents: Set<string> | null;
  unknownComponents: 'error' | 'remove' | 'ignore';
  legacyTightJsxParagraphs?: boolean;
  mdxOptions?: CompileOptions;
};

type AstNode = Record<string, any>;

function estreePosition(location: any) {
  if (!location) return undefined;

  return {
    start: { ...location.start, column: location.start.column + 1 },
    end: { ...location.end, column: location.end.column + 1 },
  };
}

function bindings(node: AstNode | undefined, names: Set<string>) {
  if (!node) return;

  if (node.type === 'Identifier') names.add(node.name);
  else if (node.type === 'RestElement') bindings(node.argument, names);
  else if (node.type === 'AssignmentPattern') bindings(node.left, names);
  else if (node.type === 'ArrayPattern')
    node.elements.forEach((item: AstNode) => bindings(item, names));
  else if (node.type === 'ObjectPattern') {
    node.properties.forEach((item: AstNode) => bindings(item.value || item.argument, names));
  }
}

function declarations(node: AstNode, names: Set<string>) {
  const declaration = node.type === 'ExportNamedDeclaration' ? node.declaration : node;

  if (!declaration) return;

  if (declaration.type === 'VariableDeclaration') {
    declaration.declarations.forEach((item: AstNode) => bindings(item.id, names));
  } else if (
    declaration.type === 'FunctionDeclaration' ||
    declaration.type === 'ClassDeclaration'
  ) {
    bindings(declaration.id, names);
  }
}

function functionVariables(node: AstNode | undefined, names: Set<string>) {
  if (!node || typeof node !== 'object') return;

  if (
    [
      'FunctionDeclaration',
      'FunctionExpression',
      'ArrowFunctionExpression',
      'ClassDeclaration',
      'ClassExpression',
    ].includes(node.type)
  ) {
    return;
  }

  if (node.type === 'VariableDeclaration' && node.kind === 'var') declarations(node, names);
  for (const [key, value] of Object.entries(node)) {
    // Metadata does not contain executable bindings.
    // eslint-disable-next-line no-continue
    if (key === 'loc' || key === 'position') continue;

    if (Array.isArray(value)) {
      value.forEach((child) => {
        if (child?.type) functionVariables(child, names);
      });
    } else if (value?.type) functionVariables(value, names);
  }
}

function policyPlugin(options: CompileMdxOptions) {
  return () => (tree: AstNode, file: any) => {
    const locals = new Set<string>();
    const localBindings = new WeakMap<object, Set<string>>();
    file.data.mdxLocalBindings = localBindings;
    for (const child of tree.children || []) {
      for (const statement of child.data?.estree?.body || []) declarations(statement, locals);
    }
    const unknown = (name: string | undefined, names: Set<string>, position: any) => {
      if (
        !name ||
        !/^[A-Z]/.test(name) ||
        name.includes('.') ||
        name === 'MDXLayout' ||
        names.has(name) ||
        options.knownComponents === null ||
        options.knownComponents.has(name) ||
        options.unknownComponents === 'ignore'
      ) {
        return false;
      }

      if (options.unknownComponents === 'error') {
        file.fail(
          `Компонент "${name}" отсутствует в списке доступных MDX-компонентов`,
          position,
          'mdx:unknown-component'
        );
      }

      return true;
    };
    const visitEstree = (node: AstNode, names: Set<string>): AstNode => {
      if (!node || typeof node !== 'object') return node;

      if (
        node.type === 'ImportDeclaration' ||
        node.type === 'ImportExpression' ||
        node.type === 'ExportAllDeclaration' ||
        (node.type === 'ExportNamedDeclaration' && node.source)
      ) {
        file.fail(
          'Импорт и реэкспорт не поддерживаются в MDX из CMS; передайте значения через scope или components',
          estreePosition(node.loc),
          'mdx:unsupported-import'
        );
      }
      let scoped = names;

      if (
        [
          'Program',
          'BlockStatement',
          'FunctionDeclaration',
          'FunctionExpression',
          'ArrowFunctionExpression',
          'ForStatement',
          'ForInStatement',
          'ForOfStatement',
          'CatchClause',
        ].includes(node.type)
      ) {
        scoped = new Set(names);
        const statements = Array.isArray(node.body) ? node.body : node.body?.body || [];
        for (const statement of statements) declarations(statement, scoped);
        for (const parameter of node.params || []) bindings(parameter, scoped);

        if (node.id) bindings(node.id, scoped);

        if (
          ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(
            node.type
          )
        ) {
          functionVariables(node.body, scoped);
        }

        if (node.type === 'CatchClause') bindings(node.param, scoped);

        if (node.type === 'ForStatement' && node.init) declarations(node.init, scoped);

        if (['ForInStatement', 'ForOfStatement'].includes(node.type))
          declarations(node.left, scoped);
      }

      localBindings.set(node, scoped);
      if (node.type === 'JSXElement' && node.openingElement?.name?.type === 'JSXIdentifier') {
        if (unknown(node.openingElement.name.name, scoped, estreePosition(node.loc))) {
          return { type: 'Literal', value: null };
        }
      }
      for (const [key, value] of Object.entries(node)) {
        // Positions and comments must remain unchanged during executable AST traversal.
        // eslint-disable-next-line no-continue
        if (key === 'loc' || key === 'position' || key === 'comments') continue;

        if (Array.isArray(value)) {
          node[key] = value.map((child) => (child?.type ? visitEstree(child, scoped) : child));
        } else if (value?.type) node[key] = visitEstree(value, scoped);
      }

      return node;
    };
    const visitMdx = (node: AstNode) => {
      localBindings.set(node, locals);
      if (node.data?.estree) node.data.estree = visitEstree(node.data.estree, locals);
      for (const attribute of node.attributes || []) {
        if (attribute.value?.data?.estree) {
          attribute.value.data.estree = visitEstree(attribute.value.data.estree, locals);
        }

        if (attribute.data?.estree)
          attribute.data.estree = visitEstree(attribute.data.estree, locals);
      }

      if (node.children) {
        node.children = node.children.filter((child: AstNode) => {
          if (
            ['mdxJsxFlowElement', 'mdxJsxTextElement'].includes(child.type) &&
            unknown(child.name, locals, child.position)
          ) {
            return false;
          }
          visitMdx(child);

          return true;
        });
      }
    };
    visitMdx(tree);
  };
}

export async function compileMdx(source: string, options: CompileMdxOptions): Promise<string> {
  const { mdxOptions = {} } = options;
  let adapted = source;
  let insertions: number[] = [];
  let adaptedRanges: Array<[number, number]> = [];
  for (;;) {
    try {
      const compileSource = adapted;
      const compileInsertions = [...insertions];
      const legacyLayoutOptions = {
        knownComponents: new Set(options.knownComponents || []),
        adaptedRanges: [...adaptedRanges],
      };
      const originalPositions = () => (_tree: any, file: any) => {
        file.data.mdxOriginalPosition = (place: any) =>
          restoreOriginalErrorPosition({ place }, source, compileSource, compileInsertions).place;
      };
      // Each retry depends on the previous parse error and the adapted source.
      // eslint-disable-next-line no-await-in-loop
      const result = await compile(adapted, {
        ...mdxOptions,
        ...(options.legacyTightJsxParagraphs ? { tableCellAlignToStyle: false } : {}),
        remarkPlugins: [
          remarkGfm,
          remarkHeadingAnnotations,
          [remarkLegacyHtmlComments, { legacyLists: options.legacyTightJsxParagraphs }],
          remarkLegacyDisplayMath,
          remarkLegacyMalformedText,
          ...(options.legacyTightJsxParagraphs
            ? [
                remarkLegacyTableCaptions,
                remarkLegacyJsxAttributeTemplates,
                remarkLegacyListJsx,
                remarkLegacyParenthesisList,
                [remarkLegacyPortalLayout, legacyLayoutOptions] satisfies [
                  typeof remarkLegacyPortalLayout,
                  typeof legacyLayoutOptions,
                ],
                [remarkLegacyTightJsxParagraphs, legacyLayoutOptions] satisfies [
                  typeof remarkLegacyTightJsxParagraphs,
                  typeof legacyLayoutOptions,
                ],
                remarkLegacyInlineEmphasis,
                remarkLegacyMixedLooseLists,
                remarkLegacyLiteralEmptyBraces,
                remarkLegacyEntityBoundaries,
                remarkLegacyReferenceBoundaries,
                remarkLegacyTrailingListBreaks,
              ]
            : []),
          originalPositions,
          policyPlugin(options),
          ...(mdxOptions.remarkPlugins || []),
        ],
        rehypePlugins: [
          ...(options.legacyTightJsxParagraphs
            ? [
                rehypeLegacyListParagraphWhitespace,
                rehypeLegacyTableCaptionWhitespace,
                rehypeLegacyConfirmedHelpLayout,
              ]
            : []),
          ...(mdxOptions.rehypePlugins || []),
        ],
        outputFormat: 'function-body',
        development: false,
      });

      return String(result);
    } catch (error) {
      const wrapped = wrapLegacyJsxBoundary(adapted, error as any, adaptedRanges);

      if (!wrapped) throw restoreOriginalErrorPosition(error, source, adapted, insertions);
      const moveOffset = (offset: number) =>
        offset +
        wrapped.insertions.filter((insertion, index) => insertion - index <= offset).length;
      adaptedRanges = adaptedRanges.map(([start, end]) => [moveOffset(start), moveOffset(end)]);
      adaptedRanges.push(wrapped.range);
      insertions = insertions.map(
        (offset) =>
          offset +
          wrapped.insertions.filter((insertion, index) => insertion - index <= offset).length
      );
      insertions.push(...wrapped.insertions);
      adapted = wrapped.source;
    }
  }
}
