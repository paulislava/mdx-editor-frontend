import { createProcessor } from '@mdx-js/mdx';
import { decodeLegacyJsxText } from './sourceCompatibility.js';

const markdown = createProcessor({ format: 'md' });

function decodeText(raw: string, literalLines = false): string | null {
  if (literalLines) {
    const lines = raw.split(/\r\n|\r|\n/).map((line) => decodeText(line));
    return lines.some((line) => line === null) ? null : lines.join('\n');
  }
  // Sentinels preserve leading/trailing whitespace and keep text in inline context.
  const tree: any = markdown.parse('x' + raw + 'x');
  const paragraph = tree.children[0];
  if (
    tree.children.length !== 1 ||
    paragraph.type !== 'paragraph' ||
    paragraph.children.some((child: any) => child.type !== 'text')
  )
    return null;
  return paragraph.children
    .map((child: any) => child.value)
    .join('')
    .slice(1, -1);
}

/** MDX1 emitted each decoded Markdown entity as a separate React text child. */
export function remarkLegacyEntityBoundaries() {
  return (tree: any, file: any) => {
    const source = String(file);
    const lineStarts = [0];
    for (const match of source.matchAll(/\r\n|\r|\n/g))
      lineStarts.push(match.index! + match[0].length);
    const point = (offset: number) => {
      let low = 0,
        high = lineStarts.length;
      while (low + 1 < high) {
        const middle = (low + high) >> 1;
        if (lineStarts[middle] <= offset) low = middle;
        else high = middle;
      }
      return { line: low + 1, column: offset - lineStarts[low] + 1, offset };
    };
    const position = (start: number, end: number) => ({ start: point(start), end: point(end) });
    const entities = new Map<string, string | null>();
    const escapedReferences = (node: any, raw: string) => {
      // MDX1 did not consume the slash before an ampersand reference. Prove a
      // complete plain-text profile before changing either values or boundaries.
      if (
        /[`*_<>{}\u0000-\u001f\u007f-\u009f\uFFFD]/.test(raw + node.value) ||
        decodeText(raw) !== node.value
      )
        return false;
      let escaped = false;
      for (let index = 0; index < raw.length; index++) {
        if (raw[index] === '\\') {
          if (raw[index + 1] !== '&') return false;
          escaped = true;
        }
        if (raw[index] !== '&') continue;
        const reference = /^&(?:#[xX][\da-fA-F]{1,6}|#\d{1,7}|[A-Za-z][\dA-Za-z]{1,31});/.exec(
          raw.slice(index)
        )?.[0];
        if (!reference) return false;
        let value = entities.get(reference);
        if (value === undefined) {
          value = decodeText(reference);
          if (entities.size < 256) entities.set(reference, value);
        }
        if (
          value === null ||
          value === reference ||
          /[\u0000-\u001f\u007f-\u009f\uFFFD]/.test(value) ||
          decodeLegacyJsxText(reference) !== value
        )
          return false;
        index += reference.length - 1;
      }
      return escaped;
    };
    // A non-ASCII character terminates the reference name; unknown ASCII
    // continuations such as &nbspword keep their previous interpretation.
    const nbspAt = (raw: string, index: number) =>
      raw.startsWith('&nbsp', index) && !/[A-Za-z0-9;]/.test(raw[index + 5] || '');
    const semicolonlessNbsp = (node: any, raw: string) => {
      if (
        /[\\`*_<>{}\u0000-\u001f\u007f-\u009f\uFFFD]/.test(raw + node.value) ||
        decodeText(raw) !== node.value
      )
        return false;
      let matched = false,
        visible = false,
        previous = 0;
      for (let index = 0; index < raw.length; index++) {
        if (raw[index] !== '&') continue;
        const complete = /^&(?:#[xX][\da-fA-F]{1,6}|#\d{1,7}|[A-Za-z][\dA-Za-z]{1,31});/.exec(
          raw.slice(index)
        )?.[0];
        const reference = complete || (nbspAt(raw, index) ? '&nbsp' : null);
        if (!reference) return false;
        const canonical = complete || '&nbsp;';
        let value = entities.get(canonical);
        if (value === undefined) {
          value = decodeText(canonical);
          if (entities.size < 256) entities.set(canonical, value);
        }
        if (
          value === null ||
          value === canonical ||
          /[\u0000-\u001f\u007f-\u009f\uFFFD]/.test(value) ||
          decodeLegacyJsxText(canonical) !== value
        )
          return false;
        if (raw.slice(previous, index).trim() || value.trim()) visible = true;
        if (!complete) matched = true;
        previous = index + reference.length;
        index += reference.length - 1;
      }
      return matched && (visible || Boolean(raw.slice(previous).trim()));
    };
    const split = (node: any, plainParagraph = false) => {
      const start = node.position?.start.offset,
        end = node.position?.end.offset;
      if (!Number.isInteger(start) || !Number.isInteger(end)) return [node];
      const raw = source.slice(start, end);
      const literalLines = Boolean(node.data?.legacyLiteralListContinuation);
      if (!raw.includes('&') || !node.value.trim()) return [node];
      const escaped = raw.includes('\\');
      if (escaped && (!plainParagraph || !escapedReferences(node, raw))) return [node];
      const nbsp =
        !escaped &&
        plainParagraph &&
        /&nbsp(?![A-Za-z0-9;])/.test(raw) &&
        semicolonlessNbsp(node, raw);
      const parts: any[] = [];
      let previous = 0;
      const text = (from: number, to: number) => {
        if (from === to) return true;
        let value = decodeText(raw.slice(from, to), literalLines);
        if (value === null) return false;
        if (node.data?.legacyNormalizedLineEndings) value = value.replace(/\r\n|\r/g, '\n');
        parts.push({ type: 'text', value, position: position(start + from, start + to) });
        return true;
      };
      for (let index = 0; index < raw.length; index++) {
        if (raw[index] !== '&') continue;
        // Only complete references decoded by the native parser are eligible.
        const complete = /^&(?:#[xX][\da-fA-F]{1,6}|#\d{1,7}|[A-Za-z][\dA-Za-z]{1,31});/.exec(
          raw.slice(index)
        )?.[0];
        const entity = complete || (nbsp && nbspAt(raw, index) ? '&nbsp' : null);
        if (!entity) continue;
        const canonical = complete || '&nbsp;';
        let value = entities.get(canonical);
        if (value === undefined) {
          value = decodeText(canonical);
          if (entities.size < 256) entities.set(canonical, value);
        }
        if (value === null || value === entity) continue;
        if (!text(previous, index)) return [node];
        const finish = index + entity.length;
        // Explicit literal expressions retain adjacent React text children through
        // the HAST/JSX compiler, without adding elements or evaluating source text.
        parts.push({
          type: 'mdxTextExpression',
          value: JSON.stringify(value),
          position: position(start + index, start + finish),
          data: {
            estree: {
              type: 'Program',
              sourceType: 'module',
              body: [
                {
                  type: 'ExpressionStatement',
                  expression: { type: 'Literal', value },
                },
              ],
            },
          },
        });
        previous = finish;
        index = finish - 1;
      }
      if (!parts.length || !text(previous, raw.length)) return [node];
      // The restoration profiles proved native source/value agreement up front.
      // Remaining fragments preserve decoded text and earlier JSX edge trims.
      const decoded = parts
        .map((part) =>
          part.type === 'text' ? part.value : part.data.estree.body[0].expression.value
        )
        .join('');
      if (!escaped && !nbsp && decoded !== node.value) return [node];
      return parts;
    };
    const walk = (node: any, literalJsx = false, parent?: any, inTableCell = false) => {
      if (!node.children) return;
      const tableCell = inTableCell || node.type === 'tableCell';
      const jsx = ['mdxJsxFlowElement', 'mdxJsxTextElement'].includes(node.type);
      const only = node.children[0];
      const plainParagraph =
        parent?.type === 'root' &&
        node.type === 'paragraph' &&
        node.children.length === 1 &&
        only.type === 'text' &&
        node.position?.start.offset === only.position?.start.offset &&
        node.position?.end.offset === only.position?.end.offset;
      node.children = node.children.flatMap((child: any) => {
        // Direct JSX text decodes entities as one JSX string in MDX1, except
        // inside GFM cells, which retain Markdown entity tokenization.
        // A retained Markdown paragraph inside JSX also resumes tokenization.
        const literal = !tableCell && (jsx ? child.type !== 'paragraph' : literalJsx);
        if (child.type === 'text' && !literal) return split(child, plainParagraph);
        walk(child, literal, node, tableCell);
        return [child];
      });
    };
    walk(tree);
  };
}
