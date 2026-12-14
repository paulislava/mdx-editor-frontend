import { createProcessor } from '@mdx-js/mdx';
import { decodeLegacyJsxText } from './sourceCompatibility.js';

const markdown = createProcessor({ format: 'md' });

// Decode only text already recognized as plain text by MDX3. Parsing these
// fragments preserves entities/escapes without interpreting code or expressions.
function plainText(raw: string): string | null {
  const leading = raw.match(/^[\t \r\n]*/)?.[0] || '';
  const trailing = raw.slice(leading.length).match(/[\t \r\n]*$/)?.[0] || '';
  const middle = raw.slice(leading.length, raw.length - trailing.length);
  if (!middle) return raw;
  // Keep a fragment such as `2) = 6` in inline context instead of allowing
  // the standalone Markdown parser to turn it into an ordered list.
  const tree: any = markdown.parse('x' + middle);
  if (
    tree.children.length !== 1 ||
    tree.children[0].type !== 'paragraph' ||
    tree.children[0].children.some((node: any) => node.type !== 'text')
  )
    return null;

  return (
    leading +
    tree.children[0].children
      .map((node: any) => node.value)
      .join('')
      .slice(1) +
    trailing
  );
}

/**
 * The nonpedantic MDX1 attention tokenizer accepted surrounding whitespace.
 * Limit that compatibility to literal single/double markers inside a positioned
 * text node. Existing strong/emphasis, code, expressions and escaped markers
 * remain boundaries; longer marker runs keep their native interpretation.
 */
