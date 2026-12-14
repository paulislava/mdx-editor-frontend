import { createProcessor } from '@mdx-js/mdx';
import remarkGfm from 'remark-gfm';
import { decodeLegacyJsxText } from './sourceCompatibility.js';

const markdown = createProcessor({ format: 'md' }).use(remarkGfm);

/** Join MDX1's underindented continuation only between consecutive root dot lists. */
export function remarkLegacyMixedLooseLists() {
  return (tree: any, file: any) => {
    const source = String(file);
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
        const expected = point(node.position[edge].offset);
        if (
          expected.line !== node.position[edge].line ||
          expected.column !== node.position[edge].column
        )
          return null;
      }
      return source.slice(start, end);
    };
    const controls =
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\uFFFD\uFDD0-\uFDEF\uFFFE\uFFFF]/;
    const decoded = (raw: string, value: any) => {
      if (typeof value !== 'string' || controls.test(value)) return false;
      for (let index = 0; index < raw.length; index++) {
        if (raw[index] !== '&') continue;
        const reference = /^&(?:[A-Za-z][\dA-Za-z]*|#\d+|#[xX][\da-fA-F]+);/.exec(
          raw.slice(index)
        )?.[0];
        const literal = reference && decodeLegacyJsxText(reference);
        if (
          !reference ||
          typeof literal !== 'string' ||
          literal === reference ||
          controls.test(literal)
        )
          return false;
        index += reference.length - 1;
      }
      return raw === '' ? value === '' : decodeLegacyJsxText(raw) === value;
    };
    const textValue = (raw: string): string | null => {
      const parsed: any = markdown.parse('x' + raw + 'x');
      const paragraph = parsed.children[0];
      if (
        parsed.children.length !== 1 ||
        paragraph.type !== 'paragraph' ||
        paragraph.children.some((child: any) => child.type !== 'text')
      )
        return null;
      return paragraph.children
        .map((child: any) => child.value)
        .join('')
        .slice(1, -1);
    };
    const inlineImage = (node: any) => {
      const raw = rawOf(node);
      if (
        node.type !== 'mdxJsxTextElement' ||
        node.name !== 'img' ||
        node.children?.length !== 0 ||
        raw === null ||
        !raw.startsWith('<img') ||
        !raw.endsWith('/>') ||
        /[\\\r\n\t]/.test(raw) ||
        controls.test(raw)
      )
        return false;
      const names = new Set<string>();
      let cursor = node.position.start.offset + 4;
      for (const attribute of node.attributes) {
        const declared = rawOf(attribute);
        if (
          attribute.type !== 'mdxJsxAttribute' ||
          !['src', 'alt', 'width', 'height', 'title'].includes(attribute.name) ||
          names.has(attribute.name) ||
          typeof attribute.value !== 'string' ||
          declared === null ||
          !/^ +$/.test(source.slice(cursor, attribute.position.start.offset))
        )
          return false;
        const literal = /^([A-Za-z]+) *= *(["'])([\s\S]*)\2$/.exec(declared);
        if (
          !literal ||
          literal[1] !== attribute.name ||
          !decoded(literal[3], attribute.value) ||
          (['width', 'height'].includes(attribute.name) && !/^[0-9]+$/.test(attribute.value))
        )
          return false;
        names.add(attribute.name);
        cursor = attribute.position.end.offset;
      }
      return /^ *\/>$/.test(source.slice(cursor, node.position.end.offset));
    };
    const inline = (node: any, images = false): boolean => {
      if (node?.type === 'mdxJsxTextElement') return images && inlineImage(node);
      const raw = rawOf(node);
      if (raw === null || /[\\\x60<>{}\t]/.test(raw) || controls.test(raw)) return false;
      if (node.type === 'break') return /^ {2}(?:\r\n|\r|\n)$/.test(raw);
      if (node.type === 'text') {
        if (/[*_\[\]~]/.test(raw) || controls.test(node.value)) return false;
        for (const line of raw.split(/\r\n|\r|\n/)) {
          const parsed = textValue(line);
          if (parsed === null || !decoded(line, parsed)) return false;
        }
        let value = textValue(raw);
        if (node.data?.legacyNormalizedLineEndings && value !== null)
          value = value.replace(/\r\n|\r/g, '\n');
        return value === node.value;
      }
      if (node.type === 'link') {
        const link = /^\[([^\[\]\r\n]*)\]\(([^ \t\r\n()]*)(?: +"([^"\r\n]*)")?\)$/.exec(raw);
        if (
          !link ||
          !decoded(link[2], node.url) ||
          (link[3] === undefined ? node.title != null : !decoded(link[3], node.title))
        )
          return false;
      } else if (['strong', 'emphasis'].includes(node.type)) {
        const delimiter =
          node.type === 'strong' ? /^(\*\*|__)/.exec(raw)?.[0] : /^(\*|_)/.exec(raw)?.[0];
        if (
          !delimiter ||
          !raw.endsWith(delimiter) ||
          /[*_]/.test(raw.slice(delimiter.length, -delimiter.length)) ||
          /^\s|\s$/.test(raw.slice(delimiter.length, -delimiter.length))
        )
          return false;
      } else return false;
      return node.children.length > 0 && node.children.every((child: any) => inline(child, images));
    };
    const paragraph = (node: any, continuation = false, images = false) => {
      const raw = rawOf(node);
      if (
        node?.type !== 'paragraph' ||
        raw === null ||
        !node.children.length ||
        !node.children.every((child: any) => inline(child, images)) ||
        !raw.trim()
      )
        return false;
      if (continuation && /[\r\n]/.test(raw)) return false;
      if (
        raw
          .split(/\r\n|\r|\n/)
          .slice(1)
          .some((line) => !/^ {2}\S/.test(line))
      )
        return false;
      const last = node.children[node.children.length - 1];
      if (!/^ {0,2}$/.test(source.slice(last.position.end.offset, node.position.end.offset)))
        return false;
      // Do not accept removed comments or other unrepresented source between inline nodes.
      let cursor = node.position.start.offset;
      let previous;
      for (const child of node.children) {
        if (
          child.position.start.offset !== cursor &&
          !(
            previous?.type === 'break' &&
            source.slice(cursor, child.position.start.offset) === '  ' &&
            child.position.start.column === 3
          )
        )
          return false;
        previous = child;
        cursor = child.position.end.offset;
      }
      return true;
    };
    const gap = (before: any, after: any) =>
      rawOf(before) !== null &&
      rawOf(after) !== null &&
      /^[ \r\n]+$/.test(source.slice(before.position.end.offset, after.position.start.offset));
    const blank = (before: any, after: any) =>
      gap(before, after) &&
      /\n *\n/.test(
        source
          .slice(before.position.end.offset, after.position.start.offset)
          .replace(/\r\n|\r/g, '\n')
      );
    const trueBlank = (before: any, after: any) =>
      gap(before, after) &&
      source
        .slice(before.position.end.offset, after.position.start.offset)
        .replace(/\r\n|\r/g, '\n')
        .includes('\n\n');
    const rootIndent = (node: any, widths: number[]) =>
      node?.type === 'paragraph' &&
      widths.includes(node.position?.start?.column - 1) &&
      source.slice(starts[node.position.start.line - 1], node.position.start.offset) ===
        ' '.repeat(node.position.start.column - 1);
    const clone = (node: any): any => {
      const copy = {
        ...node,
        ...(node.position
          ? { position: { start: { ...node.position.start }, end: { ...node.position.end } } }
          : {}),
      };
      if (node.children) copy.children = node.children.map(clone);
      if (node.type === 'text') {
        copy.value = node.value.replace(/\r\n|\r/g, '\n');
        if (copy.value !== node.value)
          copy.data = { ...node.data, legacyNormalizedLineEndings: true };
      }
      if (node.type === 'paragraph') {
        const last = copy.children[copy.children.length - 1];
        const trailing = source.slice(last.position.end.offset, copy.position.end.offset);
        if (trailing) {
          if (last.type === 'text') {
            last.value += trailing;
            last.position.end = { ...copy.position.end };
          } else
            copy.children.push({
              type: 'text',
              value: trailing,
              position: { start: { ...last.position.end }, end: { ...copy.position.end } },
            });
        }
      }
      return copy;
    };
    const listItems = (node: any, expected?: number): any[] | null => {
      if (
        node?.type !== 'list' ||
        !node.ordered ||
        node.position?.start?.column !== 1 ||
        rawOf(node) === null ||
        !node.children.length
      )
        return null;
      let number = expected ?? node.start;
      const result = [];
      for (const item of node.children) {
        const raw = rawOf(item),
          first = item.children?.[0];
        const marker = raw && /^([1-9]\d*)\. (?=\S)/.exec(raw);
        if (
          !marker ||
          !Number.isSafeInteger(number) ||
          Number(marker[1]) !== number ||
          item.position.start.column !== 1 ||
          item.type !== 'listItem' ||
          item.checked != null ||
          item.children.length !== 1 ||
          !paragraph(first, false, true) ||
          first.position.start.offset !== item.position.start.offset + marker[0].length
        )
          return null;
        if (result.length && !gap(node.children[result.length - 1], item)) return null;
        result.push(clone(item));
        number++;
      }
      return result;
    };
    const leaf = (node: any) => node?.type === 'mdxJsxFlowElement' && node.children?.length === 0;
    const outsideImage = (node: any) => {
      const raw = rawOf(node);
      return (
        node?.name === 'Image' &&
        leaf(node) &&
        node.position?.start?.column === 1 &&
        raw !== null &&
        /\/>$/.test(raw) &&
        !/[\\\r\n\t]/.test(raw) &&
        !controls.test(raw) &&
        node.attributes.every((attribute: any) => {
          const declared = rawOf(attribute);
          if (attribute.type !== 'mdxJsxAttribute' || declared === null) return false;
          if (attribute.value === null) return declared === attribute.name;
          if (typeof attribute.value === 'string') {
            const literal = /^[^=\s]+ *= *(["'])([\s\S]*)\1$/.exec(declared);
            return literal && decoded(literal[2], attribute.value);
          }
          const body = attribute.value?.data?.estree?.body,
            expression = body?.[0]?.expression;
          const numeric = /^[A-Za-z][\w:-]* *= *\{([0-9]+)\}$/.exec(declared);
          return (
            numeric &&
            body?.length === 1 &&
            expression?.type === 'Literal' &&
            Number(numeric[1]) === expression.value &&
            Number.isSafeInteger(expression.value)
          );
        })
      );
    };
    const context = (node: any) => {
      if (!node) return true;
      const raw = rawOf(node);
      if (raw === null || node.position.start.column !== 1) return false;
      if (node.type === 'paragraph')
        return (
          paragraph(node, true) &&
          node.position.end.offset === node.children[node.children.length - 1].position.end.offset
        );
      if (node.type === 'heading')
        return node.children.length > 0 && node.children.every((child: any) => inline(child));
      if (node.type === 'mdxJsxFlowElement' && !leaf(node))
        return (
          !/[\\&\r\n\t]/.test(raw) &&
          !controls.test(raw) &&
          node.attributes.every((attribute: any) => {
            const declared = rawOf(attribute);
            if (attribute.type !== 'mdxJsxAttribute' || declared === null) return false;
            if (attribute.value === null) return declared === attribute.name;
            const literal = /^[^=\s]+ *= *(["'])([\s\S]*)\1$/.exec(declared);
            return (
              typeof attribute.value === 'string' && literal && decoded(literal[2], attribute.value)
            );
          }) &&
          node.children.every((child: any) => child.type === 'text' && inline(child))
        );
      return false;
    };
    const nodes = tree.children;
    const output = [];
    for (let index = 0; index < nodes.length; index++) {
      const first = nodes[index];
      // An unsupported earlier bridge owns the whole chain; never join its suffix alone.
      let previous = index - 1;
      while (previous >= 0 && rootIndent(nodes[previous], [1, 2])) previous--;
      if (previous !== index - 1 && nodes[previous]?.type === 'list') {
        output.push(first);
        continue;
      }
      const items = listItems(first);
      if (!items || !rootIndent(nodes[index + 1], [2]) || nodes[index + 2]?.type !== 'list') {
        output.push(first);
        continue;
      }
      let end = index,
        current = first,
        joined = false,
        invalid = false,
        tails = 0,
        tailColumn: number | undefined;
      while (rootIndent(nodes[end + 1], [2]) && nodes[end + 2]?.type === 'list') {
        const continuation = nodes[end + 1],
          next = nodes[end + 2];
        const sequential =
          next.start === current.start + current.children.length && blank(continuation, next);
        const tightRestart =
          next.start === 1 &&
          gap(continuation, next) &&
          /^(?:\r\n|\n)$/.test(
            source.slice(continuation.position.end.offset, next.position.start.offset)
          );
        const nextItems = sequential || tightRestart ? listItems(next, next.start) : null;
        if (!nextItems || !paragraph(continuation, true, true) || !gap(current, continuation)) {
          invalid = true;
          break;
        }
        const last = items[items.length - 1];
        last.children.push(clone(continuation));
        last.spread = true;
        last.position.end = { ...continuation.position.end };
        items.push(...nextItems);
        current = next;
        end += 2;
        joined = true;
      }
      while (!invalid && rootIndent(nodes[end + 1], [1, 2])) {
        const continuation = nodes[end + 1];
        if (
          (tailColumn !== undefined && tailColumn !== continuation.position.start.column) ||
          !paragraph(continuation, true, true) ||
          !blank(current, continuation)
        ) {
          invalid = true;
          break;
        }
        const last = items[items.length - 1];
        last.children.push(clone(continuation));
        last.spread = true;
        last.position.end = { ...continuation.position.end };
        tailColumn = continuation.position.start.column;
        current = continuation;
        end++;
        tails++;
      }
      const before = nodes[index - 1],
        after = nodes[end + 1];
      if (after?.type === 'list') invalid = true;
      if (before && (!context(before) || !trueBlank(before, first))) invalid = true;
      if (
        after &&
        !(context(after) && trueBlank(current, after)) &&
        !(tails && outsideImage(after) && trueBlank(current, after))
      )
        invalid = true;
      if (invalid || !joined) {
        output.push(first);
        continue;
      }
      const restored = {
        ...first,
        spread: true,
        children: items,
        position: { start: { ...first.position.start }, end: { ...current.position.end } },
      };
      (file.data.legacyMixedLooseListContinuations ||= new Set()).add(
        restored.position.start.offset
      );
      output.push(restored);
      index = end;
    }
    tree.children = output;
  };
}
