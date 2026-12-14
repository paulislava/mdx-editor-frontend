import { Parser } from 'acorn';
import acornJsx from 'acorn-jsx';
import { decodeLegacyJsxText } from './sourceCompatibility.js';

const parser = Parser.extend(acornJsx());
const controls =
  /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\uFFFD\uFDD0-\uFDEF\uFFFE\uFFFF]/;
const blocked = new Set([
  'p',
  'ol',
  'pre',
  'code',
  'blockquote',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'td',
  'th',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
]);
const markdown = new Set([
  'list',
  'listItem',
  'paragraph',
  'blockquote',
  'code',
  'inlineCode',
  'heading',
  'table',
]);

function fold(value: string) {
  const lines = value.split(/\r\n|\r|\n/);
  let last = 0;
  lines.forEach((line, index) => {
    if (/[^ ]/.test(line)) last = index;
  });
  return lines
    .map((line, index) => {
      if (index) line = line.replace(/^ +/, '');
      if (index !== lines.length - 1) line = line.replace(/ +$/, '');
      return line && index !== last ? line + ' ' : line;
    })
    .join('');
}

/** Restore only complete bare native lists with a leading literal-space LI prefix. */
export function restoreLegacyNativeListSpaces(tree: any, source: string) {
  if (tree.type !== 'root') return;
  const starts = [0];
  for (const match of source.matchAll(/\r\n|\r|\n/g)) starts.push(match.index! + match[0].length);
  const point = (offset: number) => {
    let low = 0,
      high = starts.length;
    while (low + 1 < high) {
      const middle = (low + high) >> 1;
      if (starts[middle] <= offset) low = middle;
      else high = middle;
    }
    return { line: low + 1, column: offset - starts[low] + 1, offset };
  };
  const rawOf = (node: any): string | null => {
    const start = node?.position?.start?.offset,
      end = node?.position?.end?.offset;
    if (![start, end].every(Number.isInteger) || start < 0 || end <= start || end > source.length)
      return null;
    for (const edge of ['start', 'end']) {
      const expected = point(node.position[edge].offset),
        actual = node.position[edge];
      if (expected.line !== actual.line || expected.column !== actual.column) return null;
    }
    return source.slice(start, end);
  };
  const childrenOf = (node: any) => {
    if (!Array.isArray(node.children)) return false;
    let cursor = node.position.start.offset;
    for (const child of node.children) {
      if (
        rawOf(child) === null ||
        child.position.start.offset < cursor ||
        child.position.end.offset > node.position.end.offset
      )
        return false;
      cursor = child.position.end.offset;
    }
    return true;
  };
  const plain = (raw: string): string | null => {
    if (controls.test(raw) || /[\\*_~\x60\[\]<>{}]/.test(raw)) return null;
    for (let index = 0; index < raw.length; index++) {
      if (raw[index] !== '&') continue;
      const reference = /^&(?:[A-Za-z][\dA-Za-z]*|#\d+|#[xX][\da-fA-F]+);/.exec(
        raw.slice(index)
      )?.[0];
      if (!reference) return null;
      const value = decodeLegacyJsxText(reference);
      if (
        value === null ||
        value === reference ||
        controls.test(value) ||
        /[\r\n<>{}\\]/.test(value)
      )
        return null;
      index += reference.length - 1;
    }
    const value = raw === '' ? '' : decodeLegacyJsxText(raw);
    return value !== null && !controls.test(value) ? value : null;
  };
  const text = (node: any, whitespace = false) => {
    const raw = rawOf(node);
    if (
      node.type !== 'text' ||
      typeof node.value !== 'string' ||
      raw === null ||
      controls.test(node.value)
    )
      return false;
    const decoded = plain(raw);
    return (
      decoded !== null &&
      fold(decoded) === fold(node.value) &&
      (!whitespace || fold(decoded) === '')
    );
  };
  const literalSpace = (node: any) => {
    const raw = rawOf(node),
      program = node.data?.estree,
      statement = program?.body?.[0],
      expression = statement?.expression;
    if (
      node.type !== 'mdxFlowExpression' ||
      raw === null ||
      !/^\{(["']) \1\}$/.test(raw) ||
      node.value !== raw.slice(1, -1) ||
      program?.type !== 'Program' ||
      !Array.isArray(program.body) ||
      program.body.length !== 1 ||
      statement?.type !== 'ExpressionStatement' ||
      !Array.isArray(program.comments) ||
      program.comments.length ||
      expression?.type !== 'Literal' ||
      expression.value !== ' ' ||
      expression.raw !== node.value
    )
      return false;
    const start = node.position.start.offset + 1,
      end = node.position.end.offset - 1;
    for (const item of [program, statement, expression]) {
      if (
        item.start !== start ||
        item.end !== end ||
        !Array.isArray(item.range) ||
        item.range.length !== 2 ||
        item.range[0] !== start ||
        item.range[1] !== end
      )
        return false;
      for (const edge of ['start', 'end']) {
        const expected = point(item[edge]),
          actual = item.loc?.[edge];
        if (
          actual?.line !== expected.line ||
          actual.column !== expected.column - 1 ||
          actual.offset !== expected.offset
        )
          return false;
      }
    }
    return true;
  };
  const nativeElement = (node: any, name: string) =>
    ['mdxJsxFlowElement', 'mdxJsxTextElement'].includes(node.type) && node.name === name;
  const tight = (from: number, to: number, newline = false) => {
    const gap = source.slice(from, to),
      lines = gap.match(/\r\n|\r|\n/g) || [];
    return (
      to >= from && /^ *[\r\n ]*$/.test(gap) && (newline ? lines.length === 1 : lines.length <= 1)
    );
  };
  const restore = (root: any) => {
    const raw = rawOf(root);
    if (raw === null || /\t|\n *\n/.test(raw.replace(/\r\n|\r/g, '\n'))) return;
    const elements = new Map<string, { node: any; parent: any }>(),
      expressions = new Map<string, any>(),
      targets = new Set<any>();
    const key = (start: number, end: number) => `${start}:${end}`;
    const paragraphText = (node: any) =>
      node.type === 'paragraph' &&
      rawOf(node) !== null &&
      childrenOf(node) &&
      node.children.length === 1 &&
      text(node.children[0]) &&
      node.position.start.offset === node.children[0].position.start.offset &&
      node.position.end.offset === node.children[0].position.end.offset;
    const collect = (node: any, parent: any): boolean => {
      const declared = rawOf(node);
      if (
        declared === null ||
        !['ul', 'li'].includes(node.name) ||
        !nativeElement(node, node.name) ||
        !Array.isArray(node.attributes) ||
        node.attributes.length ||
        !declared.startsWith('<' + node.name + '>') ||
        !declared.endsWith('</' + node.name + '>') ||
        !childrenOf(node)
      )
        return false;
      const id = key(node.position.start.offset, node.position.end.offset);
      if (elements.has(id)) return false;
      elements.set(id, { node, parent });
      if (node.name === 'ul') {
        const item = (child: any): boolean => {
          if (nativeElement(child, 'li')) return collect(child, node);
          if (child.type === 'text') return text(child, true);
          if (
            child.type !== 'paragraph' ||
            rawOf(child) === null ||
            !childrenOf(child) ||
            !child.children.length
          )
            return false;
          if (
            child.position.start.offset !== child.children[0].position.start.offset ||
            child.position.end.offset !==
              child.children[child.children.length - 1].position.end.offset
          )
            return false;
          return child.children.every((nested: any) =>
            nativeElement(nested, 'li') ? collect(nested, node) : text(nested, true)
          );
        };
        return node.children.every(item);
      }
      const [space, paragraph, nested] = node.children;
      if (
        node.children.length === 3 &&
        literalSpace(space) &&
        paragraphText(paragraph) &&
        nativeElement(nested, 'ul') &&
        nested.type === 'mdxJsxFlowElement'
      ) {
        const opening = node.position.start.offset + 4,
          closing = node.position.end.offset - 5;
        if (
          !tight(opening, space.position.start.offset, true) ||
          !tight(space.position.end.offset, paragraph.position.start.offset, true) ||
          !tight(paragraph.position.end.offset, nested.position.start.offset, true) ||
          !tight(nested.position.end.offset, closing)
        )
          return false;
        targets.add(node);
        expressions.set(key(space.position.start.offset, space.position.end.offset), space);
        return collect(nested, node);
      }
      const opening = node.position.start.offset + 4,
        closing = node.position.end.offset - 5;
      if (!node.children.length) return tight(opening, closing);
      const child = node.children[0];
      return (
        node.children.length === 1 &&
        (text(child) || paragraphText(child)) &&
        tight(opening, child.position.start.offset) &&
        tight(child.position.end.offset, closing)
      );
    };
    if (!collect(root, null) || !targets.size) return;
    let parsed: any;
    try {
      parsed = parser.parseExpressionAt(raw, 0, { ecmaVersion: 'latest', sourceType: 'module' });
    } catch {
      return;
    }
    if (parsed.type !== 'JSXElement' || parsed.end !== raw.length) return;
    const offset = root.position.start.offset,
      pending: Array<[any, any[]]> = [];
    const build = (element: any, parent: any, active: boolean): any | null => {
      const start = offset + element.start,
        end = offset + element.end,
        entry = elements.get(key(start, end));
      if (
        !entry ||
        entry.parent !== parent ||
        element.openingElement.selfClosing ||
        element.openingElement.name.type !== 'JSXIdentifier' ||
        element.openingElement.name.name !== entry.node.name ||
        element.openingElement.attributes.length ||
        element.closingElement?.name.type !== 'JSXIdentifier' ||
        element.closingElement.name.name !== entry.node.name
      )
        return null;
      elements.delete(key(start, end));
      const node = entry.node,
        target = targets.has(node),
        change = active || target,
        children: any[] = [];
      for (const child of element.children) {
        const from = offset + child.start,
          to = offset + child.end;
        if (child.type === 'JSXText') {
          const decoded = plain(raw.slice(child.start, child.end));
          if (decoded === null || decoded !== child.value) return null;
          const value = fold(decoded);
          if (node.name === 'ul' && value) return null;
          if (value)
            children.push({
              type: 'text',
              value,
              position: { start: point(from), end: point(to) },
            });
        } else if (child.type === 'JSXElement') {
          if (
            (node.name === 'ul' && child.openingElement.name.name !== 'li') ||
            (node.name === 'li' && (!target || child.openingElement.name.name !== 'ul'))
          )
            return null;
          const nested = build(child, node, change);
          if (!nested) return null;
          children.push(nested);
        } else if (child.type === 'JSXExpressionContainer') {
          const expression = expressions.get(key(from, to));
          if (
            !target ||
            !expression ||
            child.expression.type !== 'Literal' ||
            child.expression.value !== ' '
          )
            return null;
          children.push(expression);
          expressions.delete(key(from, to));
        } else return null;
      }
      if (
        target &&
        (children.length !== 3 ||
          children[0].type !== 'mdxFlowExpression' ||
          children[1].type !== 'text' ||
          !nativeElement(children[2], 'ul'))
      )
        return null;
      if (change) pending.push([node, children]);
      return node;
    };
    if (!build(parsed, null, false) || elements.size || expressions.size) return;
    // All siblings and descendant values/ranges are proven before any mutation.
    for (const [node, children] of pending) node.children = children;
  };
  const visit = (node: any) => {
    if (rawOf(node) === null || !childrenOf(node)) return;
    if (nativeElement(node, 'ul')) {
      restore(node);
      return;
    }
    if (markdown.has(node.type) || blocked.has(node.name)) return;
    for (const child of node.children) if (Array.isArray(child.children)) visit(child);
  };
  visit(tree);
}
