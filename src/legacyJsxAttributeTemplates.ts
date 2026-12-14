import { Parser } from 'acorn';

/** Restore the proven MDX3 two-space loss in plain JSX attribute code literals. */
export function remarkLegacyJsxAttributeTemplates() {
  return (tree: any, file: any) => {
    const source = String(file),
      starts = [0];
    for (const match of source.matchAll(/\r\n|\r|\n/g)) starts.push(match.index! + match[0].length);
    const point = (offset: number) => {
      let index = 0;
      while (index + 1 < starts.length && starts[index + 1] <= offset) index++;
      return { line: index + 1, column: offset - starts[index] };
    };
    const range = (node: any, mdast = false): [number, number] | null => {
      const from = mdast ? node?.position?.start.offset : node?.start,
        to = mdast ? node?.position?.end.offset : node?.end,
        location = mdast ? node?.position : node?.loc;
      if (
        !Number.isInteger(from) ||
        !Number.isInteger(to) ||
        from < 0 ||
        to <= from ||
        to > source.length
      )
        return null;
      for (const [edge, offset] of [
        ['start', from],
        ['end', to],
      ] as const) {
        const actual = location?.[edge],
          expected = point(offset);
        if (
          !actual ||
          actual.line !== expected.line ||
          actual.column !== expected.column + Number(mdast) ||
          (actual.offset !== undefined && actual.offset !== offset)
        )
          return null;
      }
      return [from, to];
    };
    const lines = (value: string) => value.split(/\r\n|\r|\n/).join('\n');
    const attribute = (owner: any, attr: any) => {
      const ownerRange = range(owner, true),
        attrRange = range(attr, true),
        program = attr.value?.data?.estree,
        programRange = range(program),
        statement = program?.body?.[0],
        statementRange = range(statement),
        expressionRange = range(statement?.expression);
      if (
        !ownerRange ||
        !attrRange ||
        !programRange ||
        !statementRange ||
        !expressionRange ||
        attrRange[0] < ownerRange[0] ||
        attrRange[1] > ownerRange[1] ||
        programRange[0] <= attrRange[0] ||
        attrRange[1] !== programRange[1] + 1 ||
        source[programRange[0] - 1] !== '{' ||
        source[programRange[1]] !== '}' ||
        program.type !== 'Program' ||
        !Array.isArray(program.body) ||
        program.body.length !== 1 ||
        statement.type !== 'ExpressionStatement' ||
        program.comments?.length ||
        statementRange[0] < programRange[0] ||
        statementRange[1] > programRange[1] ||
        expressionRange[0] < statementRange[0] ||
        expressionRange[1] > statementRange[1]
      )
        return;
      const prefix = /^([A-Za-z_$][\w$:-]*)[ \t]*=[ \t]*$/.exec(
        source.slice(attrRange[0], programRange[0] - 1)
      );
      if (prefix?.[1] !== attr.name) return;
      const pending: Array<() => void> = [],
        visited = new WeakSet<object>();
      const walk = (node: any, parent?: any, grandparent?: any): boolean => {
        if (!node || typeof node !== 'object' || visited.has(node)) return true;
        visited.add(node);
        if (node.type === 'TemplateLiteral') {
          // Direct attribute strings, tags and nested/interpolated templates keep their baseline.
          if (
            parent?.type !== 'JSXExpressionContainer' ||
            parent.expression !== node ||
            grandparent?.type !== 'JSXElement' ||
            !grandparent.children?.includes(parent)
          )
            return true;
          if (!Array.isArray(node.expressions) || !Array.isArray(node.quasis)) return false;
          if (node.expressions.length || node.quasis.length !== 1) return true;
          const literalRange = range(node),
            parentRange = range(parent),
            jsxRange = range(grandparent),
            quasi = node.quasis[0],
            quasiRange = range(quasi);
          if (
            !literalRange ||
            !parentRange ||
            !jsxRange ||
            !quasiRange ||
            literalRange[0] < expressionRange[0] ||
            literalRange[1] > expressionRange[1] ||
            parentRange[0] < jsxRange[0] ||
            parentRange[1] > jsxRange[1] ||
            literalRange[0] <= parentRange[0] ||
            literalRange[1] >= parentRange[1] ||
            source[parentRange[0]] !== '{' ||
            source[parentRange[1] - 1] !== '}' ||
            quasiRange[0] !== literalRange[0] + 1 ||
            quasiRange[1] !== literalRange[1] - 1 ||
            quasi.type !== 'TemplateElement' ||
            quasi.tail !== true ||
            typeof quasi.value?.raw !== 'string' ||
            typeof quasi.value?.cooked !== 'string'
          )
            return false;
          const original = source.slice(literalRange[0], literalRange[1]);
          if (!original.includes('\n') && !original.includes('\r')) return true;
          if (
            original.includes('\\') ||
            /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f\uFFFD]/.test(original)
          )
            return true;
          let parsed: any;
          try {
            parsed = Parser.parseExpressionAt(original, 0, { ecmaVersion: 'latest' });
          } catch {
            return false;
          }
          if (
            parsed.type !== 'TemplateLiteral' ||
            parsed.start !== 0 ||
            parsed.end !== original.length ||
            parsed.expressions.length ||
            parsed.quasis.length !== 1
          )
            return false;
          const value = parsed.quasis[0].value,
            raw = lines(value.raw),
            cooked = value.cooked;
          if (typeof cooked !== 'string' || raw !== cooked) return false;
          if (lines(quasi.value.raw) === raw && quasi.value.cooked === cooked) return true;
          const consumed = raw
            .split('\n')
            .map((line: string, index: number) =>
              index && line.startsWith('  ') ? line.slice(2) : line
            )
            .join('\n');
          if (
            consumed === raw ||
            lines(quasi.value.raw) !== consumed ||
            quasi.value.cooked !== consumed
          )
            return false;
          // Fresh Acorn parsing supplies spec-consistent raw/cooked; positions and source stay intact.
          pending.push(() => {
            quasi.value = { ...quasi.value, raw: value.raw, cooked };
          });
          return true;
        }
        for (const value of Object.values(node)) {
          if (Array.isArray(value)) {
            for (const child of value) if (!walk(child, node, parent)) return false;
          } else if (!walk(value, node, parent)) return false;
        }
        return true;
      };
      if (walk(program)) pending.forEach((apply) => apply());
    };
    const visit = (node: any) => {
      if (['mdxJsxFlowElement', 'mdxJsxTextElement'].includes(node?.type)) {
        for (const attr of node.attributes || [])
          if (
            attr?.type === 'mdxJsxAttribute' &&
            attr.value?.type === 'mdxJsxAttributeValueExpression'
          )
            attribute(node, attr);
      }
      for (const child of node?.children || []) visit(child);
    };
    visit(tree);
  };
}
