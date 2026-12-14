// Help emits standalone JSX headings with ids before compiling article MDX.
const isArticleHeading = (node: any) =>
  node?.type === 'mdxJsxFlowElement' &&
  /^h[1-6]$/.test(node.name) &&
  node.position?.start.column === 1 &&
  node.position.start.line === node.position.end.line &&
  node.children?.length > 0 &&
  node.attributes?.length === 1 &&
  node.attributes[0].name === 'id' &&
  typeof node.attributes[0].value === 'string';

// MDX 1 kept a single indented Image after one blank line in the last list
// item, even when the following heading starts a new block.
function restoreBeforeHeading(tree: any, file: any, source: string) {
  const legacyMarkers = (list: any) =>
    list?.type === 'list' &&
    list.children?.length > 0 &&
    list.children.every((item: any) => {
      const start = item.position?.start.offset,
        content = item.children?.[0]?.position?.start.offset;
      return (
        item.children?.[0]?.type === 'paragraph' &&
        [start, content].every(Number.isInteger) &&
        /^(?:[*+-]|\d+\.) {1,4}$/.test(source.slice(start, content))
      );
    });
  const attach = (list: any, image: any, owner: any, index: number, ancestors: any[]) => {
    if (
      !legacyMarkers(list) ||
      ancestors.some((ancestor) => !legacyMarkers(ancestor)) ||
      image?.type !== 'mdxJsxFlowElement' ||
      image.name !== 'Image' ||
      image.children?.length ||
      image.position?.start.line !== image.position?.end.line ||
      image.position?.start.column <= list.position?.start.column
    )
      return false;
    const end = list.position?.end.offset,
      start = image.position?.start.offset,
      imageEnd = image.position?.end.offset;
    if (
      ![end, start, imageEnd].every(Number.isInteger) ||
      !/^\r?\n[ ]*\r?\n[ ]+$/.test(source.slice(end, start)) ||
      !source.slice(start, imageEnd).endsWith('/>')
    )
      return false;
    const item = list.children[list.children.length - 1];
    if (item?.type !== 'listItem' || !item.children?.length) return false;
    owner.children.splice(index, 1);
    item.children.push(image);
    item.position = { start: item.position.start, end: image.position.end };
    list.position = { start: list.position.start, end: image.position.end };
    for (const ancestor of [...ancestors, list]) {
      if (ancestor.type === 'list') {
        ancestor.spread = true;
        for (const child of ancestor.children) child.spread = true;
        (file.data.legacyListJsxContinuations ||= new Set()).add(ancestor.position.start.offset);
      }
    }
    return true;
  };

  for (let index = 0; index < tree.children.length; index++) {
    const list = tree.children[index];
    if (list?.type !== 'list') continue;
    const next = tree.children[index + 1];
    const following = tree.children[index + 2];
    if (
      next?.type === 'mdxJsxFlowElement' &&
      (following?.type === 'heading' || (!list.ordered && isArticleHeading(following)))
    ) {
      attach(list, next, tree, index + 1, []);
      continue;
    }
    if (next?.type !== 'heading') continue;
    const item = list.children?.[list.children.length - 1];
    const children = item?.children;
    if (!children || children.length < 2) continue;
    const image = children[children.length - 1];
    const nested = children[children.length - 2];
    attach(nested, image, item, children.length - 1, [list]);
  }
}

