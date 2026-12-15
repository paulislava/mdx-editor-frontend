import { Parser } from 'acorn';
import acornJsx from 'acorn-jsx';
import { createProcessor } from '@mdx-js/mdx';

const jsxParser = Parser.extend(acornJsx());

/** Decode only JSX text, for agreement checks before restoring legacy literals. */
export function decodeLegacyJsxText(raw: string): string | null {
  const source = `<x>${raw}</x>`;
  try {
    const element: any = jsxParser.parseExpressionAt(source, 0, {
      ecmaVersion: 'latest',
      sourceType: 'module',
    });
    return element.type === 'JSXElement' &&
      element.end === source.length &&
      element.children.length === 1 &&
      element.children[0].type === 'JSXText'
      ? element.children[0].value
      : null;
  } catch {
    return null;
  }
}
type Point = { line: number; column: number; offset?: number };
type BoundaryError = {
  source?: string;
  ruleId?: string;
  place?: Partial<Point> & { start?: Point; end?: Point };
};

function codeRanges(source: string): Array<[number, number]> {
  const tree = createProcessor({ format: 'md' }).parse(source);
  const ranges: Array<[number, number]> = [];
  const walk = (node: any) => {
    if (node.type === 'code' || node.type === 'inlineCode') {
      ranges.push([node.position.start.offset, node.position.end.offset]);
    }
    for (const child of node.children || []) walk(child);
  };
  walk(tree);

  return ranges;
}

function isCompleteJsx(source: string, start: number, end: number) {
  try {
    const expression: { type: string; start: number; end: number } = jsxParser.parseExpressionAt(
      source.slice(0, end),
      start,
      { ecmaVersion: 'latest', sourceType: 'module' }
    );

    return (
      (expression.type === 'JSXElement' || expression.type === 'JSXFragment') &&
      expression.start === start &&
      expression.end === end
    );
  } catch {
    return false;
  }
}

function isPureJsxForest(source: string, start: number, end: number) {
  const fragmentSource = `<>${source.slice(start, end)}</>`;
  try {
    const fragment: any = jsxParser.parseExpressionAt(fragmentSource, 0, {
      ecmaVersion: 'latest',
      sourceType: 'module',
    });

    if (fragment.type !== 'JSXFragment' || fragment.end !== fragmentSource.length) return false;
    let elements = 0;
    const pure = fragment.children.every((child: any) => {
      if (child.type === 'JSXText') return /^\s*$/.test(child.value);

      if (child.type === 'JSXElement' || child.type === 'JSXFragment') {
        elements += 1;

        return true;
      }

      if (child.type === 'JSXExpressionContainer') {
        if (child.expression.type === 'JSXEmptyExpression') return true;

        if (child.expression.type === 'JSXElement' || child.expression.type === 'JSXFragment') {
          elements += 1;

          return true;
        }
      }

      return false;
    });

    return pure && elements > 1;
  } catch {
    return false;
  }
}

