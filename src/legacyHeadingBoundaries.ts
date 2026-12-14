import { createProcessor } from '@mdx-js/mdx';
import remarkGfm from 'remark-gfm';
import { decodeLegacyJsxText } from './sourceCompatibility.js';

const markdown = createProcessor({ format: 'md' }).use(remarkGfm);

/** Split only source-verified root paragraphs around whole-line JSX headings. */
export function restoreLegacyHeadingParagraphs(tree: any, source: string) {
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
  const position = (start: number, end: number) => ({ start: point(start), end: point(end) });
  const rawOf = (node: any): string | null => {
    const start = node.position?.start?.offset,
      end = node.position?.end?.offset;
    if (![start, end].every(Number.isInteger) || start < 0 || end <= start || end > source.length)
      return null;
    for (const edge of ['start', 'end']) {
      const expected = point(node.position[edge].offset);
      if (
        expected.line !== node.position[edge].line ||
        expected.column !== node.position[edge].column
      )
        return null;
    }
    return source.slice(start, end);
  };
  const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\uFFFD]/;
  const decode = (raw: string): string | null => {
    if (/[\\<>{}\t]/.test(raw) || controls.test(raw)) return null;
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
        /[\u0000-\u001f\u007f-\u009f\uFFFD\\<>{}]/.test(value)
      )
        return null;
      index += reference.length - 1;
    }
    return raw === '' ? '' : decodeLegacyJsxText(raw);
  };
  const fold = (value: string) =>
    value
      .split(/\r\n|\r|\n/)
      .map((line) => line.replace(/^ +| +$/g, ''))
      .filter(Boolean)
      .join(' ');
  const plain = (node: any, exact = false) => {
    const raw = rawOf(node);
    if (
      node.type !== 'text' ||
      raw === null ||
      /[*_~\x60\[\]]/.test(raw) ||
      typeof node.value !== 'string' ||
      controls.test(node.value)
    )
      return false;
    const value = decode(raw);
    return value !== null && (exact ? value === node.value : fold(value) === fold(node.value));
  };
  const lineBreak = (node: any) => {
    const raw = rawOf(node);
    return node.type === 'break' && raw !== null && /^ {2,}(?:\r\n|\r|\n)$/.test(raw);
  };
  const strongLine = (node: any) => {
    const raw = rawOf(node),
      text = node.children?.[0];
    if (
      node.type !== 'strong' ||
      raw === null ||
      node.position.start.column !== 1 ||
      node.position.start.line !== node.position.end.line ||
      node.children.length !== 1 ||
      !plain(text, true)
    )
      return false;
    const delimiter = raw.slice(0, 2);
    return (
      ['**', '__'].includes(delimiter) &&
      raw.endsWith(delimiter) &&
      text.position.start.offset === node.position.start.offset + 2 &&
      text.position.end.offset === node.position.end.offset - 2 &&
      /^ *(?:\r\n|\r|\n)/.test(source.slice(node.position.end.offset))
    );
  };
  const heading = (node: any) => {
    const raw = rawOf(node);
    if (
      node.type !== 'mdxJsxTextElement' ||
      !/^h[1-6]$/.test(node.name || '') ||
      raw === null ||
      /[\r\n]/.test(raw) ||
      node.position.start.column !== 1 ||
      !raw.endsWith('</' + node.name + '>') ||
      !node.children.length ||
      !node.children.every((child: any) => plain(child, true))
    )
      return false;
    const after = source.slice(node.position.end.offset).split(/\r\n|\r|\n/, 1)[0];
    if (!/^ *$/.test(after)) return false;
    if (
      !node.attributes.every((attribute: any) => {
        const declared = rawOf(attribute);
        if (attribute.type !== 'mdxJsxAttribute' || declared === null) return false;
        if (attribute.value === null) return declared === attribute.name;
        const literal = /^[^=\s]+[\t ]*=[\t ]*(["'])([\s\S]*)\1$/.exec(declared);
        return literal && !/[\r\n]/.test(literal[2]) && decode(literal[2]) === attribute.value;
      })
    )
      return false;
    const afterAttributes = Math.max(
      node.position.start.offset + 1 + node.name.length,
      ...node.attributes.map((attribute: any) => attribute.position.end.offset)
    );
    let cursor = source.indexOf('>', afterAttributes) + 1;
    if (cursor <= node.position.start.offset || cursor > node.position.end.offset) return false;
    for (const child of node.children) {
      if (child.position.start.offset !== cursor) return false;
      cursor = child.position.end.offset;
    }
    return cursor === node.position.end.offset - ('</' + node.name + '>').length;
  };
  const prefixParagraph = (from: number, to: number): any | null => {
    const raw = source.slice(from, to);
    const boundary = /(?:\r\n|\r|\n)$/.exec(raw)?.[0];
    if (!boundary) return null;
    const end = to - boundary.length;
    const text = source.slice(from, end);
    if (text.split(/\r\n|\r|\n/).some((line, index) => index > 0 && /^[ \t]/.test(line)))
      return null;
    const parsed: any = markdown.parse(text);
    const paragraph = parsed.children[0];
    if (
      parsed.children.length !== 1 ||
      paragraph.type !== 'paragraph' ||
      paragraph.position.start.offset !== 0 ||
      paragraph.position.end.offset !== text.length
    )
      return null;
    const shift = (node: any) => {
      if (node.position)
        node.position = position(
          from + node.position.start.offset,
          from + node.position.end.offset
        );
      node.children?.forEach(shift);
    };
    shift(paragraph);
    // A standalone bold label remains a Markdown paragraph before an own-line
    // JSX heading in MDX1. Rich mixed prefixes retain their previous policy.
    if (paragraph.children.length === 1 && strongLine(paragraph.children[0])) return paragraph;
    if (
      !paragraph.children.length ||
      !paragraph.children.every((child: any) => plain(child) || lineBreak(child)) ||
      !paragraph.children.some((child: any) => child.type === 'text' && child.value.trim())
    )
      return null;
    const last = paragraph.children[paragraph.children.length - 1];
    if (last.type !== 'text') return null;
    const trailing = source.slice(last.position.end.offset, end);
    if (!/^ *$/.test(trailing)) return null;
    last.value += trailing;
    last.position.end = point(end);
    for (const child of paragraph.children)
      if (child.type === 'text') {
        const value = child.value.replace(/\r\n|\r/g, '\n');
        if (value !== child.value)
          child.data = { ...child.data, legacyNormalizedLineEndings: true };
        child.value = value;
      }
    return paragraph;
  };
  const split = (paragraph: any, index: number): any => {
    if (
      paragraph.type !== 'paragraph' ||
      rawOf(paragraph) === null ||
      Object.keys(paragraph.data || {}).length
    )
      return paragraph;
    const next = tree.children[index + 1];
    if (next) {
      if (
        rawOf(next) === null ||
        !source
          .slice(paragraph.position.end.offset, next.position.start.offset)
          .split(/\r\n|\r|\n/)
          .slice(1, -1)
          .some((line) => line === '')
      )
        return paragraph;
    }
    const headings: any[] = [];
    let cursor = paragraph.position.start.offset;
    for (const [childIndex, child] of paragraph.children.entries()) {
      if (rawOf(child) === null || child.position.start.offset !== cursor) return paragraph;
      if (child.type === 'mdxJsxTextElement') {
        if (!heading(child)) return paragraph;
        headings.push(child);
      } else if (!plain(child) && !lineBreak(child) && !(childIndex === 0 && strongLine(child)))
        return paragraph;
      cursor = child.position.end.offset;
    }
    if (
      !headings.length ||
      cursor > paragraph.position.end.offset ||
      !/^ *$/.test(source.slice(cursor, paragraph.position.end.offset))
    )
      return paragraph;
    const children: any[] = [];
    const first = headings[0];
    if (first.position.start.offset > paragraph.position.start.offset) {
      const prefix = prefixParagraph(paragraph.position.start.offset, first.position.start.offset);
      if (!prefix) return paragraph;
      children.push(prefix);
    }
    for (let index = 0; index < headings.length; index++) {
      const current = headings[index];
      children.push(current);
      const from = current.position.end.offset;
      const to = headings[index + 1]?.position.start.offset ?? paragraph.position.end.offset;
      const decoded = decode(source.slice(from, to));
      if (decoded === null) return paragraph;
      const value = fold(decoded);
      if (value && !value.trim()) return paragraph;
      if (value) children.push({ type: 'text', value, position: position(from, to) });
    }
    return {
      type: 'mdxJsxFlowElement',
      name: null,
      attributes: [],
      children,
      position: paragraph.position,
      data: { legacyContinuation: true },
    };
  };
  tree.children = tree.children.map(split);
}