// MDX 1 can continue the last item of a nested Markdown list after one blank
// line and then append the following list items to that same nested list.
function restoreNestedContinuation(tree: any, source: string) {
  const marker = (item: any): string | null => {
    const start = item?.position?.start.offset,
      content = item?.children?.[0]?.position?.start.offset;
    if (![start, content].every(Number.isInteger) || item.children[0].type !== 'paragraph')
      return null;
    const value = source.slice(start, content);
    return /^(?:[-+*] |\d+\. )$/.test(value) ? value : null;
  };
  const nestedMarker = (list: any): string | null => {
    if (list?.type !== 'list' || list.ordered || list.children?.length < 2) return null;
    const markers = list.children.map((item: any) => {
      if (
        item.type !== 'listItem' ||
        item.children?.length !== 1 ||
        item.children[0].type !== 'paragraph' ||
        item.children[0].children.some((child: any) => child.type !== 'text')
      )
        return null;
      return marker(item);
    });
    return markers[0] && markers.every((value: string | null) => value === markers[0])
      ? markers[0]
      : null;
  };
  const gap = (before: any, after: any) => {
    const end = before?.position?.end.offset,
      start = after?.position?.start.offset;
    return (
      [end, start].every(Number.isInteger) && /^\r?\n *\r?\n *$/.test(source.slice(end, start))
    );
  };
  const validate = (item: any, first: any, paragraph: any, last: any): string | null => {
    const ownMarker = marker(item),
      firstMarker = nestedMarker(first),
      lastMarker = nestedMarker(last);
    if (
      !ownMarker ||
      !firstMarker ||
      firstMarker !== lastMarker ||
      first.position?.start.column !== last.position?.start.column ||
      paragraph?.type !== 'paragraph' ||
      paragraph.position?.start.line !== paragraph.position?.end.line ||
      !paragraph.children?.length ||
      paragraph.children.some((child: any) => child.type !== 'text') ||
      item.children?.[0]?.children?.[0]?.type !== 'strong' ||
      !gap(first, paragraph) ||
      !gap(paragraph, last)
    )
      return null;
    const markerIndent =
      ownMarker.length +
      (/^\d/.test(ownMarker) &&
      Number.parseInt(ownMarker, 10) < 10 &&
      (item.position.start.column - 1 + ownMarker.length) % 2 === 1
        ? 1
        : 0);
    // MDX 1 removes the minimum authored indent, capped by its marker width.
    // A shallow continuation can therefore turn both nested lists into code.
    const contentIndent = Math.min(
      markerIndent,
      paragraph.position.start.column - item.position.start.column
    );
    if (first.position.start.column - item.position.start.column >= contentIndent + 4) return null;
    return ownMarker;
  };
  for (let index = 0; index < tree.children.length; index++) {
    const outer = tree.children[index];
    if (outer?.type !== 'list') continue;
    for (const item of outer.children || []) {
      if (item.type !== 'listItem') continue;
      for (let childIndex = 1; childIndex + 2 < item.children.length; childIndex++) {
        const first = item.children[childIndex],
          paragraph = item.children[childIndex + 1],
          last = item.children[childIndex + 2],
          ownMarker = validate(item, first, paragraph, last);
        if (!ownMarker) continue;
        const indent = paragraph.position.start.column - item.position.start.column;
        const nestedIndent = first.position.start.column - item.position.start.column;
        // An ordered list continuation at column five still belongs to its outer item.
        if (outer.ordered && nestedIndent >= 4 && indent <= 4) continue;
        if (indent <= ownMarker.length || indent > nestedIndent + (outer.ordered ? 1 : 0)) continue;
        const finalItem = first.children[first.children.length - 1];
        finalItem.children.push(paragraph);
        finalItem.spread = true;
        finalItem.position = { start: finalItem.position.start, end: paragraph.position.end };
        first.children.push(...last.children);
        first.spread = true;
        first.position = { start: first.position.start, end: last.position.end };
        item.children.splice(childIndex + 1, 2);
      }
    }
    // An ordered item can end two columns before its content indentation;
    // MDX 1 still keeps the next paragraph and nested list in that item.
    if (!outer.ordered || outer.children?.length !== 1) continue;
    const item = outer.children[0],
      first = item.children?.[item.children.length - 1],
      paragraph = tree.children[index + 1],
      last = tree.children[index + 2],
      ownMarker = validate(item, first, paragraph, last);
    if (!ownMarker || paragraph.position.start.column - item.position.start.column !== 2) continue;
    item.children.push(paragraph, last);
    item.spread = true;
    item.position = { start: item.position.start, end: last.position.end };
    outer.position = { start: outer.position.start, end: last.position.end };
    tree.children.splice(index + 1, 2);
  }
}

