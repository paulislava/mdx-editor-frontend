import { decodeLegacyJsxText } from './sourceCompatibility.js';
import { createProcessor } from '@mdx-js/mdx';
import remarkGfm from 'remark-gfm';
import { restoreLegacyHeadingParagraphs } from './legacyHeadingBoundaries.js';
import { restoreLegacyExplicitParagraphs } from './legacyExplicitParagraphs.js';
import { restoreLegacyNativeListSpaces } from './legacyNativeListSpaces.js';
import { restoreLegacyFlowContainers } from './legacyFlowContainers.js';
import {
  unwrapLegacySpaceAnchor,
  restoreLegacyRetryParagraphs,
} from './legacyJsxParagraphBoundaries.js';

const inlineTypes = new Set([
  'text',
  'link',
  'linkReference',
  'emphasis',
  'strong',
  'delete',
  'inlineCode',
  'break',
  'mdxTextExpression',
  'mdxJsxTextElement',
]);
const jsxBoundaries = new Set(['mdxTextExpression', 'mdxJsxTextElement', 'mdxJsxFlowElement']);
const imageMarkdown = createProcessor().use(remarkGfm);

function legacyCompactList(node: any, source: string, listDepth: number, quoteDepth: number) {
  // MDX1 did not mark over-indented space-only separators as loose. Keep this
  // compatibility limited to top-level lists of paragraphs, not nested/code blocks.
  if (node.type !== 'list' || listDepth) return;
  const unquote = (value: string): string | null => {
    let line = value;
    for (let depth = 0; depth < quoteDepth; depth++) {
      const prefix = /^ {0,3}> ?/.exec(line);
      if (!prefix) return null;
      line = line.slice(prefix[0].length);
    }
    return line;
  };
  const listStart = node.position?.start.offset;
  if (
    !Number.isInteger(listStart) ||
    unquote(source.slice(source.lastIndexOf('\n', listStart - 1) + 1, listStart)) !== ''
  )
    return;
  const items = node.children;
  if (!node.spread && !items.some((item: any) => item.spread)) return;
  if (
    items.some(
      (item: any) =>
        !item.children.length || item.children.some((child: any) => child.type !== 'paragraph')
    )
  )
    return;
  const gapLines = (left: any, right: any): string[] | null => {
    const start = left.position?.end.offset,
      end = right.position?.start.offset;
    if (!Number.isInteger(start) || !Number.isInteger(end)) return null;
    const lines = source.slice(start, end).split(/\r\n|\r|\n/);
    if (!/^ *$/.test(lines[0])) return null;
    const remaining = lines.slice(1).map(unquote);
    if (remaining.some((line) => line === null || !/^ *$/.test(line))) return null;
    return remaining.slice(0, -1) as string[];
  };
  let hasSpaceSeparator = false;
  const continuationSpaces = new Map<any, number>();
  for (let index = 0; index < items.length; index++) {
    const item = items[index],
      paragraphs = item.children;
    const start = item.position?.start.offset,
      end = item.position?.end.offset;
    const contentStart = paragraphs[0].position?.start.offset;
    if (![start, end, contentStart].every(Number.isInteger)) return;
    const marker = source.slice(start, contentStart);
    if (!/^(?:\d+\.|[-+*]) {1,4}$/.test(marker)) return;
    let indent = marker.length;
    // MDX1 allowed the first nine ordered items an extra indentation column.
    if (Number(marker.trim()) < 10 && indent % 2 === 1) indent++;
    for (const rawLine of source
      .slice(start, end)
      .split(/\r\n|\r|\n/)
      .slice(1)) {
      const line = unquote(rawLine);
      if (line === null) return;
      if (line.trim()) indent = Math.min(indent, line.match(/^ */)![0].length);
    }
    if (!indent) return;
    for (let paragraph = 1; paragraph < paragraphs.length; paragraph++) {
      const lines = gapLines(paragraphs[paragraph - 1], paragraphs[paragraph]);
      if (!lines?.length || lines.some((line) => line.length <= indent)) return;
      const offset = paragraphs[paragraph].position.start.offset;
      const prefix = unquote(source.slice(source.lastIndexOf('\n', offset - 1) + 1, offset));
      if (prefix === null || !/^ *$/.test(prefix) || prefix.length < indent) return;
      // Four residual columns are legacy code indentation, outside this plain-list mode.
      if (prefix.length - indent >= 4) return;
      continuationSpaces.set(paragraphs[paragraph], prefix.length - indent);
      hasSpaceSeparator = true;
    }
    if (index) {
      const lines = gapLines(items[index - 1], item);
      if (!lines || lines.some((line) => !line.length)) return;
      if (lines.length) hasSpaceSeparator = true;
    }
  }
  if (!hasSpaceSeparator) return;
  node.spread = false;
  for (const item of items) {
    const paragraphs = item.children;
    const children = paragraphs.flatMap((paragraph: any) => {
      const inline = [...paragraph.children];
      const spaces = continuationSpaces.get(paragraph) || 0;
      if (spaces) {
        const end = paragraph.position.start;
        inline.unshift({
          type: 'text',
          value: ' '.repeat(spaces),
          position: {
            start: { ...end, column: end.column - spaces, offset: end.offset - spaces },
            end,
          },
        });
      }
      const start = inline[inline.length - 1]?.position?.end;
      const end = paragraph.position?.end;
      if (Number.isInteger(start?.offset) && Number.isInteger(end?.offset)) {
        const trailing = source.slice(start.offset, end.offset);
        if (/^ +$/.test(trailing))
          inline.push({ type: 'text', value: trailing, position: { start, end } });
      }
      return inline;
    });
    item.spread = false;
    item.children = [
      {
        ...paragraphs[0],
        children,
        position: {
          start: paragraphs[0].position.start,
          end: paragraphs[paragraphs.length - 1].position.end,
        },
      },
    ];
  }
}

