import { createProcessor } from '@mdx-js/mdx';
import remarkGfm from 'remark-gfm';
import { decodeLegacyJsxText } from './sourceCompatibility.js';

const markdown = createProcessor({ format: 'md' }).use(remarkGfm);

/** MDX1 ended a GFM table before its first physical pipe-free body line. */
export function remarkLegacyTableCaptions() {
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
      const start = node.position?.start.offset,
        end = node.position?.end.offset;
      if (![start, end].every(Number.isInteger) || start < 0 || end <= start || end > source.length)
        return null;
      for (const edge of ['start', 'end'])
        if (
          node.position[edge].line !== point(node.position[edge].offset).line ||
          node.position[edge].column !== point(node.position[edge].offset).column
        )
          return null;
      return source.slice(start, end);
    };
    const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\uFFFD]/;
    const decoded = (raw: string, value: any) => {
      if (typeof value !== 'string' || controls.test(value)) return false;
      for (let index = 0; index < raw.length; index++) {
        if (raw[index] !== '&') continue;
        const reference = /^&(?:[A-Za-z][\dA-Za-z]*|#\d+|#[xX][\da-fA-F]+);/.exec(
          raw.slice(index)
        )?.[0];
        if (!reference || decodeLegacyJsxText(reference) === reference) return false;
        index += reference.length - 1;
      }
      const lines = raw
        .split(/(\r\n|\r|\n)/)
        .map((line, index) => (index % 2 || line === '' ? line : decodeLegacyJsxText(line)));
      return !lines.includes(null) && lines.join('') === value;
    };
    const inline = (node: any): boolean => {
      const raw = rawOf(node);
      if (raw === null || /[\\\x60<>{}\t]/.test(raw) || controls.test(raw)) return false;
      if (node.type === 'text') return !/[*_\[\]]/.test(raw) && decoded(raw, node.value);
      if (node.type === 'link') {
        const link = /^\[([^\[\]\r\n]*)\]\(([^ \t\r\n()]*)(?: +"([^"\r\n]*)")?\)$/.exec(raw);
        if (
          !link ||
          !decoded(link[2], node.url) ||
          (link[3] === undefined ? node.title != null : !decoded(link[3], node.title))
        )
          return false;
      } else if (['emphasis', 'strong'].includes(node.type)) {
        const delimiter =
          node.type === 'strong' ? /^(\*\*|__)/.exec(raw)?.[0] : /^(\*|_)/.exec(raw)?.[0];
        if (
          !delimiter ||
          !raw.endsWith(delimiter) ||
          /[*_]/.test(raw.slice(delimiter.length, -delimiter.length))
        )
          return false;
      } else return false;
      return node.children.length > 0 && node.children.every(inline);
    };
    const split = (table: any): any[] | null => {
      if (table.type !== 'table' || table.position?.start.column !== 1) return null;
      const raw = rawOf(table);
      if (raw === null || /[\\\x60<>{}]/.test(raw) || controls.test(raw)) return null;
      const rows = table.children;
      if (rows.length < 2) return null;
      const lines = raw.split(/\r\n|\r|\n/);
      const separator = lines[1]?.split('|');
      if (!separator || !lines[0].includes('|')) return null;
      if (!separator[0].trim()) separator.shift();
      if (!separator[separator.length - 1].trim()) separator.pop();
      if (
        separator.length !== table.align.length ||
        !separator.every((cell: string) => /^[\t ]*:?-+:?[\t ]*$/.test(cell))
      )
        return null;
      let caption = -1;
      for (let index = 0; index < rows.length; index++) {
        const row = rows[index],
          rowRaw = rawOf(row);
        if (
          row.type !== 'tableRow' ||
          rowRaw === null ||
          /[\r\n]/.test(rowRaw) ||
          row.position.start.column !== 1 ||
          row.position.start.line !== table.position.start.line + index + (index ? 1 : 0) ||
          !row.children.every(
            (cell: any) =>
              cell.type === 'tableCell' && rawOf(cell) !== null && cell.children.every(inline)
          )
        )
          return null;
        if (index && caption === -1 && !rowRaw.includes('|')) caption = index;
      }
      if (caption === -1) return null;
      const start = rows[caption].position.start.offset;
      const suffix = source.slice(start, table.position.end.offset);
      // Keep authored indentation and trailing spaces out of this profile.
      if (suffix.split(/\r\n|\r|\n/).some((line) => !line || /^[\t ]|[\t ]$/.test(line)))
        return null;
      const parsed: any = markdown.parse(suffix);
      if (parsed.children.length !== 1 || parsed.children[0].type !== 'paragraph') return null;
      const paragraph = parsed.children[0];
      const shift = (node: any) => {
        if (node.position)
          node.position = {
            start: point(start + node.position.start.offset),
            end: point(start + node.position.end.offset),
          };
        node.children?.forEach(shift);
      };
      shift(paragraph);
      if (!paragraph.children.length || !paragraph.children.every(inline)) return null;
      const textOf = (node: any): string =>
        node.type === 'text' ? node.value : node.children.map(textOf).join('');
      if (!textOf(paragraph).trim()) return null;
      // Only the newly parsed, source-verified paragraph needs MDX1's soft-line
      // normalization. Its original CRLF/CR offsets and the retained table stay intact.
      const normalize = (node: any) => {
        if (node.type === 'text') {
          const value = node.value.replace(/\r\n|\r/g, '\n');
          if (value !== node.value) node.data = { ...node.data, legacyNormalizedLineEndings: true };
          node.value = value;
        }
        node.children?.forEach(normalize);
      };
      normalize(paragraph);
      let end = start;
      if (source[end - 1] === '\n') end--;
      if (source[end - 1] === '\r') end--;
      const restored = {
        ...table,
        children: rows.slice(0, caption),
        position: { start: { ...table.position.start }, end: point(end) },
      };
      (file.data.legacyTableCaptions ||= new Map()).set(
        restored.position.start.offset,
        paragraph.position.start.offset
      );
      return [restored, paragraph];
    };
    tree.children = tree.children.flatMap((node: any) => split(node) || [node]);
  };
}

/** Remove only the formatter separator introduced by the proven table split. */
export function rehypeLegacyTableCaptionWhitespace() {
  return (tree: any, file: any) => {
    const pairs = file.data.legacyTableCaptions;
    if (!pairs) return;
    tree.children = tree.children.filter((node: any, index: number, children: any[]) => {
      if (node.type !== 'text' || node.position || !/^[\t \r\n]*[\r\n][\t \r\n]*$/.test(node.value))
        return true;
      const before = children[index - 1],
        after = children[index + 1];
      return !(
        before?.type === 'element' &&
        before.tagName === 'table' &&
        after?.type === 'element' &&
        after.tagName === 'p' &&
        Number.isInteger(before.position?.start.offset) &&
        Number.isInteger(after.position?.start.offset) &&
        pairs.has(before.position.start.offset) &&
        pairs.get(before.position?.start.offset) === after.position?.start.offset
      );
    });
  };
}
