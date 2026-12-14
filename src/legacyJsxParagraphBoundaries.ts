import { decodeLegacyJsxText } from './sourceCompatibility.js';
import { createProcessor } from '@mdx-js/mdx';
import remarkGfm from 'remark-gfm';

const markdown = createProcessor({ format: 'md' }).use(remarkGfm);

const controls = /[\u0000-\u001f\u007f-\u009f\uFFFD]/;
const literal = (raw: string, value: any) => {
  if (typeof value !== 'string' || /[\\<>{}]/.test(raw + value) || controls.test(raw + value))
    return false;
  for (let index = 0; index < raw.length; index++) {
    if (raw[index] !== '&') continue;
    const reference = /^&(?:[A-Za-z][\dA-Za-z]*|#\d+|#[xX][\da-fA-F]+);/.exec(
      raw.slice(index)
    )?.[0];
    if (!reference || decodeLegacyJsxText(reference) === reference) return false;
    index += reference.length - 1;
  }
  return raw === '' ? value === '' : decodeLegacyJsxText(raw) === value;
};

/** A spaces-only opening kept the first plain-text/anchor line in JSX mode. */
export function unwrapLegacySpaceAnchor(node: any, source: string, opening: number) {
  if (
    !['mdxJsxFlowElement', 'mdxJsxTextElement'].includes(node.type) ||
    typeof node.name !== 'string' ||
    node.name === 'p' ||
    !node.children?.length ||
    !node.children.every((child: any) => child.type === 'paragraph')
  )
    return;
  const rawOf = (child: any): string | null => {
    const start = child.position?.start.offset,
      end = child.position?.end.offset;
    return Number.isInteger(start) &&
      Number.isInteger(end) &&
      start >= 0 &&
      end > start &&
      end <= source.length
      ? source.slice(start, end)
      : null;
  };
  const attributes = (element: any) =>
    element.attributes.every((attribute: any) => {
      const raw = rawOf(attribute);
      if (attribute.type !== 'mdxJsxAttribute' || raw === null) return false;
      if (attribute.value === null) return raw === attribute.name;
      const declared = /^[^=\s]+[\t ]*=[\t ]*(["'])([\s\S]*)\1$/.exec(raw);
      return declared && literal(declared[2], attribute.value);
    });
  const text = (child: any) => {
    const raw = rawOf(child);
    return (
      child.type === 'text' &&
      raw !== null &&
      !/[*_\x60\[\]]/.test(raw) &&
      literal(raw, child.value)
    );
  };
  const anchor = (child: any) => {
    const raw = rawOf(child);
    if (
      child.type !== 'mdxJsxTextElement' ||
      child.name !== 'a' ||
      raw === null ||
      !/^<a[\t >]/.test(raw) ||
      !raw.endsWith('</a>') ||
      !attributes(child) ||
      !child.children.length ||
      !child.children.every(text)
    )
      return false;
    const after = Math.max(
      child.position.start.offset + 2,
      ...child.attributes.map((attribute: any) => attribute.position.end.offset)
    );
    let previous = source.indexOf('>', after) + 1;
    for (const item of child.children) {
      if (item.position.start.offset !== previous) return false;
      previous = item.position.end.offset;
    }
    return previous === child.position.end.offset - 4;
  };
  const first = node.children[0],
    raw = rawOf(first);
  if (opening <= 0 || raw === null || /[\r\n]|[\t ]$/.test(raw) || !attributes(node)) return;
  const gap = source.slice(opening, first.position.start.offset),
    lines = gap.split(/\r\n|\r|\n/).slice(1, -1);
  if (!/^[ \r\n]*$/.test(gap) || !lines.length || lines.some((line) => !line.length)) return;
  let hasAnchor = false,
    previous = first.position.start.offset;
  for (const child of first.children) {
    if (!text(child)) {
      if (!anchor(child)) return;
      hasAnchor = true;
    }
    if (child.position.start.offset !== previous) return;
    previous = child.position.end.offset;
  }
  if (!hasAnchor || previous !== first.position.end.offset) return;
  for (let index = 1; index < node.children.length; index++) {
    const paragraph = node.children[index],
      raw = rawOf(paragraph);
    if (
      raw === null ||
      paragraph.children.length !== 1 ||
      !text(paragraph.children[0]) ||
      !paragraph.children[0].value.trim() ||
      paragraph.children[0].position.start.offset !== paragraph.position.start.offset ||
      paragraph.children[0].position.end.offset !== paragraph.position.end.offset ||
      !source
        .slice(previous, paragraph.position.start.offset)
        .split(/\r\n|\r|\n/)
        .slice(1, -1)
        .some((line) => line === '')
    )
      return;
    previous = paragraph.position.end.offset;
  }
  node.children = [...first.children, ...node.children.slice(1)];
}

/** Restore plain Markdown paragraphs only inside a proven compiler retry wrapper. */
export function restoreLegacyRetryParagraphs(
  tree: any,
  source: string,
  ranges: Array<[number, number]>
) {
  if (tree.type !== 'root' || !ranges.length) return;
  const starts = [0];
  for (const match of source.matchAll(/\r\n|\r|\n/g)) starts.push(match.index! + match[0].length);
  const place = (offset: number) => {
    let low = 0,
      high = starts.length;
    while (low + 1 < high) {
      const middle = (low + high) >> 1;
      if (starts[middle] <= offset) low = middle;
      else high = middle;
    }
    return { line: low + 1, column: offset - starts[low], offset };
  };
  const location = (start: number, end: number) => ({
    start,
    end,
    range: [start, end],
    loc: { start: place(start), end: place(end) },
  });
  for (const node of tree.children) {
    const program = node.data?.estree;
    const element = program?.body?.[0]?.expression;
    if (
      node.type !== 'mdxFlowExpression' ||
      node.position?.start.column !== 1 ||
      program?.body?.length !== 1 ||
      element?.type !== 'JSXElement' ||
      !ranges.some(([start, end]) => start === element.start && end === element.end) ||
      node.position.start.offset !== element.start - 1 ||
      node.position.end.offset !== element.end + 1 ||
      source[element.start - 1] !== '{' ||
      source[element.end] !== '}' ||
      node.value !== source.slice(element.start, element.end) ||
      element.openingElement.name.type !== 'JSXIdentifier' ||
      element.openingElement.name.name === 'p' ||
      element.openingElement.selfClosing ||
      element.closingElement?.name.name !== element.openingElement.name.name ||
      element.children.length !== 1 ||
      element.children[0].type !== 'JSXText'
    )
      continue;
    const opening = element.openingElement,
      closing = element.closingElement;
    const text = element.children[0];
    const raw = source.slice(opening.end, closing.start);
    if (
      text.start !== opening.end ||
      text.end !== closing.start ||
      text.raw !== raw ||
      text.value !== raw.replace(/\r\n|\r/g, '\n') ||
      /[\\*_~\x60\[\]<>{}&\t\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\uFFFD]/.test(raw) ||
      !opening.attributes.every((attribute: any) => {
        if (
          attribute.type !== 'JSXAttribute' ||
          attribute.name.type !== 'JSXIdentifier' ||
          ![attribute.start, attribute.end].every(Number.isInteger) ||
          attribute.start < opening.start ||
          attribute.end > opening.end
        )
          return false;
        if (attribute.value === null) return true;
        const value = attribute.value;
        const declared = source.slice(value.start, value.end);
        return (
          value.type === 'Literal' &&
          /^(['"])[\s\S]*\1$/.test(declared) &&
          literal(declared.slice(1, -1), value.value)
        );
      })
    )
      continue;
    const newlines = [...raw.matchAll(/\r\n|\r|\n/g)].map((match) => match[0]);
    let offset = opening.end;
    const lines = raw.split(/\r\n|\r|\n/).map((value, index) => {
      const line = { value, start: offset, end: offset + value.length };
      offset = line.end + (newlines[index]?.length || 0);
      return line;
    });
    const title = lines[0];
    if (
      !/^ +\S/.test(title.value) ||
      / $/.test(title.value) ||
      lines[1]?.value !== '' ||
      lines[lines.length - 1].value !== ''
    )
      continue;
    const paragraphs: any[] = [];
    let valid = true;
    for (let index = 2; index < lines.length; index++) {
      const line = lines[index];
      if (!line.value) continue;
      const parsed: any = markdown.parse(line.value);
      const paragraph = parsed.children[0];
      if (
        !line.value.trim() ||
        /^[ \t]|[ \t]$/.test(line.value) ||
        lines[index - 1].value !== '' ||
        lines[index + 1]?.value !== '' ||
        parsed.children.length !== 1 ||
        paragraph.type !== 'paragraph' ||
        paragraph.children.length !== 1 ||
        paragraph.children[0].type !== 'text' ||
        paragraph.children[0].value !== line.value
      ) {
        valid = false;
        break;
      }
      const boundary = (at: number) => location(at, at);
      paragraphs.push({
        type: 'JSXElement',
        ...location(line.start, line.end),
        openingElement: {
          type: 'JSXOpeningElement',
          ...boundary(line.start),
          name: { type: 'JSXIdentifier', name: 'p', ...boundary(line.start) },
          attributes: [],
          selfClosing: false,
        },
        closingElement: {
          type: 'JSXClosingElement',
          ...boundary(line.end),
          name: { type: 'JSXIdentifier', name: 'p', ...boundary(line.end) },
        },
        children: [
          {
            type: 'JSXExpressionContainer',
            ...location(line.start, line.end),
            expression: {
              type: 'Literal',
              value: line.value,
              raw: JSON.stringify(line.value),
              ...location(line.start, line.end),
            },
          },
        ],
      });
    }
    if (!valid || !paragraphs.length) continue;
    element.children = [
      { ...text, ...location(title.start, title.end), value: title.value, raw: title.value },
      ...paragraphs,
    ];
  }
}
