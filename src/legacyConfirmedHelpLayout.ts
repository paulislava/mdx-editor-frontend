type Point = { offset: number; column: number; line: number };
type LayoutNode = {
  type: string;
  tagName?: string;
  name?: string;
  properties?: Record<string, unknown>;
  value?: string;
  position?: { start: Point; end: Point };
  children?: LayoutNode[];
};

const tag = (node: LayoutNode | undefined, name: string) =>
  node?.type === 'element' && node.tagName === name;
const jsx = (node: LayoutNode | undefined, name: string) =>
  node?.type === 'mdxJsxFlowElement' && node.name === name;
const generatedLine = (node: LayoutNode) =>
  node.type === 'text' && !node.position && node.value === '\n';
const content = (node: LayoutNode) =>
  (node.children || []).filter((child) => !generatedLine(child));

function orderedCalloutParagraph(node: LayoutNode, item: LayoutNode | undefined, source: string) {
  const [text, extra] = node.children || [];
  const from = node.position?.start;
  const to = node.position?.end;
  const itemStart = item?.position?.start;
  if (
    !from ||
    !to ||
    ![4, 5].includes(from.column) ||
    itemStart?.column !== 1 ||
    !/^[1-9]\. /.test(source.slice(itemStart.offset, itemStart.offset + 3)) ||
    extra ||
    text?.type !== 'text' ||
    !text.position ||
    text.position.start.line !== text.position.end.line ||
    text.position.start.column !== from.column
  )
    return;
  // Legacy list deindentation made the authored space-only lines empty before
  // compiling the Admonition. The shared tight JSX pass sees their raw spaces.
  const indent = ' '.repeat(from.column - 1);
  const opening = source.slice(from.offset, text.position.start.offset).split(/\r\n|\r|\n/);
  const closing = source.slice(text.position.end.offset, to.offset).split(/\r\n|\r|\n/);
  if (
    opening.length !== 3 ||
    !/^<Admonition(?: +type=(?:"[\w-]+"|'[\w-]+'))?>$/.test(opening[0]) ||
    opening[1] !== indent ||
    opening[2] !== indent ||
    closing.length !== 3 ||
    closing[0] !== '' ||
    closing[1] !== indent ||
    closing[2] !== indent + '</Admonition>' ||
    /[\\`*_<>{}\[\]]/.test(source.slice(text.position.start.offset, text.position.end.offset))
  )
    return;
  node.children = [
    { type: 'element', tagName: 'p', properties: {}, children: [text], position: text.position },
  ];
}

function joinOrderedItemQuote(item: LayoutNode, source: string) {
  const [lead, line, quote] = item.children || [];
  if (
    !tag(lead, 'strong') ||
    !lead.position ||
    line?.type !== 'text' ||
    line.value !== '\n' ||
    quote?.type !== 'mdxTextExpression' ||
    quote.value !== '"«"' ||
    !quote.position ||
    !item.position ||
    quote.position.start.column !== item.position.start.column ||
    !/^\d+\. +$/.test(source.slice(item.position.start.offset, lead.position.start.offset)) ||
    !/^(?:\r\n|\r|\n)$/.test(source.slice(lead.position.end.offset, quote.position.start.offset)) ||
    source.slice(quote.position.start.offset, quote.position.end.offset) !== '&laquo;'
  )
    return;
  item.children!.splice(1, 1);
}

function stripLooseCalloutList(list: LayoutNode, source: string) {
  const items = content(list);
  if (
    items.length < 2 ||
    !items.every((item, index) => {
      if (!tag(item, 'li') || !item.position || item.position.start.line !== item.position.end.line)
        return false;
      const [paragraph, extra] = content(item);
      if (
        extra ||
        !tag(paragraph, 'p') ||
        !paragraph.position ||
        !paragraph.children?.length ||
        paragraph.children.some((child) => child.type !== 'text') ||
        source.slice(item.position.start.offset, paragraph.position.start.offset) !== '* '
      )
        return false;
      const previous = items[index - 1]?.position?.end.offset;
      return (
        index === 0 ||
        (previous !== undefined &&
          /^(?:\r\n|\r|\n){2,}$/.test(source.slice(previous, item.position.start.offset)))
      );
    })
  )
    return;
  list.children = items;
  for (const item of items) item.children = content(item);
}

function rootImages(left: LayoutNode | undefined, right: LayoutNode | undefined, source: string) {
  if (!left || !right || !jsx(left, 'Image') || !jsx(right, 'Image')) return false;
  const oneLineImage = (node: LayoutNode) =>
    node.position &&
    node.position.start.column === 1 &&
    node.position.start.line === node.position.end.line &&
    node.children?.length === 0 &&
    source.slice(node.position.end.offset - 2, node.position.end.offset) === '/>';
  return (
    oneLineImage(left) &&
    oneLineImage(right) &&
    /^(?:\r\n|\r|\n){2,}$/.test(
      source.slice(left.position!.end.offset, right.position!.start.offset)
    )
  );
}

/** Preserve the confirmed Help layout patterns without altering modern MDX mode. */
export function rehypeLegacyConfirmedHelpLayout() {
  return (tree: LayoutNode, file: unknown) => {
    const source = String(file);
    tree.children = tree.children?.filter(
      (child, index, all) =>
        !generatedLine(child) || !rootImages(all[index - 1], all[index + 1], source)
    );
    const walk = (node: LayoutNode, parent?: LayoutNode, grandparent?: LayoutNode) => {
      if (jsx(node, 'Admonition') && tag(parent, 'li') && tag(grandparent, 'ol'))
        orderedCalloutParagraph(node, parent, source);
      if (tag(node, 'li') && tag(parent, 'ol')) joinOrderedItemQuote(node, source);
      if (tag(node, 'ul') && jsx(parent, 'Admonition')) stripLooseCalloutList(node, source);
      for (const child of node.children || []) walk(child, node, parent);
    };
    walk(tree);
  };
}