/** Renderer opt-in for the direct inline children used by tightly formatted legacy JSX. */
export function remarkLegacyTightJsxParagraphs(
  options: { adaptedRanges?: Array<[number, number]>; knownComponents?: ReadonlySet<string> } = {}
) {
  return (tree: any, file: any) => {
    const source = String(file);
    restoreLegacyRetryParagraphs(tree, source, options.adaptedRanges || []);
    restoreLegacyExplicitParagraphs(tree, source, options.adaptedRanges || []);
    const openingOffset = (node: any) => {
      const start = node.position?.start.offset;
      const ends = (node.attributes || []).map((attribute: any) => attribute.position?.end.offset);
      if (![start, ...ends].every(Number.isInteger)) return -1;
      const afterAttributes = Math.max(start + 1 + (node.name || '').length, ...ends);
      return source.indexOf('>', afterAttributes) + 1;
    };
    const escapedStarLiteral = (node: any) => {
      const paragraph = node.children?.[0],
        text = paragraph?.children?.[0];
      if (
        node.type !== 'mdxJsxFlowElement' ||
        typeof node.name !== 'string' ||
        ['p', 'pre', 'code'].includes(node.name) ||
        node.data?.legacyContinuation ||
        node.children.length !== 1 ||
        paragraph.type !== 'paragraph' ||
        paragraph.children.length !== 1 ||
        text?.type !== 'text' ||
        text.data
      )
        return;
      const start = node.position?.start.offset,
        end = node.position?.end.offset,
        from = paragraph.position?.start.offset,
        to = paragraph.position?.end.offset,
        opening = openingOffset(node);
      if (
        ![start, end, from, to].every(Number.isInteger) ||
        start < 0 ||
        end > source.length ||
        opening <= start ||
        opening > from ||
        from >= to ||
        to >= end ||
        text.position?.start.offset !== from ||
        text.position?.end.offset !== to ||
        !source.startsWith(`<${node.name}`, start) ||
        !/^(?:\r\n|\r|\n)$/.test(source.slice(opening, from))
      )
        return;
      const closing = source.lastIndexOf('</', end - 1);
      if (
        source.slice(closing, end) !== `</${node.name}>` ||
        !/^(?:\r\n|\r|\n)$/.test(source.slice(to, closing))
      )
        return;
      const raw = source.slice(from, to),
        lines = raw.split(/\r\n|\r|\n/);
      if (
        lines.some(
          (line) =>
            !line || line.trim() !== line || /[<>{}\u0000-\u001f\u007f-\u009f\uFFFD]/.test(line)
        )
      )
        return;
      let comparable = '',
        escaped = false;
      for (let index = 0; index < raw.length; index++) {
        if (raw[index] === '\\') {
          const next = raw[index + 1];
          if (next === '*') {
            comparable += '*';
            index++;
            escaped = true;
            continue;
          }
          // Other Markdown punctuation escapes need their own proven profile.
          if (next && /[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~]/.test(next)) return;
        }
        comparable += raw[index];
      }
      const decoded = decodeLegacyJsxText(raw),
        comparableDecoded = decodeLegacyJsxText(comparable);
      const sameLines = (value: string) => value.split(/\r\n|\r|\n/).join('\n');
      if (
        !escaped ||
        decoded === null ||
        comparableDecoded === null ||
        sameLines(comparableDecoded) !== sameLines(text.value) ||
        decoded.split(/\r\n|\r|\n/).length !== lines.length ||
        decoded.split(/\r\n|\r|\n/).some((line) => /[\u0000-\u001f\u007f-\u009f\uFFFD]/.test(line))
      )
        return;
      // Only this source-proven JSX literal restores the slashes consumed by Markdown.
      node.children = [
        { ...text, value: decoded.split(/\r\n|\r|\n/).join(' '), position: paragraph.position },
      ];
    };
    // A line containing spaces continued MDX1's JSX block. A genuinely empty
    // line started Markdown again. Do not broaden this to arbitrary whitespace.
    const continuesJsx = (gap: string) => {
      if (!/^[ \r\n]*$/.test(gap)) return false;
      return gap
        .split(/\r\n|\r|\n/)
        .slice(1, -1)
        .every((line) => line.length > 0);
    };
    const tightGap = (gap: string) =>
      /^[\t \r\n]*$/.test(gap) && (gap.match(/\r\n|\r|\n/g) || []).length <= 1;
    // New continuation cases are deliberately narrower than the existing
    // tight-JSX mode: rich Markdown and authored line breaks keep their native
    // boundaries rather than combining half of each parser's interpretation.
    const plainLine = (children: any[], headingTail = false) =>
      children.length > 0 &&
      children.every(
        (child: any, index: number) =>
          child.type === 'text' &&
          !/[\r\n]/.test(
            headingTail && index === 0
              ? child.value.replace(/^[\t ]*(?:\r\n|\r|\n)[\t ]*/, '')
              : child.value
          )
      );
    const inlineChildren = (children: any[], trimJsxEdges = false): any[] =>
      children.flatMap((child: any, index: number) => {
        // Each explicit JSX child has its own whitespace/Markdown boundary.
        if (child.type === 'mdxJsxTextElement' || child.type === 'mdxJsxFlowElement')
          return [child];
        // Inline JSX can retain layout-only newlines in its first/last text node.
        // Trim these edges without changing soft breaks between content nodes.
        if (trimJsxEdges && child.type === 'text') {
          if (index === 0) child.value = child.value.replace(/^[\t ]*(?:\r\n|\r|\n)[\t \r\n]*/, '');
          if (index === children.length - 1 && children[index - 1]?.type !== 'break')
            child.value = child.value.replace(/[\t \r\n]*(?:\r\n|\r|\n)[\t ]*$/, '');
        }
        // JSX discards a whitespace-only line between expressions/elements.
        // Markdown siblings (including unwrapped autolinks) keep their soft breaks.
        if (
          child.type === 'text' &&
          jsxBoundaries.has(children[index - 1]?.type) &&
          jsxBoundaries.has(children[index + 1]?.type) &&
          /^[\t \r\n]*$/.test(child.value) &&
          /[\r\n]/.test(child.value)
        )
          child.value = '';
        if (child.children) child.children = inlineChildren(child.children);
        // GFM literal autolinks did not run in MDX1's tight JSX. Authored Markdown
        // links and angle autolinks have their own delimiters and remain untouched.
        if (child.type === 'link') {
          const start = child.position?.start.offset;
          if (Number.isInteger(start) && !['[', '<'].includes(source[start])) return child.children;
        }
        return [child];
      });
    const tableCellSeparatorBreaks = (node: any) => {
      if (!['mdxJsxFlowElement', 'mdxJsxTextElement'].includes(node.type) || node.name !== 'tr')
        return;
      if (!node.children.some((child: any) => child.type === 'break')) return;
      const rowStart = node.position?.start.offset,
        rowEnd = node.position?.end.offset;
      if (
        ![rowStart, rowEnd].every(Number.isInteger) ||
        rowStart < 0 ||
        rowEnd <= rowStart ||
        rowEnd > source.length
      )
        return;
      const row = source.slice(rowStart, rowEnd);
      if (row.includes('\\')) return;
      if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\uFFFD]/.test(row)) return;
      // Keep the whole previous row when its references need a different JSX
      // decoder. Changing layout must not create a mixed parser result.
      for (let index = 0; index < row.length; index++) {
        if (row[index] !== '&') continue;
        const reference = /^&(?:#[xX][\da-fA-F]{1,6}|#\d{1,7}|[A-Za-z][\dA-Za-z]{1,31});/.exec(
          row.slice(index)
        )?.[0];
        if (!reference) return;
        const numeric = /^&#(?:(\d+)|[xX]([\da-fA-F]+));$/.exec(reference);
        if (numeric) {
          const code = numeric[1] ? Number(numeric[1]) : parseInt(numeric[2], 16);
          // The JSX decoder's numeric references use UTF-16 code units.
          if (
            code > 0xffff ||
            (code >= 0xd800 && code <= 0xdfff) ||
            (code >= 0xfdd0 && code <= 0xfdef) ||
            code === 0xfffe ||
            code === 0xffff
          )
            return;
        }
        const value = decodeLegacyJsxText(reference);
        if (
          value === null ||
          value === reference ||
          /[\u0000-\u001f\u007f-\u009f\uFFFD]/.test(value)
        )
          return;
        index += reference.length - 1;
      }
      const cell = (child: any) => {
        if (
          !['mdxJsxFlowElement', 'mdxJsxTextElement'].includes(child?.type) ||
          !['td', 'th'].includes(child.name)
        )
          return false;
        const start = child.position?.start.offset,
          end = child.position?.end.offset;
        if (![start, end].every(Number.isInteger)) return false;
        const raw = source.slice(start, end);
        return /^<t[dh](?:[\t >])/.test(raw) && raw.endsWith(`</${child.name}>`);
      };
      node.children = node.children.filter((child: any, index: number, children: any[]) => {
        if (child.type !== 'break') return true;
        const before = children[index - 1],
          after = children[index + 1];
        if (!cell(before) || !cell(after)) return true;
        const start = child.position?.start.offset,
          end = child.position?.end.offset;
        const from = before.position.end.offset,
          to = after.position.start.offset;
        // Only spaces at the structural cell boundary generated this Markdown
        // break. Authored br elements and breaks inside cell content stay intact.
        return !(
          [start, end].every(Number.isInteger) &&
          start === from &&
          end > start &&
          end <= to &&
          /^ {2,}(?:\r\n|\r|\n)[\t ]*$/.test(source.slice(from, to))
        );
      });
    };
    const singleNumberedJsxLine = (node: any) => {
      if (
        !['mdxJsxFlowElement', 'mdxJsxTextElement'].includes(node.type) ||
        typeof node.name !== 'string' ||
        node.name === 'p' ||
        node.children?.length !== 1
      )
        return;
      const list = node.children[0],
        item = list.children?.[0],
        paragraph = item?.children?.[0];
      if (
        list.type !== 'list' ||
        !list.ordered ||
        list.spread ||
        list.children.length !== 1 ||
        item.spread ||
        item.children.length !== 1 ||
        paragraph.type !== 'paragraph' ||
        paragraph.children.length !== 1 ||
        !plainLine(paragraph.children)
      )
        return;
      const start = list.position?.start.offset,
        content = paragraph.position?.start.offset,
        finish = list.position?.end.offset,
        end = node.position?.end.offset,
        opening = openingOffset(node);
      if (![start, content, finish, end].every(Number.isInteger) || opening <= 0) return;
      const closing = source.lastIndexOf('</', end - 1),
        raw = source.slice(start, finish),
        marker = source.slice(start, content);
      const controlReference = Array.from(raw.matchAll(/&#(?:(\d+)|[xX]([\da-fA-F]+));/g)).some(
        (match) => {
          const value = match[1] ? Number(match[1]) : parseInt(match[2], 16);
          return value < 32 || (value >= 127 && value < 160);
        }
      );
      // A single tight JSX literal can look like a Markdown ordered list.
      // Rich/multiline lists and blank boundaries keep their existing behavior.
      if (
        closing < finish ||
        !tightGap(source.slice(opening, start)) ||
        !tightGap(source.slice(finish, closing)) ||
        !/^\d+\. {1,4}$/.test(marker) ||
        /[\\\u0000-\u001f\u007f-\u009f\uFFFD]/.test(raw + paragraph.children[0].value) ||
        controlReference ||
        /[\t ]$/.test(raw)
      )
        return;
      node.children = [
        {
          type: 'text',
          value: marker + paragraph.children[0].value,
          position: list.position,
        },
      ];
    };
    const brListContinuation = (node: any) => {
      if (!['mdxJsxFlowElement', 'mdxJsxTextElement'].includes(node.type) || node.name === 'p')
        return;
      // MDX3 has already consumed Markdown escapes. Those fragments cannot
      // safely become MDX1 JSX literals, which retained the original slashes.
      const unescapedText = (child: any) => {
        const start = child.position?.start.offset,
          end = child.position?.end.offset;
        return (
          Number.isInteger(start) &&
          Number.isInteger(end) &&
          !source.slice(start, end).includes('\\')
        );
      };
      const children = node.children || [];
      const list = children[children.length - 1];
      if (
        children.length < 4 ||
        children[0].type !== 'paragraph' ||
        !plainLine(children[0].children) ||
        !children[0].children.every(unescapedText) ||
        !children
          .slice(1, -1)
          .every(
            (child: any) =>
              ['mdxJsxFlowElement', 'mdxJsxTextElement'].includes(child.type) &&
              child.name === 'br' &&
              !child.children?.length &&
              !child.attributes?.length
          ) ||
        list.type !== 'list' ||
        !list.ordered ||
        list.spread ||
        list.children.some(
          (item: any) =>
            item.children.length !== 1 || item.children[0].type !== 'paragraph' || item.spread
        )
      )
        return;
      const opening = openingOffset(node);
      const end = node.position?.end.offset;
      const closing = Number.isInteger(end) ? source.lastIndexOf('</', end - 1) : -1;
      let previous = opening;
      for (const child of children) {
        const start = child.position?.start.offset;
        const finish = child.position?.end.offset;
        if (
          !Number.isInteger(start) ||
          !Number.isInteger(finish) ||
          !tightGap(source.slice(previous, start))
        )
          return;
        previous = finish;
      }
      if (
        opening <= 0 ||
        closing < previous ||
        !/^[\t \r\n]*$/.test(source.slice(previous, closing))
      )
        return;
      const inline = [...children[0].children, ...children.slice(1, -1)];
      let previousItem: any;
      for (const item of list.children) {
        const paragraph = item.children[0];
        const start = item.position?.start.offset;
        const content = paragraph.position?.start.offset;
        if (
          !Number.isInteger(start) ||
          !Number.isInteger(content) ||
          !/^\d+\. +$/.test(source.slice(start, content)) ||
          paragraph.children.some(
            (child: any) =>
              !(child.type === 'text' && !/[\r\n]/.test(child.value) && unescapedText(child)) &&
              !(
                child.type === 'mdxJsxTextElement' &&
                child.name === 'br' &&
                !child.children?.length &&
                !child.attributes?.length
              )
          )
        )
          return;
        if (previousItem) {
          const end = previousItem.position?.end.offset;
          if (!Number.isInteger(end)) return;
          const gap = source.slice(end, start);
          if (!tightGap(gap)) return;
          const previousChildren = previousItem.children[0].children;
          // JSX folds a line boundary between literal text into one space.
          // An explicit br already supplies the boundary and adds no space.
          if (previousChildren[previousChildren.length - 1]?.type === 'text' && /[\r\n]/.test(gap))
            inline.push({
              type: 'text',
              value: ' ',
              position: { start: previousItem.position.end, end: item.position.start },
            });
        }
        inline.push(
          {
            type: 'text',
            value: source.slice(start, content),
            position: { start: item.position.start, end: paragraph.position.start },
          },
          ...paragraph.children
        );
        previousItem = item;
      }
      const literal: any[] = [];
      for (const child of inline) {
        const previous = literal[literal.length - 1];
        // These chunks are one JSX literal run in MDX1. Keep the same React
        // text boundary rather than inserting boundaries around marker/gap parts.
        if (child.type === 'text' && previous?.type === 'text') {
          previous.value += child.value;
          previous.position = { start: previous.position.start, end: child.position.end };
        } else literal.push({ ...child });
      }
      node.children = literal;
    };
    const literalLine = (from: number, to: number, value: string) => {
      const raw = source.slice(from, to);
      return (
        !/[\\<>{}\u0000-\u001f\u007f-\u009f\uFFFD]/.test(raw + value) &&
        !/[\t ]$/.test(raw) &&
        decodeLegacyJsxText(raw) === value &&
        !Array.from(raw.matchAll(/&#(?:(\d+)|[xX]([\da-fA-F]+));/g)).some((match) => {
          const code = match[1] ? Number(match[1]) : parseInt(match[2], 16);
          return code < 32 || (code >= 127 && code < 160);
        })
      );
    };
    const titleListContinuation = (siblings: any[], index: number) => {
      const card = siblings[index],
        title = siblings[index + 1],
        list = siblings[index + 2];
      const strong = title?.children?.[0];
      if (
        card.type !== 'mdxJsxFlowElement' ||
        card.children?.length ||
        card.position?.start.column !== 1 ||
        card.position?.start.line !== card.position?.end.line ||
        title?.type !== 'paragraph' ||
        title.children.length !== 1 ||
        strong.type !== 'strong' ||
        strong.children.length !== 1 ||
        strong.children[0].type !== 'text' ||
        title.position?.start.line !== title.position?.end.line ||
        list?.type !== 'list' ||
        list.ordered ||
        list.spread ||
        !list.children.length
      )
        return null;
      const start = card.position?.start.offset,
        cardEnd = card.position?.end.offset,
        titleStart = title.position?.start.offset,
        titleEnd = title.position?.end.offset,
        listStart = list.position?.start.offset,
        listEnd = list.position?.end.offset;
      if (
        ![start, cardEnd, titleStart, titleEnd, listStart, listEnd].every(Number.isInteger) ||
        !source.slice(start, cardEnd).endsWith('/>')
      )
        return null;
      const oneLineGap = (from: number, to: number) =>
        /^[\t ]*(?:\r\n|\r|\n)[\t ]*$/.test(source.slice(from, to));
      const blankGap = (from: number, to: number) => {
        const gap = source.slice(from, to);
        return (
          /^[\t \r\n]*$/.test(gap) &&
          gap
            .split(/\r\n|\r|\n/)
            .slice(1, -1)
            .some((line) => line === '')
        );
      };
      const before = siblings[index - 1]?.position?.end.offset,
        after = siblings[index + 3]?.position?.start.offset;
      if (
        !oneLineGap(cardEnd, titleStart) ||
        !oneLineGap(titleEnd, listStart) ||
        (index === 0 && !/^[\t \r\n]*$/.test(source.slice(0, start))) ||
        (index > 0 && (!Number.isInteger(before) || !blankGap(before, start))) ||
        (!siblings[index + 3] && !/^[\t \r\n]*$/.test(source.slice(listEnd))) ||
        (siblings[index + 3] && (!Number.isInteger(after) || !blankGap(listEnd, after)))
      )
        return null;
      const delimiter = source.slice(titleStart, titleStart + 2);
      if (
        !['**', '__'].includes(delimiter) ||
        !source.slice(titleStart, titleEnd).endsWith(delimiter) ||
        !literalLine(titleStart, titleEnd, delimiter + strong.children[0].value + delimiter)
      )
        return null;
      const lines = [delimiter + strong.children[0].value + delimiter];
      let previous = titleEnd;
      for (const item of list.children) {
        const paragraph = item.children?.[0],
          from = item.position?.start.offset,
          content = paragraph?.position?.start.offset,
          to = item.position?.end.offset;
        if (
          item.spread ||
          item.children.length !== 1 ||
          paragraph?.type !== 'paragraph' ||
          paragraph.children.length !== 1 ||
          paragraph.children[0].type !== 'text' ||
          ![from, content, to].every(Number.isInteger) ||
          !oneLineGap(previous, from) ||
          !/^[-+*] {1,4}$/.test(source.slice(from, content)) ||
          !literalLine(from, to, source.slice(from, content) + paragraph.children[0].value)
        )
          return null;
        lines.push(source.slice(from, content) + paragraph.children[0].value);
        previous = to;
      }
      return {
        type: 'mdxJsxFlowElement',
        name: null,
        attributes: [],
        children: [
          card,
          {
            type: 'text',
            value: lines.join(' '),
            position: { start: title.position.start, end: list.position.end },
          },
        ],
        position: { start: card.position.start, end: list.position.end },
        data: { legacyContinuation: true },
      };
    };
    const spaceListContinuation = (siblings: any[], index: number) => {
      const card = siblings[index],
        list = siblings[index + 1];
      if (
        card.type !== 'mdxJsxFlowElement' ||
        card.children?.length ||
        card.position?.start.column !== 1 ||
        card.position?.start.line !== card.position?.end.line ||
        list?.type !== 'list' ||
        list.ordered ||
        !list.children.length
      )
        return null;
      const start = card.position?.start.offset,
        end = card.position?.end.offset,
        listStart = list.position?.start.offset,
        listEnd = list.position?.end.offset;
      if (
        ![start, end, listStart, listEnd].every(Number.isInteger) ||
        !source.slice(start, end).endsWith('/>')
      )
        return null;
      const gap = source.slice(end, listStart);
      if (!continuesJsx(gap) || !gap.split(/\r\n|\r|\n/).slice(1, -1).length) return null;
      const blankGap = (from: number, to: number) => {
        const value = source.slice(from, to);
        return (
          /^[\t \r\n]*$/.test(value) &&
          value
            .split(/\r\n|\r|\n/)
            .slice(1, -1)
            .some((line) => line === '')
        );
      };
      const before = siblings[index - 1]?.position?.end.offset,
        after = siblings[index + 2]?.position?.start.offset;
      if (
        (index === 0 && !/^[\t \r\n]*$/.test(source.slice(0, start))) ||
        (index > 0 && (!Number.isInteger(before) || !blankGap(before, start))) ||
        (!siblings[index + 2] && !/^[\t \r\n]*$/.test(source.slice(listEnd))) ||
        (siblings[index + 2] && (!Number.isInteger(after) || !blankGap(listEnd, after)))
      )
        return null;
      const inlineLiteral = (child: any): string | null => {
        const from = child.position?.start.offset,
          to = child.position?.end.offset;
        if (![from, to].every(Number.isInteger)) return null;
        if (child.type === 'text') return child.value;
        if (!['strong', 'emphasis'].includes(child.type)) return null;
        const width = child.type === 'strong' ? 2 : 1,
          marker = source.slice(from, from + width);
        if (
          !(width === 2 ? ['**', '__'] : ['*', '_']).includes(marker) ||
          source.slice(to - width, to) !== marker
        )
          return null;
        const content = child.children.map(inlineLiteral);
        return content.some((part: string | null) => part === null)
          ? null
          : marker + content.join('') + marker;
      };
      const lines: string[] = [];
      let previous = end;
      for (const item of list.children) {
        const paragraph = item.children?.[0],
          from = item.position?.start.offset,
          content = paragraph?.position?.start.offset,
          to = item.position?.end.offset;
        if (
          item.children.length !== 1 ||
          paragraph?.type !== 'paragraph' ||
          paragraph.position?.start.line !== paragraph.position?.end.line ||
          ![from, content, to].every(Number.isInteger) ||
          !/[\r\n]/.test(source.slice(previous, from)) ||
          !continuesJsx(source.slice(previous, from)) ||
          !/^[-+*] {1,4}$/.test(source.slice(from, content))
        )
          return null;
        const contentParts = paragraph.children.map(inlineLiteral);
        if (contentParts.some((part: string | null) => part === null)) return null;
        const value = source.slice(from, content) + contentParts.join('');
        if (!literalLine(from, to, value)) return null;
        lines.push(value);
        previous = to;
      }
      // Spaces-only lines continue the JSX block; a real empty line ends it.
      // Restore the complete supported run, never part of a Markdown list.
      return {
        type: 'mdxJsxFlowElement',
        name: null,
        attributes: [],
        children: [card, { type: 'text', value: lines.join(' '), position: list.position }],
        position: { start: card.position.start, end: list.position.end },
        data: { legacyContinuation: true },
      };
    };
    const rootContinuations = (node: any) => {
      if (node.type !== 'root') return;
      const children: any[] = [];
      for (let index = 0; index < node.children.length; index++) {
        const child = node.children[index];
        const spaceList = spaceListContinuation(node.children, index);
        if (spaceList) {
          (file.data.legacyTitleListContinuations ||= new Set()).add(
            spaceList.position.start.offset
          );
          children.push(spaceList);
          index++;
          continue;
        }
        const literal = titleListContinuation(node.children, index);
        if (literal) {
          (file.data.legacyTitleListContinuations ||= new Set()).add(literal.position.start.offset);
          children.push(literal);
          index += 2;
          continue;
        }
        const first = child.children?.[0];
        if (
          child.type === 'paragraph' &&
          first?.type === 'mdxJsxTextElement' &&
          /^h[1-6]$/.test(first.name || '') &&
          plainLine(child.children.slice(1), true)
        ) {
          const tail = child.children.slice(1);
          if (tail[0]?.type === 'text')
            tail[0].value = tail[0].value.replace(/^[\t ]*(?:\r\n|\r|\n)[\t ]*/, '');
          children.push({
            type: 'mdxJsxFlowElement',
            name: null,
            attributes: [],
            children: [first, ...tail],
            position: child.position,
            data: { legacyContinuation: true },
          });
          continue;
        }
        const previous = children[children.length - 1];
        const start = child.position?.start.offset;
        const end = previous?.position?.end.offset;
        if (
          child.type === 'paragraph' &&
          previous?.type === 'mdxJsxFlowElement' &&
          !previous.data?.legacyContinuation &&
          plainLine(child.children) &&
          Number.isInteger(start) &&
          Number.isInteger(end) &&
          continuesJsx(source.slice(end, start))
        ) {
          children[children.length - 1] = {
            type: 'mdxJsxFlowElement',
            name: null,
            attributes: [],
            children: [previous, ...child.children],
            position: { start: previous.position.start, end: child.position.end },
            data: { legacyContinuation: true },
          };
        } else children.push(child);
      }
      node.children = children;
    };
    const pairedDivLiteral = (node: any, parents: any[], owner: any) => {
      if (
        parents.length !== 2 ||
        parents[0].type !== 'mdxJsxFlowElement' ||
        parents[0].name !== 'Collapsible' ||
        parents[1].type !== 'mdxJsxFlowElement' ||
        parents[1].name !== 'div' ||
        parents[1].attributes.length ||
        !['mdxJsxTextElement', 'mdxJsxFlowElement'].includes(node.type) ||
        node.name !== 'div' ||
        node.attributes.length ||
        owner?.children.length !== 1 ||
        owner.children[0] !== node
      )
        return;
      const point = (at: number) => {
        const prefix = source.slice(0, at);
        return {
          line: prefix.split(/\r\n|\r|\n/).length,
          column: at - Math.max(prefix.lastIndexOf('\n'), prefix.lastIndexOf('\r')),
          offset: at,
        };
      };
      const rawOf = (part: any): string | null => {
        const from = part.position?.start?.offset,
          to = part.position?.end?.offset;
        if (![from, to].every(Number.isInteger) || from < 0 || to <= from || to > source.length)
          return null;
        if (
          !['start', 'end'].every((edge) => {
            const expected = point(part.position[edge].offset);
            return (
              expected.line === part.position[edge].line &&
              expected.column === part.position[edge].column
            );
          })
        )
          return null;
        return source.slice(from, to);
      };
      const raw = rawOf(node);
      const container = rawOf(parents[0]),
        outer = rawOf(parents[1]);
      if (
        container === null ||
        !/^<Collapsible(?=[\t \r\n>])/.test(container) ||
        !container.endsWith('</Collapsible>') ||
        outer === null ||
        raw === null ||
        rawOf(owner) === null ||
        node.position.start.column !== 1 ||
        node.position.start.line !== node.position.end.line ||
        !raw.startsWith('<div>') ||
        !raw.endsWith('</div>')
      )
        return;
      if (
        !/^<div>(?:\r\n|\r|\n)$/.test(
          source.slice(parents[1].position.start.offset, node.position.start.offset)
        ) ||
        !/^(?:\r\n|\r|\n)<\/div>$/.test(
          source.slice(node.position.end.offset, parents[1].position.end.offset)
        ) ||
        parents[1].position.start.offset < parents[0].position.start.offset ||
        parents[1].position.end.offset > parents[0].position.end.offset
      )
        return;
      if (node.type === 'mdxJsxTextElement') {
        if (
          owner.type !== 'paragraph' ||
          rawOf(owner) !== raw ||
          owner.position.start.offset !== node.position.start.offset ||
          owner.position.end.offset !== node.position.end.offset
        )
          return;
      } else if (owner !== parents[1]) return;
      const body = raw.slice(5, -6),
        paragraph = {
          type: 'paragraph',
          children: node.children,
          position: {
            start: point(node.position.start.offset + 5),
            end: point(node.position.end.offset - 6),
          },
        };
      if (
        !body.includes('&') ||
        /[\\\x60<>{}\u0000-\u001f\u007f-\u009f\uFFFD]/.test(body) ||
        !paragraph.children.some((child: any) => child.type === 'link') ||
        !paragraph.children.every(
          (child: any) =>
            child.type === 'text' ||
            (child.type === 'link' && child.children.every((part: any) => part.type === 'text'))
        )
      )
        return;
      const decoded = decodeLegacyJsxText(body);
      if (decoded === null || /[\u0000-\u001f\u007f-\u009f\uFFFD]/.test(decoded)) return;
      // Prove the complete native paragraph, including every label/URL/value
      // and its original range, before retaining its single-line JSX literal.
      const parsed: any = imageMarkdown.parse(body);
      if (parsed.children.length !== 1 || parsed.children[0].type !== 'paragraph') return;
      const shift = (part: any) => {
        if (part.position)
          for (const edge of ['start', 'end'])
            part.position[edge] = point(
              paragraph.position.start.offset + part.position[edge].offset
            );
        part.children?.forEach(shift);
      };
      shift(parsed.children[0]);
      if (JSON.stringify(parsed.children[0]) !== JSON.stringify(paragraph)) return;
      node.children = [{ type: 'text', value: decoded, position: paragraph.position }];
    };
    const imageRichContinuations = (node: any) => {
      if (node.type !== 'root') return;
      const rawOf = (part: any): string | null => {
        const from = part.position?.start?.offset,
          to = part.position?.end?.offset;
        if (![from, to].every(Number.isInteger) || from < 0 || to <= from || to > source.length)
          return null;
        for (const edge of ['start', 'end']) {
          const at = part.position[edge].offset,
            prefix = source.slice(0, at);
          if (
            part.position[edge].line !== prefix.split(/\r\n|\r|\n/).length ||
            part.position[edge].column !==
              at - Math.max(prefix.lastIndexOf('\n'), prefix.lastIndexOf('\r'))
          )
            return null;
        }
        return source.slice(from, to);
      };
      // Reparse only to prove the positioned native subtree still describes its
      // original source. This never evaluates expressions or rewrites input.
      const original = (part: any) => {
        const raw = rawOf(part);
        if (raw === null || part.position.start.column !== 1) return null;
        const clean = (value: any): any => {
          if (Array.isArray(value)) return value.map(clean);
          if (!value || typeof value !== 'object') return value;
          return Object.fromEntries(
            Object.entries(value)
              .filter(
                ([key, item]) =>
                  !(
                    key === 'data' &&
                    ['mdxJsxFlowElement', 'mdxJsxTextElement'].includes(value.type) &&
                    item &&
                    Object.keys(item).length === 1 &&
                    (item as any)._mdxExplicitJsx === true
                  )
              )
              .map(([key, item]) => [key, clean(item)])
          );
        };
        const positioned = (value: any): boolean =>
          rawOf(value) !== null &&
          (value.children || []).every(positioned) &&
          (value.attributes || []).every(positioned);
        if (!positioned(part)) return null;
        try {
          const parsed: any = imageMarkdown.parse(raw);
          const nodePosition = part.position;
          const shift = (part: any) => {
            if (part.position)
              for (const edge of ['start', 'end']) {
                part.position[edge].offset += nodePosition.start.offset;
                part.position[edge].line += nodePosition.start.line - 1;
              }
            part.children?.forEach(shift);
            part.attributes?.forEach(shift);
          };
          parsed.children.forEach(shift);
          return parsed.children.length === 1 &&
            JSON.stringify(clean(parsed.children[0])) === JSON.stringify(clean(part))
            ? raw
            : null;
        } catch {
          return null;
        }
      };
      const image = (part: any) =>
        part?.type === 'mdxJsxFlowElement' &&
        part.name === 'Image' &&
        !part.children.length &&
        part.attributes.every(
          (attribute: any) =>
            attribute.type === 'mdxJsxAttribute' &&
            (attribute.value === null || typeof attribute.value === 'string')
        ) &&
        original(part)?.endsWith('/>');
      const literal = (part: any): any | null => {
        if (part?.type !== 'paragraph') return null;
        const raw = original(part);
        const supported = (child: any): boolean =>
          ['text', 'strong', 'emphasis', 'link'].includes(child.type) &&
          (child.children || []).every(supported);
        if (
          raw === null ||
          !/^—[ \u00a0]/.test(raw) ||
          !part.children.every(supported) ||
          !part.children.some((child: any) =>
            ['strong', 'emphasis', 'link'].includes(child.type)
          ) ||
          /[\\\x60<>{}\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\uFFFD]/.test(raw) ||
          raw.split(/\r\n|\r|\n/).some((line) => !line || line.trim() !== line)
        )
          return null;
        const decoded = decodeLegacyJsxText(raw);
        if (
          decoded === null ||
          /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\uFFFD]/.test(decoded)
        )
          return null;
        return {
          type: 'text',
          value: decoded.split(/\r\n|\r|\n/).join(' '),
          position: part.position,
        };
      };
      const children: any[] = [];
      for (let index = 0; index < node.children.length; index++) {
        const first = node.children[index];
        if (!image(first)) {
          children.push(first);
          continue;
        }
        const group = [first];
        let end = index,
          rich = false,
          valid = true;
        while (end + 1 < node.children.length) {
          const previous = node.children[end],
            next = node.children[end + 1];
          if (rawOf(next) === null) {
            valid = false;
            break;
          }
          const gap = source.slice(previous.position.end.offset, next.position.start.offset);
          if (!/^(?:\r\n|\r|\n)$/.test(gap)) {
            valid =
              /^[ \t\r\n]*$/.test(gap) &&
              gap
                .split(/\r\n|\r|\n/)
                .slice(1, -1)
                .some((line) => line === '');
            break;
          }
          const text = literal(next);
          const br =
            next.type === 'mdxJsxFlowElement' &&
            next.name === 'br' &&
            !next.children.length &&
            !next.attributes.length &&
            /^<br ?\/>$/.test(original(next) || '');
          if (text) {
            group.push(text);
            rich = true;
          } else if (br || image(next)) group.push(next);
          else {
            valid = false;
            break;
          }
          end++;
        }
        if (!rich || !valid) {
          children.push(first);
          continue;
        }
        children.push({
          type: 'mdxJsxFlowElement',
          name: null,
          attributes: [],
          children: group,
          position: { start: first.position.start, end: node.children[end].position.end },
          data: { legacyContinuation: true },
        });
        index = end;
      }
      node.children = children;
    };
    const spaceMultilineFirst = (node: any) => {
      if (
        !['mdxJsxFlowElement', 'mdxJsxTextElement'].includes(node.type) ||
        typeof node.name !== 'string' ||
        node.name === 'p' ||
        !node.children?.length ||
        !node.children.every((child: any) => child.type === 'paragraph')
      )
        return;
      const paragraph = node.children[0],
        text = paragraph.children?.[0];
      if (paragraph.children.length !== 1 || text.type !== 'text') return;
      const opening = openingOffset(node),
        start = paragraph.position?.start.offset,
        end = paragraph.position?.end.offset;
      if (opening <= 0 || ![start, end].every(Number.isInteger)) return;
      const gap = source.slice(opening, start),
        raw = source.slice(start, end);
      const next = node.children[1]?.position?.start.offset;
      if (
        node.children.length > 1 &&
        (!Number.isInteger(next) ||
          !source
            .slice(end, next)
            .split(/\r\n|\r|\n/)
            .slice(1, -1)
            .some((line) => line === ''))
      )
        return;
      if (
        !continuesJsx(gap) ||
        !gap.split(/\r\n|\r|\n/).slice(1, -1).length ||
        !/[\r\n]/.test(raw) ||
        /[\\<>{}\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\uFFFD]/.test(
          raw + text.value
        ) ||
        Array.from(raw.matchAll(/&#(?:(\d+)|[xX]([\da-fA-F]+));/g)).some((match) => {
          const code = match[1] ? Number(match[1]) : parseInt(match[2], 16);
          return code < 32 || (code >= 127 && code < 160);
        })
      )
        return;
      // A spaces-only opening line kept MDX1 in JSX text mode. Fold only this
      // proven plain first paragraph; later paragraphs keep Markdown semantics.
      const fold = (value: string) =>
        value
          .split(/\r\n|\r|\n/)
          .map((line) => line.replace(/^ +| +$/g, ''))
          .join(' ');
      const decoded = decodeLegacyJsxText(raw);
      if (decoded === null || fold(decoded) !== fold(text.value)) return;
      node.children = [
        { ...text, value: fold(text.value), position: paragraph.position },
        ...node.children.slice(1),
      ];
    };
    const walk = (
      node: any,
      listDepth = 0,
      quoteDepth = 0,
      jsxParents: any[] = [],
      owner?: any
    ) => {
      imageRichContinuations(node);
      rootContinuations(node);
      restoreLegacyHeadingParagraphs(node, source);
      pairedDivLiteral(node, jsxParents, owner);
      for (const child of node.children || [])
        walk(
          child,
          listDepth + Number(node.type === 'list'),
          quoteDepth + Number(node.type === 'blockquote'),
          ['mdxJsxFlowElement', 'mdxJsxTextElement'].includes(node.type)
            ? [...jsxParents, node]
            : jsxParents,
          node
        );
      legacyCompactList(node, source, listDepth, quoteDepth);
      escapedStarLiteral(node);
      singleNumberedJsxLine(node);
      brListContinuation(node);
      spaceMultilineFirst(node);
      if (['mdxJsxFlowElement', 'mdxJsxTextElement'].includes(node.type))
        unwrapLegacySpaceAnchor(node, source, openingOffset(node));
      if (
        ['mdxJsxFlowElement', 'mdxJsxTextElement'].includes(node.type) &&
        node.name !== 'p' &&
        !node.data?.legacyContinuation &&
        node.children?.[0]?.type === 'paragraph' &&
        plainLine(node.children[0].children) &&
        node.children.every((child: any) => child.type === 'paragraph')
      ) {
        const opening = openingOffset(node);
        const start = node.children[0].position?.start.offset;
        if (opening > 0 && Number.isInteger(start)) {
          const gap = source.slice(opening, start);
          if (continuesJsx(gap)) {
            node.children = [
              ...inlineChildren(node.children[0].children, true),
              ...node.children.slice(1),
            ];
          }
        }
      }
      if (
        !['mdxJsxFlowElement', 'mdxJsxTextElement'].includes(node.type) ||
        !node.children.length ||
        node.children.some(
          (child: any) =>
            child.type !== 'paragraph' &&
            !inlineTypes.has(child.type) &&
            (child.type !== 'mdxJsxFlowElement' || child.name === 'p')
        )
      )
        return;

      const start = node.position?.start.offset;
      const end = node.position?.end.offset;
      const boundaries = node.children.flatMap((child: any) => [
        child.position?.start.offset,
        child.position?.end.offset,
      ]);
      const attributeEnds = (node.attributes || []).map(
        (attribute: any) => attribute.position?.end.offset
      );
      if (![start, end, ...boundaries, ...attributeEnds].every(Number.isInteger)) return;

      // Attribute positions already include quoted values and expressions containing `>`.
      // Newlines inside attributes must not be mistaken for blank lines in the content.
      const afterAttributes = Math.max(start + 1 + (node.name || '').length, ...attributeEnds);
      const openingEnd = source.indexOf('>', afterAttributes) + 1;
      const closingStart = source.lastIndexOf('</', end - 1);
      if (
        !openingEnd ||
        openingEnd > boundaries[0] ||
        closingStart < boundaries[boundaries.length - 1]
      )
        return;

      let previousEnd = openingEnd;
      for (const child of node.children) {
        if (!tightGap(source.slice(previousEnd, child.position.start.offset))) return;
        previousEnd = child.position.end.offset;
      }
      // Legacy JSX ignored whitespace before the closing tag, even on several lines.
      if (!/^[\t \r\n]*$/.test(source.slice(previousEnd, closingStart))) return;

      // Preserve Markdown constructs and original positions without rewriting the input.
      node.children = inlineChildren(
        node.children.flatMap((child: any) =>
          child.type === 'paragraph' ? child.children : [child]
        ),
        true
      );
      tableCellSeparatorBreaks(node);
    };
    walk(tree);
    restoreLegacyNativeListSpaces(tree, source);
    restoreLegacyFlowContainers(tree, source, options.knownComponents);
  };
}
