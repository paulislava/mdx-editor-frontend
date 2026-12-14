import { Parser } from 'acorn';
import acornJsx from 'acorn-jsx';
import { decodeLegacyJsxText } from './sourceCompatibility.js';

const parser = Parser.extend(acornJsx());
const controls =
  /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\uFFFD\uFDD0-\uFDEF\uFFFE\uFFFF]/;

function fold(value: string) {
  const lines = value.split(/\r\n|\r|\n/);
  let last = 0;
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

/** Bare JSX text/anchor chains in div or explicitly registered flow containers. */
export function restoreLegacyFlowContainers(
  tree: any,
  source: string,
  knownComponents: ReadonlySet<string> = new Set()
) {
  if (
    tree.type !== 'root' ||
    !Array.isArray(tree.children) ||
    tree.children.some((node: any) => node?.type === 'mdxjsEsm')
  )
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
  const rawOf = (node: any): string | null => {
    const start = node?.position?.start?.offset,
      end = node?.position?.end?.offset;
    if (![start, end].every(Number.isInteger) || start < 0 || end <= start || end > source.length)
      return null;
    for (const edge of ['start', 'end']) {
      const expected = point(node.position[edge].offset),
        actual = node.position[edge];
      if (actual.line !== expected.line || actual.column !== expected.column) return null;
    }
    return source.slice(start, end);
  };
  const ordered = (node: any) => {
    if (!Array.isArray(node.children)) return false;
    let cursor = node.position.start.offset;
    for (const child of node.children) {
      if (
        rawOf(child) === null ||
        child.position.start.offset < cursor ||
        child.position.end.offset > node.position.end.offset
      )
        return false;
      cursor = child.position.end.offset;
    }
    return true;
  };
  const tight = (from: number, to: number) =>
    to >= from &&
    /^[ \r\n]*$/.test(source.slice(from, to)) &&
    (source.slice(from, to).match(/\r\n|\r|\n/g) || []).length <= 1;
  const plain = (raw: string, attr = false): string | null => {
    if (controls.test(raw) || /[\\<>{}]/.test(raw) || (!attr && /[*_~\x60\[\]]/.test(raw)))
      return null;
    for (let index = 0; index < raw.length; index++) {
      if (raw[index] !== '&') continue;
      const reference = /^&(?:[A-Za-z][\dA-Za-z]*|#\d+|#[xX][\da-fA-F]+);/.exec(
        raw.slice(index)
      )?.[0];
      if (!reference) {
        if (attr && /^&[A-Za-z][\dA-Za-z_-]*=/.test(raw.slice(index))) continue;
        return null;
      }
      const value = decodeLegacyJsxText(reference);
      if (
        value === null ||
        value === reference ||
        controls.test(value) ||
        /[\r\n<>{}\\]/.test(value)
      )
        return null;
      index += reference.length - 1;
    }
    const value = raw === '' ? '' : decodeLegacyJsxText(raw);
    return value !== null && !controls.test(value) ? value : null;
  };
  const literalProgram = (program: any, start: number, end: number, value: any) => {
    const statement = program?.body?.[0],
      expression = statement?.expression;
    if (
      program?.type !== 'Program' ||
      !Array.isArray(program.body) ||
      program.body.length !== 1 ||
      statement?.type !== 'ExpressionStatement' ||
      expression?.type !== 'Literal' ||
      expression.value !== value ||
      expression.raw !== source.slice(start, end) ||
      !Array.isArray(program.comments) ||
      program.comments.length
    )
      return false;
    for (const item of [program, statement, expression]) {
      if (
        item.start !== start ||
        item.end !== end ||
        !Array.isArray(item.range) ||
        item.range.length !== 2 ||
        item.range[0] !== start ||
        item.range[1] !== end
      )
        return false;
      for (const edge of ['start', 'end']) {
        const expected = point(item[edge]),
          actual = item.loc?.[edge];
        if (
          actual?.line !== expected.line ||
          actual.column !== expected.column - 1 ||
          actual.offset !== expected.offset
        )
          return false;
      }
    }
    return true;
  };
  const nameAllowed = (name: any) =>
    name === 'div' ||
    (typeof name === 'string' &&
      /^[A-Z][A-Za-z0-9]*$/.test(name) &&
      name !== 'MDXLayout' &&
      knownComponents.has(name));
  const header = (
    node: any,
    parsed: any,
    offset: number,
    role: 'frame' | 'container' | 'anchor'
  ) => {
    if (
      rawOf(node) === null ||
      parsed.type !== 'JSXElement' ||
      parsed.openingElement.name.type !== 'JSXIdentifier' ||
      parsed.openingElement.name.name !== node.name ||
      parsed.openingElement.selfClosing ||
      parsed.closingElement?.name.type !== 'JSXIdentifier' ||
      parsed.closingElement.name.name !== node.name ||
      !Array.isArray(node.attributes) ||
      parsed.openingElement.attributes.length !== node.attributes.length
    )
      return false;
    if (role === 'container' && node.attributes.length > 1) return false;
    const names = new Set();
    for (let index = 0; index < node.attributes.length; index++) {
      const attr = node.attributes[index],
        model = parsed.openingElement.attributes[index];
      if (
        model.type !== 'JSXAttribute' ||
        model.name.type !== 'JSXIdentifier' ||
        attr?.type !== 'mdxJsxAttribute' ||
        attr.name !== model.name.name ||
        names.has(attr.name) ||
        rawOf(attr) === null ||
        attr.position.start.offset !== offset + model.start ||
        attr.position.end.offset !== offset + model.end ||
        (role === 'container' && attr.name !== 'className') ||
        (role === 'anchor' && !['href', 'target', 'title', 'rel'].includes(attr.name))
      )
        return false;
      names.add(attr.name);
      if (
        typeof attr.value === 'string' &&
        model.value?.type === 'Literal' &&
        typeof model.value.value === 'string' &&
        /^["']/.test(source.slice(offset + model.value.start, offset + model.value.end))
      ) {
        const decoded = plain(
          source.slice(offset + model.value.start + 1, offset + model.value.end - 1),
          true
        );
        if (
          decoded === null ||
          /[\r\n]/.test(decoded) ||
          decoded !== attr.value ||
          decoded !== model.value.value
        )
          return false;
      } else if (role === 'frame' && attr.value === null && model.value === null) {
        continue;
      } else if (
        role === 'frame' &&
        attr.value?.type === 'mdxJsxAttributeValueExpression' &&
        model.value?.type === 'JSXExpressionContainer'
      ) {
        const expression = model.value.expression,
          value = expression?.value,
          start = offset + expression?.start,
          end = offset + expression?.end;
        if (
          expression?.type !== 'Literal' ||
          !(typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) ||
          attr.value.value !== source.slice(start, end) ||
          !literalProgram(attr.value.data?.estree, start, end, value)
        )
          return false;
      } else return false;
    }
    return true;
  };
  const space = (node: any) => {
    const raw = rawOf(node);
    return (
      ['mdxFlowExpression', 'mdxTextExpression'].includes(node?.type) &&
      raw !== null &&
      /^\{(["']) \1\}$/.test(raw) &&
      node.value === raw.slice(1, -1) &&
      literalProgram(
        node.data?.estree,
        node.position.start.offset + 1,
        node.position.end.offset - 1,
        ' '
      )
    );
  };
  const restore = (node: any, raw: string, parsed: any) => {
    const offset = node.position.start.offset;
    if (
      /\t|\n *\n/.test(raw.replace(/\r\n|\r/g, '\n')) ||
      !header(node, parsed, offset, 'container')
    )
      return;
    const anchors = new Map<string, any>(),
      expressions = new Map<string, any>();
    const key = (from: number, to: number) => `${from}:${to}`;
    const text = (child: any) => {
      const declared = rawOf(child);
      if (
        child?.type !== 'text' ||
        typeof child.value !== 'string' ||
        declared === null ||
        controls.test(child.value)
      )
        return false;
      const decoded = plain(declared);
      return decoded !== null && fold(decoded) === fold(child.value);
    };
    const group = (parent: any, start: number, end: number, anchor = false): boolean => {
      if (!ordered(parent)) return false;
      let cursor = start;
      for (const child of parent.children) {
        if (
          child.position.start.offset < start ||
          child.position.end.offset > end ||
          !tight(cursor, child.position.start.offset)
        )
          return false;
        cursor = child.position.end.offset;
        if (child.type === 'paragraph') {
          if (
            !child.children?.length ||
            child.position.start.offset !== child.children[0]?.position?.start?.offset ||
            child.position.end.offset !==
              child.children[child.children.length - 1]?.position?.end?.offset ||
            !group(child, child.position.start.offset, child.position.end.offset, anchor)
          )
            return false;
        } else if (child.type === 'text') {
          if (!text(child)) return false;
        } else if (!anchor && space(child)) {
          expressions.set(key(child.position.start.offset, child.position.end.offset), child);
        } else if (
          !anchor &&
          ['mdxJsxFlowElement', 'mdxJsxTextElement'].includes(child.type) &&
          child.name === 'a'
        ) {
          const id = key(child.position.start.offset, child.position.end.offset);
          if (anchors.has(id)) return false;
          anchors.set(id, child);
          let model: any;
          const declared = rawOf(child)!,
            anchorOffset = child.position.start.offset;
          try {
            model = parser.parseExpressionAt(declared, 0, {
              ecmaVersion: 'latest',
              sourceType: 'module',
            });
          } catch {
            return false;
          }
          if (
            model.end !== declared.length ||
            !header(child, model, anchorOffset, 'anchor') ||
            !group(
              child,
              anchorOffset + model.openingElement.end,
              anchorOffset + model.closingElement.start,
              true
            )
          )
            return false;
        } else return false;
      }
      return tight(cursor, end);
    };
    if (
      !group(node, offset + parsed.openingElement.end, offset + parsed.closingElement.start) ||
      !anchors.size ||
      !expressions.size
    )
      return;
    const pending: Array<[any, any[]]> = [];
    const build = (element: any, original: any, anchor = false): any[] | null => {
      const children: any[] = [];
      for (const child of element.children) {
        const start = offset + child.start,
          end = offset + child.end;
        if (child.type === 'JSXText') {
          const decoded = plain(raw.slice(child.start, child.end));
          if (decoded === null || decoded !== child.value) return null;
          const value = fold(decoded);
          if (value)
            children.push({
              type: 'text',
              value,
              position: { start: point(start), end: point(end) },
            });
        } else if (!anchor && child.type === 'JSXElement') {
          const existing = anchors.get(key(start, end));
          if (!existing || !header(existing, child, offset, 'anchor')) return null;
          const body = build(child, existing, true);
          if (!body) return null;
          pending.push([existing, body]);
          children.push(existing);
          anchors.delete(key(start, end));
        } else if (!anchor && child.type === 'JSXExpressionContainer') {
          const existing = expressions.get(key(start, end));
          if (!existing || child.expression.type !== 'Literal' || child.expression.value !== ' ')
            return null;
          children.push(existing);
          expressions.delete(key(start, end));
        } else return null;
      }
      return children;
    };
    const children = build(parsed, node);
    if (!children || anchors.size || expressions.size) return;
    for (const [anchor, body] of pending) anchor.children = body;
    node.children = children;
  };
  const restoreLiteralStar = (node: any, raw: string, parsed: any): boolean => {
    if (
      node.name === 'div' ||
      !/^[A-Z][A-Za-z0-9]*$/.test(node.name) ||
      !knownComponents.has(node.name) ||
      node.attributes.some((attr: any) => attr.value !== null && typeof attr.value !== 'string') ||
      /[\r\n]/.test(raw.slice(0, parsed.openingElement.end)) ||
      /\t|\u2028|\u2029/.test(raw) ||
      parsed.children.length !== 1 ||
      parsed.children[0].type !== 'JSXText'
    )
      return false;
    const offset = node.position.start.offset,
      bodyStart = offset + parsed.openingElement.end,
      bodyEnd = offset + parsed.closingElement.start,
      body = source.slice(bodyStart, bodyEnd),
      lines = /^(\r\n|\r|\n)( *)\* ([^\r\n]+)(\r\n|\r|\n)( *)([^\r\n]+)(\r\n|\r|\n)( *)$/.exec(
        body
      );
    if (
      !lines ||
      lines[1] !== lines[4] ||
      lines[1] !== lines[7] ||
      lines[2] !== lines[5] ||
      lines[8].length > lines[2].length ||
      /^ | $/.test(lines[3]) ||
      /^ | $/.test(lines[6])
    )
      return false;
    const first = plain(lines[3]),
      second = plain(lines[6]);
    if (
      first === null ||
      second === null ||
      !first.trim() ||
      !second.trim() ||
      /[*_~\x60\[\]{}<>\\\r\n]/.test(first + second)
    )
      return false;
    const list = node.children[0],
      item = list?.children?.[0],
      paragraph = item?.children?.[0],
      text = paragraph?.children?.[0];
    if (
      node.children.length !== 1 ||
      list?.type !== 'list' ||
      list.ordered !== false ||
      list.start !== null ||
      list.spread !== false ||
      !Array.isArray(list.children) ||
      list.children.length !== 1 ||
      item?.type !== 'listItem' ||
      item.checked !== null ||
      item.spread !== false ||
      !Array.isArray(item.children) ||
      item.children.length !== 1 ||
      paragraph?.type !== 'paragraph' ||
      !Array.isArray(paragraph.children) ||
      paragraph.children.length !== 1 ||
      text?.type !== 'text' ||
      [list, item, paragraph, text].some((child: any) => child.data !== undefined) ||
      text.value !== first + lines[1] + second
    )
      return false;
    const start = bodyStart + lines[1].length + lines[2].length,
      end = bodyEnd - lines[7].length - lines[8].length;
    for (const [child, from] of [
      [list, start],
      [item, start],
      [paragraph, start + 2],
      [text, start + 2],
    ] as Array<[any, number]>) {
      if (
        rawOf(child) === null ||
        child.position.start.offset !== from ||
        child.position.end.offset !== end
      )
        return false;
    }
    const model = parsed.children[0],
      decoded = decodeLegacyJsxText(body);
    if (
      model.start !== parsed.openingElement.end ||
      model.end !== parsed.closingElement.start ||
      decoded === null ||
      decoded !== model.value
    )
      return false;
    node.children = [
      {
        type: 'text',
        value: fold(decoded),
        position: { start: point(bodyStart), end: point(bodyEnd) },
      },
    ];
    return true;
  };
  const visit = (node: any) => {
    const raw = rawOf(node);
    if (raw === null || !ordered(node)) return;
    if (node.type === 'root') {
      let cursor = 0;
      for (const child of node.children) {
        if (!/^[ \t\r\n]*$/.test(source.slice(cursor, child.position.start.offset))) return;
        cursor = child.position.end.offset;
      }
      if (!/^[ \t\r\n]*$/.test(source.slice(cursor))) return;
      for (const child of node.children) if (child.type === 'mdxJsxFlowElement') visit(child);
      return;
    }
    if (node.type !== 'mdxJsxFlowElement' || !nameAllowed(node.name)) return;
    let parsed: any;
    try {
      parsed = parser.parseExpressionAt(raw, 0, { ecmaVersion: 'latest', sourceType: 'module' });
    } catch {
      return;
    }
    if (
      parsed.type !== 'JSXElement' ||
      parsed.end !== raw.length ||
      !header(node, parsed, node.position.start.offset, 'frame')
    )
      return;
    if (restoreLiteralStar(node, raw, parsed)) return;
    const flat = node.children.flatMap((child: any) =>
      child.type === 'paragraph' && Array.isArray(child.children) ? child.children : [child]
    );
    if (
      node.children.some((child: any) => child.type === 'paragraph') &&
      flat.some((child: any) => child.name === 'a') &&
      flat.some(
        (child: any) =>
          ['mdxFlowExpression', 'mdxTextExpression'].includes(child.type) &&
          /^\{(["']) \1\}$/.test(rawOf(child) || '')
      )
    ) {
      restore(node, raw, parsed);
      return;
    }
    const directElements = parsed.children.filter((child: any) => child.type === 'JSXElement');
    for (const child of node.children) {
      if (child.type !== 'mdxJsxFlowElement') continue;
      const direct = directElements.find(
        (model: any) =>
          node.position.start.offset + model.start === child.position.start.offset &&
          node.position.start.offset + model.end === child.position.end.offset
      );
      if (
        !direct ||
        direct.openingElement.name.type !== 'JSXIdentifier' ||
        direct.openingElement.name.name !== child.name
      )
        return;
    }
    for (const child of node.children) if (child.type === 'mdxJsxFlowElement') visit(child);
  };
  visit(tree);
}
