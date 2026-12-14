/** Remove AST-confirmed JSX comments from temporary MDX 1 compiler input. */
export const normalizeMdxComments = async (source: string | null | undefined): Promise<string> => {
  if (source == null) return '';
  const { createProcessor } = await import('@mdx-js/mdx');
  let tree: any;
  try {
    tree = createProcessor().parse(source);
  } catch {
    // Legacy MDX 1 syntax can be invalid in MDX 3. Let the existing validator
    // handle that source unchanged, including malformed active expressions.
    return source;
  }

  const ranges: Array<[number, number]> = [];
  const visit = (node: any) => {
    if (node.type === 'mdxFlowExpression' || node.type === 'mdxTextExpression') {
      const program = node.data?.estree;
      if (
        program?.type === 'Program' &&
        program.body?.length === 0 &&
        program.comments?.length > 0 &&
        program.comments.every((comment: any) => comment.type === 'Block') &&
        typeof node.position?.start.offset === 'number' &&
        typeof node.position?.end.offset === 'number'
      ) {
        ranges.push([node.position.start.offset, node.position.end.offset]);
      }
    }
    // Do not descend into attributes, ESTree, strings or code literals.
    for (const child of node.children || []) visit(child);
  };
  visit(tree);

  let result = '';
  let offset = 0;
  for (const [start, end] of ranges) {
    result += source.slice(offset, start);
    offset = end;
  }
  return result + source.slice(offset);
};
