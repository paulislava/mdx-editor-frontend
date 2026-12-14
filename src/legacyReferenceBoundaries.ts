import { decodeLegacyJsxText } from './sourceCompatibility.js';

/** MDX1 retained unresolved flat reference groups as separate React text children. */
export function remarkLegacyReferenceBoundaries() {
  return (tree: any, file: any) => {
    const source = String(file);
    const defined = (node: any): boolean =>
      node?.type === 'definition' || Boolean(node?.children?.some(defined));
    // Definitions are document-wide and older Markdown accepted more forms.
    // Ambiguous definition-looking lines conservatively keep the complete baseline.
    if (defined(tree) || source.split(/\r\n|\r|\n/).some((line) => /^\s*\[.*\]\s*:/.test(line)))
      return;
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
    const position = (from: number, to: number) => ({ start: point(from), end: point(to) });
    const rawOf = (node: any): string | null => {
      const from = node?.position?.start?.offset,
        to = node?.position?.end?.offset;
      if (![from, to].every(Number.isInteger) || from < 0 || to <= from || to > source.length)
        return null;
      for (const edge of ['start', 'end']) {
        const expected = point(node.position[edge].offset);
        if (
          expected.line !== node.position[edge].line ||
          expected.column !== node.position[edge].column
        )
          return null;
      }
      return source.slice(from, to);
    };
    const controls = /[\u0000-\u001f\u007f-\u009f\uFFFD\uFDD0-\uFDEF\uFFFE\uFFFF]/;
    const unsafe = /[\\\x60*_~<>{}!]/;
    const reference = /^&(?:[A-Za-z][\dA-Za-z]*|#\d+|#[xX][\da-fA-F]+);$/;
    const entity = (node: any, raw: string) => {
      const program = node.data?.estree,
        statement = program?.body?.[0],
        literal = statement?.expression;
      const value = reference.test(raw) ? decodeLegacyJsxText(raw) : null;
      return (
        node.type === 'mdxTextExpression' &&
        value !== null &&
        value !== raw &&
        !controls.test(value) &&
        program?.type === 'Program' &&
        Array.isArray(program.body) &&
        program.body.length === 1 &&
        !program.comments?.length &&
        statement?.type === 'ExpressionStatement' &&
        literal?.type === 'Literal' &&
        literal.value === value &&
        node.value === JSON.stringify(value)
      );
    };
    const unit = (node: any) => {
      const raw = rawOf(node);
      if (raw === null || controls.test(raw)) return false;
      return node.type === 'text'
        ? typeof node.value === 'string' &&
            raw === node.value &&
            !unsafe.test(raw) &&
            !raw.includes('&') &&
            !controls.test(node.value) &&
            !node.data
        : entity(node, raw);
    };
    const sequence = (children: any[], from: number, to: number) => {
      let cursor = from;
      for (const child of children) {
        if (!unit(child) || child.position.start.offset !== cursor) return false;
        cursor = child.position.end.offset;
      }
      return cursor === to;
    };
    const decodedLabel = (raw: string): string | null => {
      for (let index = 0; index < raw.length; index++) {
        if (raw[index] !== '&') continue;
        const token = /^&(?:[A-Za-z][\dA-Za-z]*|#\d+|#[xX][\da-fA-F]+);/.exec(
          raw.slice(index)
        )?.[0];
        const value = token && decodeLegacyJsxText(token);
        if (!token || typeof value !== 'string' || value === token || controls.test(value))
          return null;
        index += token.length - 1;
      }
      return raw === '' ? '' : decodeLegacyJsxText(raw);
    };
    const groups = (
      raw: string,
      base: number,
      spacedPairs?: Array<[number, number]>
    ): Array<[number, number]> | null => {
      const result: Array<[number, number]> = [];
      const label = (from: number, second = false): number | null => {
        let to = from + 1;
        while (to < raw.length && raw[to] !== ']') {
          if (raw[to] === '[' || to - from > 256) return null;
          to++;
        }
        if (to === raw.length) return null;
        const content = raw.slice(from + 1, to),
          value = decodedLabel(content);
        if (
          value === null ||
          value.trim() !== value ||
          (!second && !value) ||
          (second && content.includes('&'))
        )
          return null;
        // Reverting an unresolved label attaches its brackets to its outer text
        // children. Keep the baseline when that would change an entity child.
        if (
          !second &&
          (content.startsWith('&') ||
            /&(?:[A-Za-z][\dA-Za-z]*|#\d+|#[xX][\da-fA-F]+);$/.test(content))
        )
          return null;
        return to + 1;
      };
      for (let index = 0; index < raw.length; index++) {
        if (raw[index] === ']') return null;
        if (raw[index] !== '[') continue;
        const from = index;
        let to = label(from);
        if (to === null) return null;
        const adjacentPair = raw[to] === '[';
        if (adjacentPair) {
          to = label(to, true);
          if (to === null) return null;
        }
        let next = to;
        while (next < raw.length && /\s/.test(raw[next])) next++;
        if (next !== to && raw[next] === '[') {
          if (!spacedPairs || adjacentPair || raw.slice(to, next) !== ' ') return null;
          const end = label(next, true);
          if (end === null || end === next + 2 || raw[end] === '[') return null;
          spacedPairs.push([base + to, base + next]);
          to = end;
        }
        result.push([base + from, base + to]);
        if (result.length > 64) return null;
        index = to - 1;
      }
      return result;
    };
    const literal = (value: string, from: number, to: number) => ({
      type: 'mdxTextExpression',
      value: JSON.stringify(value),
      position: position(from, to),
      data: {
        estree: {
          type: 'Program',
          sourceType: 'module',
          body: [{ type: 'ExpressionStatement', expression: { type: 'Literal', value } }],
        },
      },
    });
    const flatList = (node: any) => {
      if (rawOf(node) === null || !node.children?.length) return;
      const pending: Array<() => void> = [];
      let previousEnd = node.position.start.offset;
      for (const item of node.children) {
        const paragraph = item?.children?.[0];
        if (
          item?.type !== 'listItem' ||
          item.children?.length !== 1 ||
          paragraph?.type !== 'paragraph' ||
          rawOf(item) === null ||
          rawOf(paragraph) === null ||
          item.position.start.offset < previousEnd ||
          item.position.end.offset > node.position.end.offset ||
          item.position.start.column !== 1 ||
          item.position.start.line !== item.position.end.line ||
          paragraph.position.end.offset !== item.position.end.offset ||
          !/^(?:[*+-]|\d{1,9}[.)]) $/.test(
            source.slice(item.position.start.offset, paragraph.position.start.offset)
          ) ||
          !Array.isArray(paragraph.children) ||
          !sequence(
            paragraph.children,
            paragraph.position.start.offset,
            paragraph.position.end.offset
          )
        )
          return;
        previousEnd = item.position.end.offset;
        const from = paragraph.position.start.offset,
          to = paragraph.position.end.offset,
          raw = source.slice(from, to),
          gaps: Array<[number, number]> = [],
          spans = groups(raw, from, gaps);
        if (spans && spans.length >= 2 && !gaps.length) {
          // Plain prompt lists also need text-node boundaries without an entity.
          // Limit this to standalone Cyrillic placeholders in flat prose bullets.
          const plainPrompt =
            source.slice(item.position.start.offset, from) === '* ' &&
            /^\p{Script=Cyrillic}/u.test(raw) &&
            paragraph.children.every((child: any) => child.type === 'text') &&
            spans.every(([start, end]) =>
              /^\[\p{Script=Cyrillic}+(?: \p{Script=Cyrillic}+)*\]$/u.test(source.slice(start, end))
            );
          if (!raw.includes('&nbsp;') && !plainPrompt) continue;
          const parts = replacement(paragraph);
          if (parts)
            pending.push(() => {
              paragraph.children = parts;
            });
          continue;
        }
        // Only the proven flat unresolved pair profile may discard its one ASCII space.
        if (
          !spans?.length ||
          gaps.length !== 1 ||
          !paragraph.children.every((child: any) => child.type === 'text')
        )
          continue;
        const [gapStart, gapEnd] = gaps[0],
          children: any[] = [];
        let cursor = from;
        const text = (start: number, end: number) => {
          if (start < end)
            children.push({
              type: 'text',
              value: source.slice(start, end),
              position: position(start, end),
            });
        };
        for (const [start, end] of spans) {
          text(cursor, start);
          const value =
            start <= gapStart && end >= gapEnd
              ? source.slice(start, gapStart) + source.slice(gapEnd, end)
              : source.slice(start, end);
          children.push(literal(value, start, end));
          cursor = end;
        }
        text(cursor, to);
        pending.push(() => {
          paragraph.children = children;
        });
      }
      pending.forEach((apply) => apply());
    };
    const replacement = (node: any): any[] | null => {
      const raw = rawOf(node),
        children = node.children;
      if (raw === null || /[\r\n]/.test(raw) || !children?.length) return null;
      const from = children[0].position?.start?.offset,
        to = children[children.length - 1].position?.end?.offset;
      if (
        !Number.isInteger(from) ||
        !Number.isInteger(to) ||
        from < node.position.start.offset ||
        to > node.position.end.offset ||
        !sequence(children, from, to)
      )
        return null;
      if (
        node.type === 'paragraph'
          ? from !== node.position.start.offset || to !== node.position.end.offset
          : !/^\|? *$/.test(source.slice(node.position.start.offset, from)) ||
            !/^ *\|?$/.test(source.slice(to, node.position.end.offset))
      )
        return null;
      const spans = groups(source.slice(from, to), from);
      if (!spans?.length) return null;
      const cuts = [...new Set(spans.flat())],
        pieces: Array<{
          from: number;
          to: number;
          value?: string;
          group?: number;
          original?: any;
        }> = [];
      const text = (start: number, end: number) => {
        const group = spans.findIndex(([a, b]) => start >= a && end <= b),
          value = source.slice(start, end),
          last = pieces[pieces.length - 1];
        if (last && !last.original && last.group === group && last.to === start) {
          last.value += value;
          last.to = end;
        } else pieces.push({ from: start, to: end, value, group });
      };
      for (const child of children) {
        if (child.type !== 'text') {
          pieces.push({
            from: child.position.start.offset,
            to: child.position.end.offset,
            original: child,
          });
          continue;
        }
        let cursor = child.position.start.offset;
        for (const end of [
          ...cuts.filter((cut) => cut > cursor && cut < child.position.end.offset),
          child.position.end.offset,
        ]) {
          text(cursor, end);
          cursor = end;
        }
      }
      const result = pieces.map(
        (piece) =>
          piece.original ||
          (piece.group! >= 0
            ? literal(piece.value!, piece.from, piece.to)
            : { type: 'text', value: piece.value, position: position(piece.from, piece.to) })
      );
      const valueOf = (child: any) =>
        child.type === 'text' ? child.value : child.data.estree.body[0].expression.value;
      return result.map(valueOf).join('') === children.map(valueOf).join('') ? result : null;
    };
    const simple = (node: any): boolean => {
      if (unit(node)) return true;
      const raw = rawOf(node),
        marker = raw && /^(\*\*|__)/.exec(raw)?.[0];
      // EntityBoundaries deliberately retains whitespace-only text. This is
      // validation of an untouched non-reference cell, never a replacement.
      if (
        node.type === 'text' &&
        raw !== null &&
        reference.test(raw) &&
        typeof node.value === 'string' &&
        node.value !== '' &&
        !node.value.trim() &&
        !controls.test(node.value) &&
        !node.data &&
        decodeLegacyJsxText(raw) === node.value
      )
        return true;
      if (
        node.type !== 'strong' ||
        !raw ||
        !marker ||
        !raw.endsWith(marker) ||
        /[*_]/.test(raw.slice(2, -2)) ||
        !node.children.length
      )
        return false;
      return (
        node.children[0].position?.start?.offset === node.position.start.offset + 2 &&
        node.children[node.children.length - 1].position?.end?.offset ===
          node.position.end.offset - 2 &&
        sequence(node.children, node.position.start.offset + 2, node.position.end.offset - 2)
      );
    };
    const table = (node: any) => {
      const raw = rawOf(node);
      if (raw === null || node.position.start.column !== 1 || /[\\\x60<>{}]/.test(raw)) return;
      const lines = raw.split(/\r\n|\r|\n/),
        rows = node.children;
      if (lines.length !== rows.length + 1 || !lines.every((line) => line.includes('|'))) return;
      const separator = lines[1].split('|');
      if (!separator[0].trim()) separator.shift();
      if (!separator[separator.length - 1].trim()) separator.pop();
      if (
        separator.length !== node.align.length ||
        !separator.every((cell) => /^ *:?-+:? *$/.test(cell))
      )
        return;
      const pending: Array<() => void> = [];
      for (let index = 0; index < rows.length; index++) {
        const row = rows[index],
          rowRaw = rawOf(row);
        if (
          row.type !== 'tableRow' ||
          rowRaw === null ||
          /[\r\n]/.test(rowRaw) ||
          row.position.start.column !== 1 ||
          row.position.start.line !== node.position.start.line + index + (index ? 1 : 0) ||
          row.children.length !== node.align.length
        )
          return;
        let previousCellEnd = row.position.start.offset;
        for (const cell of row.children) {
          const cellRaw = rawOf(cell);
          if (
            cell.type !== 'tableCell' ||
            cellRaw === null ||
            cell.position.start.line !== row.position.start.line ||
            cell.position.end.line !== row.position.end.line ||
            cell.position.start.offset < row.position.start.offset ||
            cell.position.end.offset > row.position.end.offset ||
            cell.position.start.offset < previousCellEnd
          )
            return;
          previousCellEnd = cell.position.end.offset;
          if (/[\[\]]/.test(cellRaw)) {
            const children = replacement(cell);
            if (!children) return;
            pending.push(() => {
              cell.children = children;
            });
          } else {
            if (!cell.children.every(simple)) return;
            if (!cell.children.length) {
              if (!/^\|? *\|?$/.test(cellRaw)) return;
              continue;
            }
            const first = cell.children[0].position.start.offset,
              last = cell.children[cell.children.length - 1].position.end.offset;
            if (
              first < cell.position.start.offset ||
              last > cell.position.end.offset ||
              !/^\|? *$/.test(source.slice(cell.position.start.offset, first)) ||
              !/^ *\|?$/.test(source.slice(last, cell.position.end.offset))
            )
              return;
            let cursor = first;
            for (const child of cell.children) {
              if (child.position.start.offset !== cursor) return;
              cursor = child.position.end.offset;
            }
          }
        }
      }
      pending.forEach((apply) => apply());
    };
    for (const node of tree.children) {
      if (node.type === 'table') table(node);
      else if (node.type === 'list' && node.position?.start?.column === 1) flatList(node);
      else if (node.type === 'paragraph' && node.position?.start?.column === 1) {
        const children = replacement(node);
        if (children) node.children = children;
      }
    }
  };
}
