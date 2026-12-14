import { Parser } from 'acorn';
import acornJsx from 'acorn-jsx';
import { decodeLegacyJsxText } from './sourceCompatibility.js';

const parser = Parser.extend(acornJsx());
const controls =
  /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\uFFFD\uFDD0-\uFDEF\uFFFE\uFFFF]/;

// JSX removes physical-line indentation, keeping only the spaces between
// nonempty text lines. NBSP is content, not indentation.
function fold(value: string) {
  const lines = value.split(/\r\n|\r|\n/);
  let last = -1;
  lines.forEach((line, index) => {
    if (/[^ ]/.test(line)) last = index;
  });
  return lines
    .map((line, index) => {
      if (index) line = line.replace(/^ +/, '');
      if (index !== lines.length - 1) line = line.replace(/ +$/, '');
      return line && index !== last ? line + ' ' : line;
    })
    .join('');
}

/** Only authored root p blocks with plain text, native anchors and literal spaces. */
export function restoreLegacyExplicitParagraphs(
  tree: any,
  source: string,
  adaptedRanges: Array<[number, number]> = []
) {
  if (tree.type !== 'root') return;
  const starts = [0];
  for (const match of source.matchAll(/\r\n|\r|\n/g)) starts.push(match.index! + match[0].length);
  const point = (offset: number) => {
    let line = 0;
    while (line + 1 < starts.length && starts[line + 1] <= offset) line++;
    return { line: line + 1, column: offset - starts[line] + 1, offset };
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
  const knownText = (raw: string, attributes = false) => {
    if (controls.test(raw) || /[\\<>{}]/.test(raw) || (!attributes && /[*_\x60\[\]]/.test(raw)))
      return null;
    for (let index = 0; index < raw.length; index++) {
      if (raw[index] !== '&') continue;
      const reference = /^&(?:[A-Za-z][\dA-Za-z]*|#\d+|#[xX][\da-fA-F]+);/.exec(
        raw.slice(index)
      )?.[0];
      if (!reference) {
        // A raw query separator is JSX literal text, not an entity reference.
        if (attributes && /^&[A-Za-z][\dA-Za-z_-]*=/.test(raw.slice(index))) continue;
        return null;
      }
      const decoded = decodeLegacyJsxText(reference);
      if (
        decoded === null ||
        decoded === reference ||
        controls.test(decoded) ||
        /[\r\n]/.test(decoded)
      )
        return null;
      index += reference.length - 1;
    }
    const decoded = raw === '' ? '' : decodeLegacyJsxText(raw);
    return decoded !== null && !controls.test(decoded) ? decoded : null;
  };
  const located = (node: any): boolean => {
    if (!node || typeof node !== 'object') return true;
    if (typeof node.type === 'string') {
      if (
        ![node.start, node.end].every(Number.isInteger) ||
        node.start < 0 ||
        node.end <= node.start ||
        node.end > source.length ||
        !Array.isArray(node.range) ||
        node.range.length !== 2 ||
        node.range[0] !== node.start ||
        node.range[1] !== node.end
      )
        return false;
      for (const edge of ['start', 'end']) {
        const expected = point(node[edge]),
          actual = node.loc?.[edge];
        if (
          actual?.line !== expected.line ||
          actual.column !== expected.column - 1 ||
          actual.offset !== expected.offset
        )
          return false;
      }
      if (node.data && (Object.keys(node.data).length !== 1 || node.data._mdxExplicitJsx !== true))
        return false;
    }
    return Object.entries(node).every(
      ([key, child]) =>
        ['loc', 'range', 'data'].includes(key) ||
        (Array.isArray(child) ? child.every(located) : located(child))
    );
  };
  const shape = (node: any) =>
    JSON.stringify(node, (key, value) => {
      if (['loc', 'range', 'data'].includes(key)) return undefined;
      if (value && typeof value === 'object' && !Array.isArray(value))
        return Object.fromEntries(
          Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
        );
      return value;
    });
  const generatedAnchor = (node: any, raw: string) => {
    const program = node.data?.estree,
      statement = program?.body?.[0],
      element = statement?.expression;
    if (
      node.type !== 'mdxTextExpression' ||
      program?.type !== 'Program' ||
      !Array.isArray(program.body) ||
      program.body.length !== 1 ||
      statement?.type !== 'ExpressionStatement' ||
      !Array.isArray(program.comments) ||
      program.comments.length ||
      element?.type !== 'JSXElement' ||
      !located(program) ||
      program.start !== element.start ||
      program.end !== element.end ||
      statement.start !== element.start ||
      statement.end !== element.end ||
      node.position.start.offset !== element.start - 1 ||
      node.position.end.offset !== element.end + 1 ||
      !adaptedRanges.some(
        (range) =>
          Array.isArray(range) &&
          range.length === 2 &&
          range.every(Number.isInteger) &&
          range[0] === element.start &&
          range[1] === element.end
      )
    )
      return null;
    const indent = node.position.start.column - 1,
      prefix = ' '.repeat(indent),
      code = source.slice(element.start, element.end),
      codeLines = code.split(/\r\n|\r|\n/);
    if (
      source.slice(starts[node.position.start.line - 1], node.position.start.offset) !== prefix ||
      raw !== '{' + code + '}' ||
      codeLines.slice(1).some((line) => !line.startsWith(prefix))
    )
      return null;
    // MDX's expression tokenizer caps continuation indentation at two spaces.
    // Accept no more than this source-proven opening indent, then verify every
    // ESTree value and its mapped source range against a fresh parse.
    // This is a validation copy only; retained expression/ESTree values survive.
    const dedent = (value: string) =>
      value.replace(/(\r\n|\r|\n) */g, (gap) =>
        gap.replace(/ {1,}$/, (spaces) => spaces.slice(Math.min(indent, 2)))
      );
    if (node.value !== dedent(code)) return null;
    let parsed: any;
    try {
      parsed = parser.parseExpressionAt(source, element.start, {
        ecmaVersion: 'latest',
        sourceType: 'module',
      });
    } catch {
      return null;
    }
    if (parsed.type !== 'JSXElement' || parsed.end !== element.end) return null;
    const opening = parsed.openingElement;
    if (
      opening.name.type !== 'JSXIdentifier' ||
      opening.name.name !== 'a' ||
      opening.selfClosing ||
      parsed.closingElement?.name.type !== 'JSXIdentifier' ||
      parsed.closingElement.name.name !== 'a' ||
      parsed.children.length !== 1 ||
      parsed.children[0].type !== 'JSXText'
    )
      return null;
    const text = parsed.children[0],
      decoded = knownText(source.slice(text.start, text.end));
    if (decoded === null || decoded !== text.value) return null;
    const textRaw = dedent(source.slice(text.start, text.end)),
      textValue = knownText(textRaw);
    if (
      textValue === null ||
      shape({ ...parsed, children: [{ ...text, raw: textRaw, value: textValue }] }) !==
        shape(element)
    )
      return null;
    const names = new Set();
    for (const attribute of opening.attributes) {
      if (
        attribute.type !== 'JSXAttribute' ||
        attribute.name.type !== 'JSXIdentifier' ||
        !['href', 'target', 'title', 'rel'].includes(attribute.name.name) ||
        names.has(attribute.name.name) ||
        attribute.value?.type !== 'Literal' ||
        typeof attribute.value.value !== 'string' ||
        !/^["']/.test(source.slice(attribute.value.start, attribute.value.end))
      )
        return null;
      const declared = source.slice(attribute.value.start + 1, attribute.value.end - 1),
        value = knownText(declared, true);
      if (value === null || /[\r\n]/.test(value) || value !== attribute.value.value) return null;
      names.add(attribute.name.name);
    }
    return element;
  };
  if (rawOf(tree) === null) return;
  for (const [index, node] of (tree.children || []).entries()) {
    if (
      node.type !== 'mdxJsxFlowElement' ||
      node.name !== 'p' ||
      node.attributes.length ||
      node.position?.start.column !== 1
    )
      continue;
    const raw = rawOf(node);
    const previous = tree.children[index - 1],
      next = tree.children[index + 1];
    if (
      raw === null ||
      node.position.start.offset < tree.position.start.offset ||
      node.position.end.offset > tree.position.end.offset ||
      (previous &&
        (rawOf(previous) === null || previous.position.end.offset > node.position.start.offset)) ||
      (next && (rawOf(next) === null || next.position.start.offset < node.position.end.offset)) ||
      !raw.startsWith('<p>') ||
      !raw.endsWith('</p>') ||
      /\t|\n *\n/.test(raw.replace(/\r\n|\r/g, '\n'))
    )
      continue;
    const elements = new Map<string, any>(),
      expressions = new Map<string, any>(),
      retries = new Map<string, any>();
    let paragraphs = 0,
      anchors = 0,
      spaces = 0;
    const key = (start: number, end: number) => `${start}:${end}`;
    const native = (parent: any): boolean => {
      let previous = parent.position.start.offset;
      for (const child of parent.children || []) {
        const text = rawOf(child);
        if (
          text === null ||
          child.position.start.offset < previous ||
          child.position.end.offset > parent.position.end.offset
        )
          return false;
        previous = child.position.end.offset;
        if (child.type === 'text') {
          const decoded = knownText(text);
          if (
            typeof child.value !== 'string' ||
            decoded === null ||
            controls.test(child.value) ||
            fold(decoded) !== fold(child.value)
          )
            return false;
        } else if (child.type === 'paragraph') {
          if (parent.name === 'a' && parent.type === 'mdxJsxTextElement') return false;
          paragraphs++;
          if (!child.children.length || !native(child)) return false;
        } else if (
          ['mdxJsxFlowElement', 'mdxJsxTextElement'].includes(child.type) &&
          parent.name !== 'a' &&
          child.name === 'a'
        ) {
          anchors++;
          elements.set(key(child.position.start.offset, child.position.end.offset), child);
          if (!native(child)) return false;
        } else if (['mdxFlowExpression', 'mdxTextExpression'].includes(child.type)) {
          const program = child.data?.estree,
            expression = program?.body?.[0]?.expression;
          const retry = generatedAnchor(child, text);
          if (retry) {
            anchors++;
            expressions.set(key(child.position.start.offset, child.position.end.offset), child);
            retries.set(key(child.position.start.offset, child.position.end.offset), retry);
            continue;
          }
          if (
            !/^\{(["']) \1\}$/.test(text) ||
            program?.type !== 'Program' ||
            !Array.isArray(program.body) ||
            program.body.length !== 1 ||
            program.comments?.length ||
            expression?.type !== 'Literal' ||
            expression.value !== ' '
          )
            return false;
          spaces++;
          expressions.set(key(child.position.start.offset, child.position.end.offset), child);
        } else return false;
      }
      return true;
    };
    if (!native(node) || !paragraphs || !anchors || !spaces) continue;
    let parsed: any;
    try {
      parsed = parser.parseExpressionAt(raw, 0, { ecmaVersion: 'latest', sourceType: 'module' });
    } catch {
      continue;
    }
    if (parsed.type !== 'JSXElement' || parsed.end !== raw.length) continue;
    const offset = node.position.start.offset,
      pending: Array<[any, any[]]> = [];
    const build = (element: any, original: any): any[] | null => {
      if (element.openingElement.selfClosing || element.openingElement.name.name !== original.name)
        return null;
      const attributes = element.openingElement.attributes;
      if (attributes.length !== original.attributes.length) return null;
      const names = new Set();
      for (let index = 0; index < attributes.length; index++) {
        const attribute = attributes[index],
          existing = original.attributes[index];
        if (
          attribute.type !== 'JSXAttribute' ||
          attribute.name.type !== 'JSXIdentifier' ||
          !['href', 'target', 'title', 'rel'].includes(attribute.name.name) ||
          names.has(attribute.name.name) ||
          attribute.value?.type !== 'Literal' ||
          typeof attribute.value.value !== 'string' ||
          existing.type !== 'mdxJsxAttribute' ||
          existing.name !== attribute.name.name ||
          rawOf(existing) !== raw.slice(attribute.start, attribute.end) ||
          existing.position.start.offset !== offset + attribute.start ||
          existing.position.end.offset !== offset + attribute.end ||
          !/^["']/.test(raw.slice(attribute.value.start, attribute.value.end))
        )
          return null;
        const declared = raw.slice(attribute.value.start + 1, attribute.value.end - 1),
          decoded = knownText(declared, true);
        if (
          decoded === null ||
          /[\r\n]/.test(decoded) ||
          decoded !== attribute.value.value ||
          decoded !== existing.value
        )
          return null;
        names.add(attribute.name.name);
      }
      const children: any[] = [];
      for (const child of element.children) {
        const start = offset + child.start,
          end = offset + child.end;
        if (child.type === 'JSXText') {
          const decoded = knownText(raw.slice(child.start, child.end));
          if (decoded === null || decoded !== child.value) return null;
          const value = fold(decoded);
          if (value)
            children.push({
              type: 'text',
              value,
              position: { start: point(start), end: point(end) },
            });
        } else if (child.type === 'JSXElement') {
          const existing = elements.get(key(start, end));
          if (!existing) return null;
          const content = build(child, existing);
          if (!content) return null;
          pending.push([existing, content]);
          children.push(existing);
          elements.delete(key(start, end));
        } else if (child.type === 'JSXExpressionContainer') {
          const existing = expressions.get(key(start, end));
          if (!existing) return null;
          if (child.expression.type === 'JSXElement') {
            const retry = retries.get(key(start, end));
            if (
              !retry ||
              child.expression.start + offset !== retry.start ||
              child.expression.end + offset !== retry.end
            )
              return null;
          } else if (child.expression.type !== 'Literal' || child.expression.value !== ' ')
            return null;
          children.push(existing);
          expressions.delete(key(start, end));
        } else return null;
      }
      return children;
    };
    const children = build(parsed, node);
    if (!children || elements.size || expressions.size) continue;
    // Validation, including every later sibling, completes before the first mutation.
    for (const [element, content] of pending) element.children = content;
    node.children = children;
  }
}