function restoreIndentedImages(tree: any, file: any, source: string) {
  const attention = (node: any) => ['strong', 'emphasis'].includes(node?.type);
  const inline = (node: any, insideAttention = false, adjacentAttention = false): boolean => {
    if (!['text', 'strong', 'emphasis', 'link'].includes(node.type)) return false;
    const start = node.position?.start.offset,
      end = node.position?.end.offset;
    if (![start, end].every(Number.isInteger)) return false;
    const raw = source.slice(start, end);
    if (raw.includes('\\') || /\*{3}|_{3}/.test(raw)) return false;
    if (node.type === 'text') {
      if (/[\u0000-\u001f\u007f-\u009f\uFFFD]/.test(node.value)) return false;
      if (!/[*_]/.test(raw)) return true;
      if (insideAttention || adjacentAttention) return false;
      // Keep only a complete standalone legacy attention pair. Native attention
      // boundaries must not be combined with their unparsed delimiter fragments.
      const pair = /^[^*_]*(\*\*|__|\*|_)([^*_]+)\1([^*_]*)$/.exec(raw);
      return Boolean(pair && pair[2].trim() && !(pair[1] === '_' && /^\w/.test(pair[3])));
    }
    if (node.type === 'link' && !['[', '<'].includes(source[start])) return false;
    return node.children.every((child: any, index: number, children: any[]) =>
      inline(
        child,
        insideAttention || attention(node),
        attention(children[index - 1]) || attention(children[index + 1])
      )
    );
  };
  const flatList = (node: any) =>
    node?.type === 'list' &&
    node.ordered &&
    !node.spread &&
    node.position?.start.column === 1 &&
    node.children.length > 0 &&
    node.children.every((item: any) => {
      const paragraph = item.children[0],
        start = item.position?.start.offset,
        content = paragraph?.position?.start.offset;
      return (
        !item.spread &&
        item.children.length === 1 &&
        paragraph.type === 'paragraph' &&
        paragraph.position?.start.line === paragraph.position?.end.line &&
        !source
          .slice(paragraph.position?.start.offset, paragraph.position?.end.offset)
          .includes('\t') &&
        [start, content].every(Number.isInteger) &&
        /^\d+\. {1,4}$/.test(source.slice(start, content)) &&
        paragraph.children.length > 0 &&
        paragraph.children.every((child: any, index: number, children: any[]) =>
          inline(child, false, attention(children[index - 1]) || attention(children[index + 1]))
        )
      );
    });
  const blankGap = (from: number, to: number, indent: number) => {
    if (![from, to].every(Number.isInteger)) return false;
    const gap = source.slice(from, to),
      lines = gap.split(/\r\n|\r|\n/);
    return (
      /^[ \r\n]*$/.test(gap) &&
      lines.length >= 3 &&
      lines[lines.length - 1] === ' '.repeat(indent) &&
      lines.slice(1, -1).some((line) => line === '')
    );
  };
  for (let index = 0; index < tree.children.length; index++) {
    const first = tree.children[index];
    if (first.type !== 'list' || !first.ordered) continue;
    let cursor = index;
    let finalImage: any;
    const plans: Array<{ before: any; image: any; after: any }> = [];
    // Gather the complete image-separated chain before validating or mutating it.
    while (tree.children[cursor + 1]?.type === 'mdxJsxFlowElement') {
      const image = tree.children[cursor + 1],
        after = tree.children[cursor + 2];
      // Help turns Markdown headings into JSX before compiling. A heading
      // after the final list must not invalidate the preceding Image chain.
      if (
        plans.length &&
        plans.every((part) => part.image.name === 'Image') &&
        isArticleHeading(image) &&
        blankGap(tree.children[cursor].position?.end.offset, image.position.start.offset, 0)
      )
        break;
      const tail = tree.children[cursor + 3];
      if (
        image.name === 'Image' &&
        after?.type === 'mdxJsxFlowElement' &&
        after.name === 'Image' &&
        tail?.type === 'paragraph'
      ) {
        finalImage = after;
        plans.push({ before: tree.children[cursor], image, after: undefined });
        plans.push({ before: image, image: after, after: tail });
        cursor += 2;
        break;
      }
      plans.push({ before: tree.children[cursor], image, after });
      if (after?.type !== 'list') {
        cursor++;
        break;
      }
      cursor += 2;
    }
    if (!plans.length) continue;
    // Adjacent native list blocks may belong to another compatibility pass.
    const valid =
      tree.children[index - 1]?.type !== 'list' &&
      tree.children[cursor + 1]?.type !== 'list' &&
      flatList(first) &&
      plans.every(({ before, image, after }) => {
        const start = image.position?.start.offset,
          end = image.position?.end.offset,
          indent = image.position?.start.column - 1;
        if (
          ![start, end].every(Number.isInteger) ||
          (finalImage && image.name !== 'Image') ||
          ![1, 2].includes(indent) ||
          image.children?.length ||
          image.position.start.line !== image.position.end.line ||
          !source.slice(start, end).endsWith('/>') ||
          !blankGap(before.position?.end.offset, start, indent)
        )
          return false;
        if (image === finalImage) return blankGap(end, after.position?.start.offset, 0);
        if (after) return flatList(after) && blankGap(end, after.position?.start.offset, 0);
        return Boolean(finalImage) || /^[ \r\n]*$/.test(source.slice(end));
      });
    if (!valid) {
      index = cursor;
      continue;
    }
    const copyItem = (item: any) => {
      const paragraph = item.children[0],
        children = [...paragraph.children];
      const last = children[children.length - 1],
        end = paragraph.position.end;
      const trailing = source.slice(last.position.end.offset, end.offset);
      // MDX1 retained authored trailing spaces when these items became loose.
      if (/^ +$/.test(trailing)) {
        if (last.type === 'text')
          children[children.length - 1] = {
            ...last,
            value: last.value + trailing,
            position: { start: last.position.start, end },
          };
        else
          children.push({
            type: 'text',
            value: trailing,
            position: { start: last.position.end, end },
          });
      }
      return { ...item, children: [{ ...paragraph, children }], spread: true };
    };
    const items = first.children.map(copyItem);
    for (const { image, after } of plans) {
      const last = items[items.length - 1];
      last.children.push(image);
      last.position = { start: last.position.start, end: image.position.end };
      if (after?.type === 'list') items.push(...after.children.map(copyItem));
    }
    const last = plans[plans.length - 1];
    const restored = {
      ...first,
      spread: true,
      children: items,
      position: {
        start: first.position.start,
        end: (last.after?.type === 'list' ? last.after : last.image).position.end,
      },
    };
    (file.data.legacyListJsxContinuations ||= new Set()).add(first.position.start.offset);
    tree.children.splice(index, cursor - index + 1, restored);
  }
}

