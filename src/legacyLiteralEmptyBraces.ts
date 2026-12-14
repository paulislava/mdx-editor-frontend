import { decodeLegacyJsxText } from './sourceCompatibility.js';

/** MDX1 kept an empty pair of braces inside ordinary Markdown text literal. */
export function remarkLegacyLiteralEmptyBraces() {
  return (tree: any, file: any) => {
    const source = String(file),
      starts = [0];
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
    const controls = /[\u0000-\u001f\u007f-\u009f\uFFFD\uFDD0-\uFDEF\uFFFE\uFFFF]/;
    const plain = (node: any, raw: string) => {
      if (
        node.type !== 'text' ||
        typeof node.value !== 'string' ||
        /[\\\x60*_~\[\]<>{}]/.test(raw) ||
        controls.test(raw + node.value)
      )
        return false;
      for (let index = 0; index < raw.length; index++) {
        if (raw[index] !== '&') continue;
        const reference = /^&(?:[A-Za-z][\dA-Za-z]*|#\d+|#[xX][\da-fA-F]+);/.exec(
          raw.slice(index)
        )?.[0];
        if (!reference) return false;
        const value = decodeLegacyJsxText(reference);
        if (value === null || value === reference || controls.test(value)) return false;
        index += reference.length - 1;
      }
      return decodeLegacyJsxText(raw) === node.value;
    };
    // MDX1 treated this exact standalone source as ordinary Markdown text.
    // Inspect its literal AST; never evaluate or generalize other expressions.
    if (tree.type === 'root')
      tree.children = tree.children.flatMap((node: any, index: number) => {
        const raw = rawOf(node),
          program = node.data?.estree;
        const statement = program?.body?.[0],
          literal = statement?.expression;
        if (
          node.type !== 'mdxFlowExpression' ||
          raw !== '{" "}' ||
          node.value !== '" "' ||
          node.position.start.column !== 1 ||
          node.position.start.line !== node.position.end.line ||
          program?.type !== 'Program' ||
          program.body?.length !== 1 ||
          !Array.isArray(program.comments) ||
          program.comments.length ||
          statement?.type !== 'ExpressionStatement' ||
          literal?.type !== 'Literal' ||
          literal.value !== ' ' ||
          literal.raw !== '" "'
        )
          return [node];
        const from = node.position.start.offset + 1,
          to = node.position.end.offset - 1;
        if (
          ![program, statement, literal].every(
            (part) =>
              part.start === from &&
              part.end === to &&
              part.range?.[0] === from &&
              part.range?.[1] === to &&
              ['start', 'end'].every((edge) => {
                const expected = point(edge === 'start' ? from : to),
                  loc = part.loc?.[edge];
                return (
                  loc?.line === expected.line &&
                  loc.column === expected.column - 1 &&
                  loc.offset === expected.offset
                );
              })
          )
        )
          return [node];
        const previous = tree.children[index - 1];
        if (previous) {
          if (rawOf(previous) === null || previous.position.end.offset > node.position.start.offset)
            return [node];
          const gap = source.slice(previous.position.end.offset, node.position.start.offset);
          // Without a genuinely empty line the expression still belongs to the
          // preceding MDX1 JSX block; retain its existing native space value.
          if (
            !/^[ \t\r\n]*$/.test(gap) ||
            !gap
              .split(/\r\n|\r|\n/)
              .slice(1, -1)
              .some((line) => line === '')
          )
            return [node];
        } else if (!/^[ \t\r\n]*$/.test(source.slice(0, node.position.start.offset))) return [node];
        const paragraph = {
          type: 'paragraph',
          children: [{ type: 'text', value: raw, position: node.position }],
          position: node.position,
        };
        const next = tree.children[index + 1];
        if (
          next?.type === 'mdxJsxFlowElement' &&
          rawOf(next) !== null &&
          next.position.start.column === 1 &&
          /^(?:\r\n|\r|\n)$/.test(
            source.slice(node.position.end.offset, next.position.start.offset)
          )
        ) {
          // Keep the tight legacy block boundary without a synthetic root newline.
          tree.children[index + 1] = {
            type: 'mdxJsxFlowElement',
            name: null,
            attributes: [],
            children: [paragraph, next],
            position: { start: node.position.start, end: next.position.end },
            data: { legacyContinuation: true },
          };
          return [];
        }
        return [paragraph];
      });
    for (const paragraph of tree.children) {
      if (
        paragraph.type !== 'paragraph' ||
        !paragraph.children.some(
          (child: any) => child.type === 'mdxTextExpression' && child.value === ''
        )
      )
        continue;
      const raw = rawOf(paragraph);
      if (
        raw === null ||
        paragraph.position.start.column !== 1 ||
        paragraph.position.start.line !== paragraph.position.end.line ||
        !paragraph.children.length
      )
        continue;
      let cursor = paragraph.position.start.offset,
        found = false,
        valid = true;
      for (let index = 0; index < paragraph.children.length; index++) {
        const child = paragraph.children[index],
          childRaw = rawOf(child);
        if (childRaw === null || child.position.start.offset !== cursor) {
          valid = false;
          break;
        }
        if (child.type === 'mdxTextExpression') {
          const program = child.data?.estree;
          if (
            childRaw !== '{}' ||
            child.value !== '' ||
            program?.type !== 'Program' ||
            !Array.isArray(program.body) ||
            program.body.length ||
            !Array.isArray(program.comments) ||
            program.comments.length ||
            paragraph.children[index - 1]?.type !== 'text' ||
            paragraph.children[index + 1]?.type !== 'text'
          ) {
            valid = false;
            break;
          }
          found = true;
        } else if (!plain(child, childRaw)) {
          valid = false;
          break;
        }
        cursor = child.position.end.offset;
      }
      if (!valid || !found || cursor !== paragraph.position.end.offset) continue;
      // Merge the proven native text ranges so literal braces do not introduce
      // React text-child separators. Entity boundaries are restored by the next pass.
      paragraph.children = [
        {
          type: 'text',
          value: paragraph.children
            .map((child: any) => (child.type === 'text' ? child.value : '{}'))
            .join(''),
          position: { start: { ...paragraph.position.start }, end: { ...paragraph.position.end } },
        },
      ];
    }
  };
}
