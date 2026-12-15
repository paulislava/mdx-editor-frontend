import { Parser } from 'acorn';
import acornJsx from 'acorn-jsx';

import { decodeLegacyJsxText } from './sourceCompatibility.js';
import type { VisualMdxNode } from './visual-parser.js';

const jsxParser = Parser.extend(acornJsx());
const formatTags = new Map([
  ['strong', 'strong'],
  ['b', 'strong'],
  ['em', 'em'],
  ['i', 'em'],
  ['u', 'u'],
  ['del', 'del'],
  ['s', 'del'],
]);

type SourceRange = { start: number; end: number };
type JsxAttribute = SourceRange & {
  type: string;
  name?: { name?: string };
  value?: (SourceRange & { type: string; value?: unknown }) | null;
};
type JsxNode = SourceRange & {
  type: string;
  openingElement?: { name: { name?: string }; attributes: JsxAttribute[]; selfClosing: boolean };
  children?: JsxNode[];
};

export function restoreLegacyVisualHeading(
  source: string,
  start: number,
  end: number
): VisualMdxNode | undefined {
  if (!/^<h[1-6](?=[\s>])/.test(source.slice(start, start + 4))) return;

  const raw = source.slice(start, end);
  let heading: JsxNode;
  try {
    // Parse the original slice because MDX strips indentation before parsing the expression.
    heading = jsxParser.parseExpressionAt(raw, 0, { ecmaVersion: 'latest' }) as JsxNode;
  } catch {
    return;
  }
  if (
    heading.type !== 'JSXElement' ||
    heading.end !== raw.length ||
    heading.openingElement?.selfClosing
  )
    return;

  const before = source.slice(0, start).split(/\r\n?|\n/);
  const point = (offset: number) => {
    const lines = raw.slice(0, offset).split(/\r\n?|\n/);
    return {
      offset: start + offset,
      line: before.length + lines.length - 1,
      column: lines.at(-1)!.length + (lines.length === 1 ? before.at(-1)!.length : 0) + 1,
    };
  };
  const position = (node: SourceRange) => ({ start: point(node.start), end: point(node.end) });

  function phrasing(nodes: JsxNode[], inLink = false): VisualMdxNode[] | undefined {
    const children: VisualMdxNode[] = [];
    for (const node of nodes) {
      if (node.type === 'JSXText') {
        const text = raw.slice(node.start, node.end);
        const leading = /^[ \t]*[\r\n][ \t\r\n]*/.exec(text)?.[0].length ?? 0;
        const trailing = /[ \t]*[\r\n][ \t\r\n]*$/.exec(text)?.[0].length ?? 0;
        const range = { start: node.start + leading, end: node.end - trailing };
        if (range.start >= range.end) continue;

        const decoded = decodeLegacyJsxText(raw.slice(range.start, range.end));
        if (decoded === null) return;
        const value = decoded.replace(/[ \t]*[\r\n][ \t\r\n]*/g, ' ').replace(/\t/g, ' ');
        children.push({ type: 'text', value, position: position(range), legacyJsx: true });
        continue;
      }

      const tag = node.openingElement;
      const name = tag?.name.name;
      if (node.type !== 'JSXElement' || !tag || !name) return;
      const formatTag = formatTags.get(name);
      if (formatTag) {
        if (tag.selfClosing || tag.attributes.length) return;
      } else if (inLink || (name !== 'a' && name !== 'br')) return;
      else if (name === 'br' && (!tag.selfClosing || tag.attributes.length)) return;

      const content = phrasing(node.children ?? [], inLink || name === 'a');
      if (!content) return;
      children.push({ ...element(node, 'mdxJsxTextElement', content), name: formatTag ?? name });
    }
    return children;
  }

  function element(node: JsxNode, type: string, children: VisualMdxNode[]): VisualMdxNode {
    return {
      type,
      name: node.openingElement?.name.name,
      attributes: node.openingElement?.attributes.map((attribute) => {
        const value = attribute.value;
        return {
          type:
            attribute.type === 'JSXSpreadAttribute'
              ? 'mdxJsxExpressionAttribute'
              : 'mdxJsxAttribute',
          name: attribute.name?.name,
          value:
            typeof value?.value === 'string'
              ? value.value
              : value && {
                  type: 'mdxJsxAttributeValueExpression',
                  value: raw.slice(value.start + 1, value.end - 1),
                },
          position: position(attribute),
        };
      }),
      children,
      position: position(node),
      legacyJsx: true,
    };
  }

  const children = phrasing(heading.children ?? []);
  if (!children?.length) return;

  return element(heading, 'mdxJsxFlowElement', [
    {
      type: 'paragraph',
      children,
      position: { start: children[0].position!.start, end: children.at(-1)!.position!.end },
      legacyJsx: true,
    },
  ]);
}
