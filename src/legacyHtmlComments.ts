/** Recognize legacy HTML comments only where the Markdown parser accepts content. */
export function remarkLegacyHtmlComments(this: any, options: { legacyLists?: boolean } = {}) {
  const data = this.data();
  (data.micromarkExtensions || (data.micromarkExtensions = [])).push({
    flow: { 60: { name: 'mdxLegacyHtmlComment', tokenize, concrete: true } },
    text: { 60: { name: 'mdxLegacyHtmlComment', tokenize } },
  });
  (data.fromMarkdownExtensions || (data.fromMarkdownExtensions = [])).push({
    enter: {
      mdxLegacyHtmlComment(this: any, token: any) {
        this.enter({ type: 'mdxLegacyHtmlComment' }, token);
      },
    },
    exit: {
      mdxLegacyHtmlComment(this: any, token: any) {
        this.exit(token);
      },
    },
  });
  return (tree: any, file: any) => {
    if (options.legacyLists) restoreCommentLists(tree, file);
    const walk = (node: any) => {
      if (!node.children) return;
      node.children = node.children.filter((child: any) => child.type !== 'mdxLegacyHtmlComment');
      for (const child of node.children) walk(child);
      node.children = node.children.filter(
        (child: any) => child.type !== 'paragraph' || child.children.length
      );
    };
    walk(tree);
  };
}

/** A standalone HTML comment did not terminate a tight ordered list in MDX1. */
function restoreCommentLists(tree: any, file: any) {
  if (tree.type !== 'root') return;
  const source = String(file);
  const rawOf = (node: any): string | null => {
    const start = node.position?.start.offset,
      end = node.position?.end.offset;
    return [start, end].every(Number.isInteger) && start >= 0 && end > start && end <= source.length
      ? source.slice(start, end)
      : null;
  };
  const unsafe = (raw: string) =>
    /[\\\u0000-\u001f\u007f-\u009f\uFFFD]/.test(raw) ||
    [...raw.matchAll(/&#(?:(\d+)|[xX]([\da-fA-F]+));/g)].some((reference) => {
      const code = reference[1] ? Number(reference[1]) : parseInt(reference[2], 16);
      return code < 32 || (code >= 127 && code < 160);
    });
  const inline = (node: any): boolean => {
    const raw = rawOf(node);
    if (raw === null || unsafe(raw)) return false;
    if (node.type === 'text') return !/[*_]/.test(raw) && !unsafe(node.value);
    if (node.type === 'inlineCode') return raw === '`' + node.value + '`' && !unsafe(node.value);
    if (!['strong', 'emphasis', 'link'].includes(node.type)) return false;
    if (node.type === 'link') {
      if (!raw.startsWith('[') || !raw.endsWith(')')) return false;
    } else {
      const delimiter =
        node.type === 'strong' ? /^(\*\*|__)/.exec(raw)?.[0] : /^(\*|_)/.exec(raw)?.[0];
      if (
        !delimiter ||
        !raw.endsWith(delimiter) ||
        /[*_]/.test(raw.slice(delimiter.length, -delimiter.length))
      )
        return false;
    }
    return node.children.length > 0 && node.children.every(inline);
  };
  const list = (node: any, root = false): boolean => {
    const raw = rawOf(node);
    if (
      node.type !== 'list' ||
      node.spread ||
      (root && (!node.ordered || node.position?.start.column !== 1)) ||
      raw === null ||
      !(node.ordered ? /^\d+\. / : /^[-+*] /).test(raw)
    )
      return false;
    return (
      node.children.length > 0 &&
      node.children.every((item: any) => {
        const raw = rawOf(item);
        return (
          item.type === 'listItem' &&
          !item.spread &&
          item.checked == null &&
          raw !== null &&
          (node.ordered ? /^\d+\. / : /^[-+*] /).test(raw) &&
          item.children[0]?.type === 'paragraph' &&
          item.children[0].children.every(inline) &&
          item.children.slice(1).every((child: any) => list(child))
        );
      })
    );
  };
  const adjacent = (before: any, after: any) =>
    Number.isInteger(before.position?.end.offset) &&
    Number.isInteger(after.position?.start.offset) &&
    /^(?:\r\n|\r|\n)$/.test(source.slice(before.position.end.offset, after.position.start.offset));
  const selfClosingLeaf = (node: any) => {
    if (node?.type !== 'mdxJsxFlowElement' || node.children?.length) return false;
    const raw = rawOf(node);
    return raw === null || raw.endsWith('/>');
  };
  for (let index = 0; index < tree.children.length; index++) {
    const first = tree.children[index];
    if (first.type !== 'list' || !first.ordered) continue;
    let cursor = index,
      valid = true;
    const lists = [first];
    while (tree.children[cursor + 1]?.type === 'mdxLegacyHtmlComment') {
      let previous = tree.children[cursor];
      while (tree.children[cursor + 1]?.type === 'mdxLegacyHtmlComment') {
        const comment = tree.children[++cursor],
          raw = rawOf(comment);
        valid =
          valid &&
          adjacent(previous, comment) &&
          comment.position?.start.column === 1 &&
          raw !== null &&
          /^<!--[\s\S]*-->$/.test(raw);
        previous = comment;
      }
      const after = tree.children[cursor + 1];
      if (after?.type !== 'list' || !after.ordered) {
        valid = false;
        break;
      }
      valid =
        valid &&
        adjacent(previous, after) &&
        after.start === lists.at(-1).start + lists.at(-1).children.length;
      lists.push(after);
      cursor++;
    }
    if (
      lists.length < 2 ||
      !valid ||
      tree.children[index - 1]?.type === 'list' ||
      tree.children[cursor + 1]?.type === 'list' ||
      // Merging must not remove the adjacent-list guard of a later JSX pass.
      selfClosingLeaf(tree.children[index - 1]) ||
      selfClosingLeaf(tree.children[cursor + 1]) ||
      !lists.every((node) => list(node, true))
    ) {
      index = cursor;
      continue;
    }
    const merged = {
      ...first,
      children: lists.flatMap((node) => node.children),
      position: { start: first.position.start, end: lists.at(-1).position.end },
    };
    (file.data.legacyCommentListContinuations ||= new Set()).add(first.position.start.offset);
    tree.children.splice(index, cursor - index + 1, merged);
  }
}

function tokenize(effects: any, ok: any, nok: any) {
  const opening = '<!--';
  let index = 0;
  let dashes = 0;
  return start;
  function start(code: number | null): any {
    effects.enter('mdxLegacyHtmlComment');
    effects.enter('mdxLegacyHtmlCommentData');
    return open(code);
  }
  function open(code: number | null): any {
    if (code !== opening.charCodeAt(index)) return nok(code);
    consume(code);
    index += 1;
    return index === opening.length ? content : open;
  }
  function content(code: number | null): any {
    if (code === null) return nok(code);
    consume(code);
    if (code === 62 && dashes >= 2) {
      effects.exit('mdxLegacyHtmlCommentData');
      effects.exit('mdxLegacyHtmlComment');
      return ok;
    }
    dashes = code === 45 ? dashes + 1 : 0;
    return content;
  }
  function consume(code: number) {
    if (code < -2) {
      effects.exit('mdxLegacyHtmlCommentData');
      effects.enter('lineEnding');
      effects.consume(code);
      effects.exit('lineEnding');
      effects.enter('mdxLegacyHtmlCommentData');
    } else effects.consume(code);
  }
}