export function remarkLegacyInlineEmphasis() {
  return (tree: any, file: any) => {
    const source = String(file);
    const point = (offset: number) => {
      const prefix = source.slice(0, offset);
      return {
        line: prefix.split(/\r\n|\r|\n/).length,
        column: offset - Math.max(prefix.lastIndexOf('\n'), prefix.lastIndexOf('\r')),
        offset,
      };
    };
    const position = (start: number, end: number) => ({ start: point(start), end: point(end) });
    const attention = (raw: string, offset: number, completeStrong = false): any[] | null => {
      if (/\*{3}|_{3}/.test(raw) || (raw.match(/[*_]/g) || []).length > 64) return null;
      const nodes: any[] = [];
      let previous = 0;
      let matched = false;
      const text = (start: number, end: number) => {
        if (start === end) return true;
        const value = plainText(raw.slice(start, end));
        if (value === null) return false;
        nodes.push({ type: 'text', value, position: position(offset + start, offset + end) });
        return true;
      };
      for (let start = 0; start < raw.length; start++) {
        if (raw[start] === '\\') {
          start++;
          continue;
        }
        const marker = raw[start];
        if (marker !== '*' && marker !== '_') continue;
        const width = raw[start + 1] === marker ? 2 : 1;
        for (let end = start + width; end < raw.length; end++) {
          if (raw[end] === '\\') {
            end++;
            continue;
          }
          if (raw[end] !== marker) continue;
          // MDX1 tries strong before emphasis and closes a double delimiter
          // only when it is not followed by another marker.
          if (
            (width === 2 && raw[end + 1] !== marker) ||
            raw[end + width] === marker ||
            (width === 1 && raw[end - 1] === marker)
          )
            continue;
          // This is the MDX1 nonpedantic underscore closing-word guard.
          if (width === 1 && marker === '_' && /\w/.test(raw[end + 1] || '')) continue;
          const inside = raw.slice(start + width, end);
          if (!inside.trim()) break;
          const nested = completeStrong ? attention(inside, offset + start + width, true) : null;
          const value = nested ? '' : plainText(inside);
          if (value === null || !text(previous, start)) return null;
          nodes.push({
            type: width === 2 ? 'strong' : 'emphasis',
            children: nested ||
              attention(inside, offset + start + width) || [
                { type: 'text', value, position: position(offset + start + width, offset + end) },
              ],
            position: position(offset + start, offset + end + width),
          });
          previous = end + width;
          start = end + width - 1;
          matched = true;
          break;
        }
      }
      if (!matched || !text(previous, raw.length)) return null;
      return nodes;
    };
    const completeStrongSpans = (node: any) => {
      if (
        node.type !== 'paragraph' ||
        !node.children.some((child: any) => child.type === 'emphasis')
      )
        return;
      const base = node.position?.start.offset,
        finish = node.position?.end.offset;
      if (!Number.isInteger(base) || !Number.isInteger(finish)) return;
      const raw = source.slice(base, finish);
      if ((raw.match(/[*_]/g) || []).length > 64) return;
      const supported = (child: any): boolean =>
        ['text', 'emphasis', 'strong'].includes(child.type) &&
        (!child.children || child.children.every(supported));
      const originalChildren = [...node.children];
      for (let start = 0; start < raw.length - 1; start++) {
        const marker = raw[start];
        if (
          (marker !== '*' && marker !== '_') ||
          raw[start + 1] !== marker ||
          raw[start - 1] === marker ||
          raw[start + 2] === marker
        )
          continue;
        let end = start + 2;
        while (
          end < raw.length - 1 &&
          !(raw[end] === marker && raw[end + 1] === marker && raw[end + 2] !== marker)
        )
          end++;
        if (end >= raw.length - 1) continue;
        const stop = end + 2,
          span = raw.slice(start, stop);
        if (!raw.slice(start + 2, end).trim() || /[\\`]|\*{3}|_{3}/.test(span)) continue;
        const from = base + start,
          to = base + stop;
        const first = node.children.findIndex((child: any) => child.position?.end.offset > from);
        const after = node.children.findIndex((child: any) => child.position?.start.offset >= to);
        if (first < 0) continue;
        const last = after < 0 ? node.children.length - 1 : after - 1;
        const children = node.children.slice(first, last + 1);
        if (!children.some((child: any) => child.type === 'emphasis') || !children.every(supported))
          continue;
        // A delimiter may start in a separate preceding text child and close
        // after this span. Preserve the whole previous legacy paragraph tree.
        if (
          [node.children[first - 1], node.children[last + 1]].some((child: any) => {
            if (child?.type !== 'text') return false;
            const begin = child.position?.start.offset,
              end = child.position?.end.offset;
            return (
              !Number.isInteger(begin) ||
              !Number.isInteger(end) ||
              /[*_\\]/.test(source.slice(begin, end))
            );
          })
        ) {
          node.children = originalChildren;
          return;
        }
        const left = children[0],
          right = children[children.length - 1];
        const leftStart = left.position?.start.offset,
          rightEnd = right.position?.end.offset;
        if (
          !Number.isInteger(leftStart) ||
          !Number.isInteger(rightEnd) ||
          leftStart > from ||
          rightEnd < to ||
          (leftStart < from && left.type !== 'text') ||
          (rightEnd > to && right.type !== 'text')
        )
          continue;
        const prefix = source.slice(leftStart, from),
          suffix = source.slice(to, rightEnd);
        // Delimiter fragments outside the complete span remain native. This
        // excludes the ambiguous partial runs guarded by the text-only pass.
        if (/[*_\\]/.test(prefix + suffix)) continue;
        const before = plainText(prefix),
          tail = plainText(suffix);
        if (
          before === null ||
          tail === null ||
          (left.type === 'text' &&
            plainText(source.slice(leftStart, left.position.end.offset)) !== left.value) ||
          (right.type === 'text' &&
            plainText(source.slice(right.position.start.offset, rightEnd)) !== right.value)
        )
          continue;
        const parsed = attention(span, from, true);
        if (parsed?.length !== 1 || parsed[0].type !== 'strong') continue;
        const replacement: any[] = [];
        if (prefix)
          replacement.push({ type: 'text', value: before, position: position(leftStart, from) });
        replacement.push(parsed[0]);
        if (suffix)
          replacement.push({ type: 'text', value: tail, position: position(to, rightEnd) });
        node.children.splice(first, last - first + 1, ...replacement);
        start = stop - 1;
      }
    };
    const nbspBulletParagraph = (node: any) => {
      if (node.type !== 'paragraph' || node.position?.start.column !== 1) return false;
      const start = node.position?.start.offset,
        end = node.position?.end.offset;
      if (!Number.isInteger(start) || !Number.isInteger(end)) return false;
      const raw = source.slice(start, end),
        lines = raw.split(/\r\n|\r|\n/);
      // Literal NBSP bullets were not Markdown lists in MDX1. Its attention
      // tokenizer paired their single stars across intervening strong titles.
      // Keep all other whitespace, nested/rich content and partial lines at
      // their previous native-attention boundaries.
      if (
        lines.length < 2 ||
        /[\t ](?:\r\n|\r|\n|$)/.test(raw) ||
        !lines.every((line) => {
          const match = /^\*\u00a0\*\*([^*_\\`\r\n]+)\*\*([^*_\\`\r\n]*)$/.exec(line);
          if (!match) return false;
          const title = plainText(match[1]),
            tail = plainText(match[2]);
          return (
            title !== null &&
            Boolean(title.trim()) &&
            tail !== null &&
            Boolean(tail.trim()) &&
            !/[\t\r\n\uFFFD]/.test(title + tail) &&
            !/\s$/.test(tail)
          );
        }) ||
        node.children.filter((child: any) => child.type === 'strong').length !== lines.length ||
        node.children.some(
          (child: any) =>
            child.type !== 'text' &&
            !(child.type === 'strong' && child.children.every((part: any) => part.type === 'text'))
        )
      )
        return false;
      const parsed = attention(raw, start, true);
      if (!parsed?.some((child: any) => child.type === 'emphasis')) return false;
      const normalize = (child: any) => {
        if (child.type === 'text') {
          child.value = child.value.replace(/\r\n|\r/g, '\n');
          child.data = { ...child.data, legacyNormalizedLineEndings: true };
        }
        child.children?.forEach(normalize);
      };
      parsed.forEach(normalize);
      node.children = parsed;
      return true;
    };
    // Prove every double span closes on its own physical line before
    // bypassing the ordinary native-attention adjacency rollback.
    const multilineClosedStrong = (node: any) => {
      if (node.type !== 'paragraph' || node.position?.start?.column !== 1) return false;
      const rawOf = (child: any): string | null => {
        const from = child.position?.start?.offset,
          to = child.position?.end?.offset;
        if (![from, to].every(Number.isInteger) || from < 0 || to <= from || to > source.length)
          return null;
        for (const edge of ['start', 'end']) {
          const expected = point(child.position[edge].offset);
          if (
            expected.line !== child.position[edge].line ||
            expected.column !== child.position[edge].column
          )
            return null;
        }
        return source.slice(from, to);
      };
      const raw = rawOf(node);
      if (raw === null || /\r(?!\n)/.test(raw) || (raw.match(/[*_]/g) || []).length > 64)
        return false;
      const physical = raw.split(/\r?\n/);
      if (physical.length < 2) return false;
      const controls = /[\u0000-\u001f\u007f-\u009f\uFFFD\uFDD0-\uFDEF\uFFFE\uFFFF]/;
      const plain = (fragment: string): string | null => {
        if (/[\\\x60*_~\[\]<>{}]/.test(fragment) || controls.test(fragment)) return null;
        for (let index = 0; index < fragment.length; index++) {
          if (fragment[index] !== '&') continue;
          const reference = /^&(?:[A-Za-z][\dA-Za-z]*|#\d+|#[xX][\da-fA-F]+);/.exec(
            fragment.slice(index)
          )?.[0];
          if (!reference) return null;
          const value = decodeLegacyJsxText(reference);
          if (value === null || value === reference || controls.test(value)) return null;
          index += reference.length - 1;
        }
        const decoded = fragment === '' ? '' : decodeLegacyJsxText(fragment);
        return decoded !== null && !controls.test(decoded) && plainText(fragment) === decoded
          ? decoded
          : null;
      };
      const lines: Array<{
        from: number;
        to: number;
        body: string;
        value: string;
        legacy: boolean;
        native?: any;
      }> = [];
      let offset = node.position.start.offset,
        native = false;
      for (let index = 0; index < physical.length; index++) {
        const line = physical[index],
          pair = /^([^*_]*)(\*\*|__)([^*_]+)\2([^*_]*)$/.exec(line);
        if (!pair || /^[\t ]|[\t ]$/.test(line) || /^(?:\d+[.)] |>|#{1,6} )/.test(line))
          return false;
        const [prefix, body, tail] = [pair[1], pair[3], pair[4]];
        const value = plain(body);
        if (plain(prefix) === null || value === null || !value.trim() || plain(tail) === null)
          return false;
        const legacy = /^ | $/.test(body);
        if (legacy && native) return false;
        if (!legacy) native = true;
        const from = offset + prefix.length,
          to = from + body.length + 4;
        lines.push({ from, to, body, value, legacy });
        offset +=
          line.length +
          (source.slice(offset + line.length, offset + line.length + 2) === '\r\n' ? 2 : 1);
      }
      if (!lines[0].legacy || !native) return false;
      let cursor = node.position.start.offset;
      for (const child of node.children) {
        const childRaw = rawOf(child);
        if (childRaw === null || child.position.start.offset !== cursor) return false;
        if (child.type === 'text') {
          if (plainText(childRaw) !== child.value) return false;
        } else {
          const line = lines.find(
            (line) =>
              !line.legacy &&
              line.from === child.position.start.offset &&
              line.to === child.position.end.offset
          );
          const content = child.children?.[0];
          if (
            child.type !== 'strong' ||
            !line ||
            child.children.length !== 1 ||
            content?.type !== 'text' ||
            rawOf(content) !== line.body ||
            content.position.start.offset !== line.from + 2 ||
            content.position.end.offset !== line.to - 2 ||
            content.value !== line.value
          )
            return false;
          line.native = child;
        }
        cursor = child.position.end.offset;
      }
      if (cursor !== node.position.end.offset || lines.some((line) => !line.legacy && !line.native))
        return false;
      if (
        lines.some(
          (line) =>
            line.legacy &&
            !node.children.some(
              (child: any) =>
                child.type === 'text' &&
                child.position.start.offset <= line.from &&
                child.position.end.offset >= line.to
            )
        )
      )
        return false;
      const replacement: any[] = [];
      const text = (from: number, to: number) => {
        if (from === to) return true;
        const value = plainText(source.slice(from, to));
        if (value === null) return false;
        const normalized = value.replace(/\r\n/g, '\n');
        replacement.push({
          type: 'text',
          value: normalized,
          position: position(from, to),
          ...(normalized !== value ? { data: { legacyNormalizedLineEndings: true } } : {}),
        });
        return true;
      };
      cursor = node.position.start.offset;
      for (const line of lines) {
        if (!text(cursor, line.from)) return false;
        if (line.legacy) {
          const parsed = attention(source.slice(line.from, line.to), line.from);
          if (parsed?.length !== 1 || parsed[0].type !== 'strong') return false;
          replacement.push(parsed[0]);
        } else replacement.push(line.native);
        cursor = line.to;
      }
      if (!text(cursor, node.position.end.offset)) return false;
      node.children = replacement;
      return true;
    };
    const nbspDashMixedStrong = (node: any) => {
      if (node.type !== 'paragraph' || node.position?.start?.column !== 1) return false;
      const rawOf = (part: any): string | null => {
        const from = part.position?.start?.offset,
          to = part.position?.end?.offset;
        if (![from, to].every(Number.isInteger) || from < 0 || to <= from || to > source.length)
          return null;
        return ['start', 'end'].every((edge) => {
          const expected = point(part.position[edge].offset);
          return (
            expected.line === part.position[edge].line &&
            expected.column === part.position[edge].column
          );
        })
          ? source.slice(from, to)
          : null;
      };
      const raw = rawOf(node);
      if (raw === null || /\r(?!\n)/.test(raw)) return false;
      const lines = raw.split(/\r?\n/),
        native = node.children.filter((child: any) => child.type === 'strong');
      if (
        lines.length < 2 ||
        native.length !== lines.length - 1 ||
        !lines.every((line) => /^—\u00a0\*\*[^*_\\`\r\n]+\*\*[^*\r\n]+$/.test(line))
      )
        return false;
      let at = node.position.start.offset;
      for (let index = 0; index < lines.length - 1; index++) {
        const line = lines[index],
          title = /^—\u00a0\*\*([^*]+)\*\*/.exec(line)![1];
        const strong = native[index],
          text = strong.children?.[0];
        if (
          title.trim() !== title ||
          !title ||
          rawOf(strong) !== `**${title}**` ||
          strong.position.start.offset !== at + 2 ||
          strong.children.length !== 1 ||
          text?.type !== 'text' ||
          rawOf(text) !== title ||
          plainText(title) !== text.value ||
          text.position.start.offset !== at + 4 ||
          text.position.end.offset !== at + 4 + title.length
        )
          return false;
        at +=
          line.length + (source.slice(at + line.length, at + line.length + 2) === '\r\n' ? 2 : 1);
      }
      const last = /^—\u00a0\*\*([^*_\\`\r\n]+ )\*\*([^*\r\n]*)$/.exec(lines[lines.length - 1]);
      if (!last || !last[1].trim() || /^\s/.test(last[1])) return false;
      const from = at + 2,
        to = from + last[1].length + 4;
      const positioned = (part: any): boolean =>
        rawOf(part) !== null && (part.children || []).every(positioned);
      if (
        !node.children.every(positioned) ||
        node.children.some(
          (child: any) => child.type === 'text' && plainText(rawOf(child)!) !== child.value
        )
      )
        return false;
      const index = node.children.findIndex(
        (child: any) =>
          child.type === 'text' &&
          child.position.start.offset <= from &&
          child.position.end.offset >= to
      );
      if (index < 0) return false;
      const original = node.children[index],
        whole = rawOf(original)!;
      if (
        plainText(whole) !== original.value ||
        /[\\`<>{}\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\uFFFD]/.test(whole)
      )
        return false;
      const parsed = attention(source.slice(from, to), from);
      if (parsed?.length !== 1 || parsed[0].type !== 'strong') return false;
      const parts: any[] = [];
      for (const [start, end, strong] of [
        [original.position.start.offset, from, false],
        [from, to, true],
        [to, original.position.end.offset, false],
      ] as const) {
        if (start === end) continue;
        if (strong) parts.push(parsed[0]);
        else {
          const value = plainText(source.slice(start, end));
          if (value === null) return false;
          parts.push({ type: 'text', value, position: position(start, end) });
        }
      }
      node.children.splice(index, 1, ...parts);
      for (const child of node.children)
        if (child.type === 'text' && child.value.includes('\r\n')) {
          child.value = child.value.replace(/\r\n/g, '\n');
          child.data = { ...child.data, legacyNormalizedLineEndings: true };
        }
      return true;
    };
    const nestedStrongLine = (node: any) => {
      if (
        node.type !== 'paragraph' ||
        node.position?.start?.column !== 1 ||
        node.children.length !== 4
      )
        return false;
      const rawOf = (part: any): string | null => {
        const from = part.position?.start?.offset,
          to = part.position?.end?.offset;
        if (![from, to].every(Number.isInteger) || from < 0 || to <= from || to > source.length)
          return null;
        return ['start', 'end'].every((edge) => {
          const expected = point(part.position[edge].offset);
          return (
            expected.line === part.position[edge].line &&
            expected.column === part.position[edge].column
          );
        })
          ? source.slice(from, to)
          : null;
      };
      const raw = rawOf(node),
        lines = raw?.split(/\r\n|\r|\n/);
      if (!lines || lines.length !== 2 || /\r(?!\n)/.test(raw!)) return false;
      const label = /^\*\* \*([^*_\\`<>{}&\r\n]+)\* \*\* ?$/.exec(lines[0]);
      const body = /^\*([^*_\\`<>{}\[\]\r\n]+)\*$/.exec(lines[1]);
      if (!label || !body || !label[1].trim() || !body[1].trim()) return false;
      const [prefix, title, gap, prompt] = node.children;
      const base = node.position.start.offset;
      const newline =
        source.slice(base + lines[0].length, base + lines[0].length + 2) === '\r\n' ? '\r\n' : '\n';
      const promptStart = base + lines[0].length + newline.length;
      const strongEnd = base + lines[0].length - Number(lines[0].endsWith(' '));
      const emphasis = (part: any, value: string, from: number) => {
        const text = part.children?.[0];
        return (
          part.type === 'emphasis' &&
          part.children.length === 1 &&
          text?.type === 'text' &&
          rawOf(part) === `*${value}*` &&
          part.position.start.offset === from &&
          rawOf(text) === value &&
          text.position.start.offset === from + 1 &&
          text.position.end.offset === from + value.length + 1 &&
          plainText(value) === text.value
        );
      };
      if (
        prefix.type !== 'text' ||
        rawOf(prefix) !== '** ' ||
        prefix.value !== '** ' ||
        prefix.position.start.offset !== base ||
        !emphasis(title, label[1], base + 3) ||
        gap.type !== 'text' ||
        rawOf(gap) !== source.slice(title.position.end.offset, promptStart) ||
        gap.position.start.offset !== title.position.end.offset ||
        gap.position.end.offset !== promptStart ||
        gap.value !== ' **' + newline ||
        !emphasis(prompt, body[1], promptStart) ||
        prompt.position.end.offset !== node.position.end.offset
      )
        return false;
      // Reuse both native Emphasis subtrees. Only the source-proven outer pair
      // gains Strong; its authored trailing line space follows MDX1 folding.
      node.children = [
        {
          type: 'strong',
          position: position(base, strongEnd),
          children: [
            { type: 'text', value: ' ', position: position(base + 2, base + 3) },
            title,
            {
              type: 'text',
              value: ' ',
              position: position(title.position.end.offset, strongEnd - 2),
            },
          ],
        },
        { type: 'text', value: '\n', position: position(strongEnd, promptStart) },
        prompt,
      ];
      return true;
    };
    const isolatedAdjacentPair = (paragraph: any, index: number) => {
      if (paragraph.type !== 'paragraph') return false;
      const child = paragraph.children[index],
        start = child.position?.start.offset,
        end = child.position?.end.offset;
      if (![start, end].every(Number.isInteger)) return false;
      const clean = (raw: string, value: string) =>
        !/[\\`<>{}\u0000-\u001f\u007f-\u009f\uFFFD]/.test(raw + value) &&
        !Array.from(raw.matchAll(/&#(?:(\d+)|[xX]([\da-fA-F]+));/g)).some((match) => {
          const code = match[1] ? Number(match[1]) : parseInt(match[2], 16);
          return code < 32 || (code >= 127 && code < 160);
        });
      const raw = source.slice(start, end),
        pair = /^([^*_]*)(\*\*|__|[*_])([^*_]+)\2([^*_]*)$/.exec(raw);
      if (
        !pair ||
        !pair[3].trim() ||
        (pair[2] === '_' && /^\w/.test(pair[4])) ||
        !clean(raw, child.value)
      )
        return false;
      if (
        pair[2].length === 2 &&
        [pair[1], pair[3], pair[4]].some((fragment: string) => {
          if (!fragment.includes('&')) return false;
          const decoded = plainText(fragment);
          return decoded === null || !decoded.trim();
        })
      )
        return false;
      if (
        pair[2].length === 2 &&
        paragraph.children.some((sibling: any, siblingIndex: number) => {
          if (sibling === child) return false;
          if (['strong', 'emphasis'].includes(sibling.type))
            return siblingIndex !== index - 1 && siblingIndex !== index + 1;
          if (sibling.type !== 'text') return false;
          const from = sibling.position?.start.offset,
            to = sibling.position?.end.offset;
          if (![from, to].every(Number.isInteger)) return true;
          const fragment = source.slice(from, to);
          return /[*_]/.test(fragment) || !clean(fragment, sibling.value);
        })
      )
        return false;
      const boundary = (sibling: any, before: boolean) => {
        if (!['strong', 'emphasis'].includes(sibling?.type)) return true;
        const text = sibling.children?.[0],
          from = sibling.position?.start.offset,
          to = sibling.position?.end.offset,
          contentStart = text?.position?.start.offset,
          contentEnd = text?.position?.end.offset;
        if (
          sibling.children.length !== 1 ||
          text?.type !== 'text' ||
          ![from, to, contentStart, contentEnd].every(Number.isInteger)
        )
          return false;
        const width = sibling.type === 'strong' ? 2 : 1,
          marker = source.slice(from, from + width);
        const body = source.slice(contentStart, contentEnd);
        if (
          !(width === 2 ? ['**', '__'] : ['*', '_']).includes(marker) ||
          source.slice(to - width, to) !== marker ||
          contentStart !== from + width ||
          contentEnd !== to - width ||
          /[*_]/.test(body) ||
          !clean(body, text.value) ||
          plainText(body) !== text.value
        )
          return false;
        // A double pair can follow punctuation in its marker-free prefix.
        // Require a space before its opener; single pairs keep their original
        // whitespace-edge proof at the native attention boundary.
        return before
          ? to <= start &&
              (pair[2].length === 2 ? / $/.test(pair[1]) : /^ /.test(raw)) &&
              /^ *$/.test(source.slice(to, start))
          : from >= end && / $/.test(raw) && /^ *$/.test(source.slice(end, from));
      };
      return (
        boundary(paragraph.children[index - 1], true) &&
        boundary(paragraph.children[index + 1], false)
      );
    };
    const walk = (node: any, parent?: any) => {
      const formula = node.type === 'strong' && node.children?.length === 1 && node.children[0];
      const from = formula?.position?.start.offset;
      const to = formula?.position?.end.offset;
      if (
        formula?.type === 'text' &&
        /^[А-ЯЁ]+_[А-ЯЁ]=[А-ЯЁа-яё]+_[А-ЯЁ]\+[А-ЯЁа-яё]+_[А-ЯЁ]$/.test(formula.value) &&
        Number.isInteger(from) &&
        Number.isInteger(to) &&
        source.slice(from, to) === formula.value
      ) {
        const parsed = attention(formula.value, from);
        if (parsed) node.children = parsed;
        return;
      }
      if (
        ['mdxJsxFlowElement', 'mdxJsxTextElement', 'emphasis', 'strong'].includes(node.type) ||
        (node.type === 'link' && source[node.position?.start.offset] !== '[')
      )
        return;
      if (!node.children) return;
      if (parent?.type === 'root' && nbspBulletParagraph(node)) return;
      if (parent?.type === 'root' && multilineClosedStrong(node)) return;
      if (parent?.type === 'root' && nbspDashMixedStrong(node)) return;
      if (parent?.type === 'root' && nestedStrongLine(node)) return;
      completeStrongSpans(node);
      node.children = node.children.flatMap((child: any, index: number) => {
        if (child.type === 'text') {
          // A literal fragment next to native attention can contain part of its
          // delimiter run. Do not combine two different parser boundaries.
          if (
            [node.children[index - 1], node.children[index + 1]].some(
              (sibling: any) => sibling?.type === 'emphasis' || sibling?.type === 'strong'
            ) &&
            !isolatedAdjacentPair(node, index)
          )
            return [child];
          const start = child.position?.start.offset;
          const end = child.position?.end.offset;
          if (Number.isInteger(start) && Number.isInteger(end) && /[*_]/.test(child.value)) {
            const raw = source.slice(start, end);
            if (plainText(raw) === child.value) return attention(raw, start) || [child];
          }
        }
        walk(child, node);
        return [child];
      });
    };
    walk(tree);
  };
}