// Bare breaks on consecutive lines belonged to the last Markdown item in MDX 1.
function restoreTrailingBreaks(tree: any, file: any, source: string) {
  for (let index = 0; index < tree.children.length; index++) {
    const list = tree.children[index];
    if (list.type !== 'list') continue;
    const last = list.children[list.children.length - 1];
    const listStart = list.position?.start.offset;
    const listEnd = list.position?.end.offset;
    if (
      !last ||
      ![listStart, listEnd].every(Number.isInteger) ||
      !list.children.every((item: any) => {
        const start = item.position?.start.offset;
        const paragraph = item.children?.[0];
        const content = paragraph?.position?.start.offset;
        const end = paragraph?.position?.end.offset;
        return (
          item.type === 'listItem' &&
          item.children.length === 1 &&
          paragraph?.type === 'paragraph' &&
          [start, content, end].every(Number.isInteger) &&
          /^(?:[-+*] |\d+\. )$/.test(source.slice(start, content)) &&
          // This pass keeps paragraph text as parsed by MDX 3, which drops trailing spaces.
          !/[ \t]$/.test(source.slice(content, end))
        );
      })
    )
      continue;

    const breaks = [];
    let offset = listEnd;
    for (let cursor = index + 1; cursor < tree.children.length; cursor++) {
      const node = tree.children[cursor];
      const start = node.position?.start;
      const end = node.position?.end;
      if (
        node.type !== 'mdxJsxFlowElement' ||
        node.name !== 'br' ||
        start?.column !== 1 ||
        ![start.offset, end?.offset].every(Number.isInteger) ||
        node.attributes?.length ||
        node.children?.length ||
        !/^<br *\/>$/.test(source.slice(start.offset, end.offset)) ||
        !/^\r?\n$/.test(source.slice(offset, start.offset))
      )
        break;
      breaks.push(node);
      offset = end.offset;
    }
    if (!breaks.length || breaks.length > 3) continue;

    const next = tree.children[index + breaks.length + 1];
    const nextStart = next?.position?.start.offset;
    if (next && !Number.isInteger(nextStart)) continue;
    const gap = source.slice(offset, next ? nextStart : source.length);
    const separated = next ? /^\r?\n[ \t]*\r?\n[ \t]*$/.test(gap) : /^[ \t\r\n]*$/.test(gap);
    if (!separated) continue;

    const end = breaks[breaks.length - 1].position.end;
    last.children.push(...breaks);
    last.position = { start: last.position.start, end };
    list.position = { start: list.position.start, end };
    (file.data.legacyTrailingListBreaks ||= new Set()).add(listStart);
    tree.children.splice(index + 1, breaks.length);
  }
}