/** Retry native MDX parse failures only after proving complete JSX or pure JSX siblings. */
export function wrapLegacyJsxBoundary(
  source: string,
  error: BoundaryError,
  adaptedRanges: Array<[number, number]> = []
) {
  const parserSources = [
    'mdast-util-mdx-jsx',
    'micromark-extension-mdx-jsx',
    'micromark-extension-mdx-expression',
  ];

  if (!parserSources.includes(error.source || '')) return null;
  const end = error.place?.end?.offset ?? error.place?.offset;
  const errorStart = error.place?.start?.offset ?? error.place?.offset;

  if (end === undefined || errorStart === undefined) return null;
  const protectedRanges = codeRanges(source);
  const starts = Array.from(source.matchAll(/<(?:[A-Za-z][\w:.-]*(?=[\s/>])|>)/g))
    .map((match) => match.index)
    .filter(
      (start) =>
        start <= errorStart && !protectedRanges.some(([from, to]) => start >= from && start < to)
    );
  const ends = [
    end,
    ...Array.from(source.matchAll(/<\/(?:[A-Za-z][\w:.-]*\s*|)>/g))
      .map((match) => match.index + match[0].length)
      .filter((candidate) => candidate > end),
  ];
  const candidates: Array<{ start: number; end: number; forest: boolean }> = [];
  for (const candidateEnd of ends) {
    for (const start of starts) {
      // A repeated child adaptation cannot repair its surrounding Markdown container.
      if (!adaptedRanges.some(([from, to]) => from === start && to === candidateEnd)) {
        if (isCompleteJsx(source, start, candidateEnd)) {
          candidates.push({ start, end: candidateEnd, forest: false });
        } else if (isPureJsxForest(source, start, candidateEnd)) {
          candidates.push({ start, end: candidateEnd, forest: true });
        }
      }
    }
  }
  const candidate = candidates.sort(
    (left, right) => left.end - left.start - (right.end - right.start)
  )[0];

  if (!candidate) return null;
  const prefix = candidate.forest ? '{<>' : '{';
  const suffix = candidate.forest ? '</>}' : '}';

  return {
    source: `${source.slice(0, candidate.start)}${prefix}${source.slice(
      candidate.start,
      candidate.end
    )}${suffix}${source.slice(candidate.end)}`,
    insertions: [
      ...Array.from({ length: prefix.length }, (_, index) => candidate.start + index),
      ...Array.from({ length: suffix.length }, (_, index) => candidate.end + prefix.length + index),
    ],
    range: [candidate.start + prefix.length, candidate.end + prefix.length] as [number, number],
  };
}

export function extendLegacyJsxAdaptation(
  source: string,
  error: BoundaryError,
  ranges: Array<[number, number]>,
  insertions: number[]
) {
  const wrapped = wrapLegacyJsxBoundary(source, error, ranges);
  if (!wrapped) return null;

  const moveOffset = (offset: number) =>
    offset + wrapped.insertions.filter((insertion, index) => insertion - index <= offset).length;
  return {
    source: wrapped.source,
    ranges: [
      ...ranges.map(([start, end]): [number, number] => [moveOffset(start), moveOffset(end)]),
      wrapped.range,
    ],
    insertions: [...insertions.map(moveOffset), ...wrapped.insertions],
  };
}

export function restoreOriginalOffset(offset: number, insertions: number[]) {
  return offset - insertions.filter((insertion) => insertion < offset).length;
}

export function restoreOriginalErrorPosition(
  error: any,
  original: string,
  adapted: string,
  insertions: number[]
) {
  const originalPoint = (point: Point) => {
    const offset =
      point.offset ??
      adapted
        .split('\n')
        .slice(0, point.line - 1)
        .reduce((sum, line) => sum + line.length + 1, 0) +
        point.column -
        1;
    const originalOffset = restoreOriginalOffset(offset, insertions);
    const before = original.slice(0, originalOffset);

    return {
      line: before.split('\n').length,
      column: originalOffset - before.lastIndexOf('\n'),
      offset: originalOffset,
    };
  };

  if (error.place?.start) {
    error.place = {
      start: originalPoint(error.place.start),
      end: error.place.end ? originalPoint(error.place.end) : undefined,
    };
    error.line = error.place.start.line;
    error.column = error.place.start.column;
  } else if (error.line && error.column) {
    const point = originalPoint({ line: error.line, column: error.column });
    error.place = point;
    error.line = point.line;
    error.column = point.column;
  }

  if (typeof error.name === 'string' && /^\d+:\d+(?:-\d+:\d+)?$/.test(error.name)) {
    const start = error.place?.start || error.place;
    const end = error.place?.end;

    if (start?.line && start?.column) {
      error.name = `${start.line}:${start.column}${end ? `-${end.line}:${end.column}` : ''}`;
    }
  }

  return error;
}
