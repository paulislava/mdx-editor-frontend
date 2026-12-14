/** MDX1 kept unindented `1)` enumerators as literal continuations of a dot list. */
export function remarkLegacyParenthesisList() {
  return (tree: any, file: any) => {
    if (tree.type !== 'root') return;
    const source = String(file);
    const adjacent = (left: any, right: any) => {
      const end = left?.position?.end.offset,
        start = right?.position?.start.offset;
      return (
        Number.isInteger(end) &&
        Number.isInteger(start) &&
        /^(?:\r\n|\r|\n)$/.test(source.slice(end, start))
      );
    };
    const flatTextList = (node: any, marker: RegExp) =>
      node?.type === 'list' &&
      node.ordered &&
      !node.spread &&
      node.position?.start.column === 1 &&
      node.children.length > 0 &&
      node.children.every((item: any, index: number) => {
        const paragraph = item.children[0];
        const start = item.position?.start.offset,
          end = item.position?.end.offset,
          content = paragraph?.position?.start.offset;
        if (
          item.spread ||
          item.position?.start.column !== 1 ||
          item.children.length !== 1 ||
          paragraph?.type !== 'paragraph' ||
          paragraph.children.length !== 1 ||
          paragraph.children[0].type !== 'text' ||
          ![start, end, content].every(Number.isInteger) ||
          !marker.test(source.slice(start, content)) ||
          (index > 0 && !adjacent(node.children[index - 1], item))
        )
          return false;
        const raw = source.slice(start, end);
        // Attention markers keep the existing emphasis pass's fragment boundaries.
        // Native text may have discarded authored trailing spaces or a hard
        // break. Keep those inputs, escapes and indented/rich continuations at
        // their previous boundaries rather than reconstructing missing text.
        return (
          !/[\\*_]/.test(raw) &&
          !/[\t ](?:\r\n|\r|\n|$)/.test(raw) &&
          raw
            .split(/\r\n|\r|\n/)
            .slice(1)
            .every((line: string) => !/^[\t ]/.test(line))
        );
      });

    for (let index = 1; index + 1 < tree.children.length; index++) {
      const before = tree.children[index - 1],
        literal = tree.children[index],
        after = tree.children[index + 1];
      if (
        !flatTextList(before, /^\d+\. {1,4}$/) ||
        !flatTextList(literal, /^\d+\) {1,4}$/) ||
        !flatTextList(after, /^\d+\. {1,4}$/) ||
        !adjacent(before, literal) ||
        !adjacent(literal, after)
      )
        continue;

      const last = before.children[before.children.length - 1],
        paragraph = last.children[0],
        text = paragraph.children[0];
      let previousEnd = paragraph.position.end.offset;
      for (const item of literal.children) {
        const continuation = item.children[0];
        text.value +=
          source.slice(previousEnd, item.position.start.offset) +
          source.slice(item.position.start.offset, continuation.position.start.offset) +
          continuation.children[0].value;
        previousEnd = item.position.end.offset;
      }
      text.position = { start: text.position.start, end: literal.position.end };
      paragraph.position = { start: paragraph.position.start, end: literal.position.end };
      last.position = { start: last.position.start, end: literal.position.end };
      before.children.push(...after.children);
      for (const item of before.children) {
        const child = item.children[0].children[0];
        // MDX1 normalizes line endings. Entity decoding must keep these proven
        // literal lines in inline context, with the same normalized text value.
        child.value = child.value.replace(/\r\n|\r/g, '\n');
        child.data = { ...child.data, legacyLiteralListContinuation: true };
      }
      before.position = { start: before.position.start, end: after.position.end };
      (file.data.legacyLiteralListContinuations ||= new Set()).add(before.position.start.offset);
      tree.children.splice(index, 2);
      index--;
    }
  };
}