export function remarkLegacyTrailingListBreaks() {
  return (tree: any, file: any) => {
    if (tree.type === 'root') restoreTrailingBreaks(tree, file, String(file));
  };
}

/** Restore bounded block and inline JSX continuations of ordered lists. */
export function remarkLegacyListJsx() {
  return (tree: any, file: any) => {
    const source = String(file);
    if (tree.type !== 'root') return;
    restoreNestedContinuation(tree, source);
    restoreBeforeHeading(tree, file, source);
    restoreIndentedImages(tree, file, source);
    for (let index = 1; index < tree.children.length; index++) {
      const list = tree.children[index - 1],
        image = tree.children[index];
      if (
        list.type !== 'list' ||
        !list.ordered ||
        list.spread ||
        image.type !== 'mdxJsxFlowElement' ||
        image.children?.length ||
        image.position?.start.column !== 1 ||
        image.position?.start.line !== image.position?.end.line ||
        list.children.some(
          (item: any) =>
            item.spread || item.children.length !== 1 || item.children[0].type !== 'paragraph'
        )
      )
        continue;
      const start = image.position?.start.offset,
        end = image.position?.end.offset;
      const listStart = list.position?.start.offset,
        listEnd = list.position?.end.offset;
      if (
        ![start, end, listStart, listEnd].every(Number.isInteger) ||
        !/^[\t ]*(?:\r\n|\r|\n)[\t ]*$/.test(source.slice(listEnd, start)) ||
        !source.slice(start, end).endsWith('/>')
      )
        continue;
      const last = list.children[list.children.length - 1],
        paragraph = last.children[0];
      if (paragraph.children.some((child: any) => child.type !== 'text')) continue;
      const paragraphStart = paragraph.position?.start.offset,
        paragraphEnd = paragraph.position?.end.offset;
      // Native Markdown already consumed these escapes and merged their text
      // children. Keep the previous placement rather than mixing legacy modes.
      if (
        !Number.isInteger(paragraphStart) ||
        !Number.isInteger(paragraphEnd) ||
        source.slice(paragraphStart, paragraphEnd).includes('\\')
      )
        continue;
      if (
        list.children.some((item: any) => {
          const from = item.position?.start.offset,
            to = item.children[0].position?.start.offset;
          return (
            !Number.isInteger(from) ||
            !Number.isInteger(to) ||
            !/^\d+\. +$/.test(source.slice(from, to))
          );
        })
      )
        continue;
      const next = tree.children[index + 1];
      const nextStart = next?.position?.start.offset;
      if (next && !Number.isInteger(nextStart)) continue;
      const gap = source.slice(end, next ? nextStart : source.length);
      if (!/^[\t \r\n]*$/.test(gap)) continue;
      // A nonblank tail remains governed by the previous legacy JSX behavior.
      if (
        next &&
        !gap
          .split(/\r\n|\r|\n/)
          .slice(1, -1)
          .some((line: string) => line === '')
      )
        continue;
      paragraph.children.push({ ...image, type: 'mdxJsxTextElement' });
      paragraph.position = { start: paragraph.position.start, end: image.position.end };
      last.position = { start: last.position.start, end: image.position.end };
      list.position = { start: list.position.start, end: image.position.end };
      (file.data.legacyListJsxContinuations ||= new Set()).add(listStart);
      tree.children.splice(index, 1);
      index--;
    }
  };
}
