import { decodeLegacyJsxText } from './sourceCompatibility.js';

/** MDX1 did not add formatting text around loose-list paragraph children. */
export function rehypeLegacyListParagraphWhitespace() {
  return (tree: any, file: any) => {
    const source = String(file);
    const formatting = (child: any) =>
      child.type === 'text' && !child.position && /^[\t \r\n]*[\r\n][\t \r\n]*$/.test(child.value);
    const restoredList = (node: any) =>
      node?.type === 'element' &&
      ['ul', 'ol'].includes(node.tagName) &&
      (file.data.legacyTrailingListBreaks?.has(node.position?.start.offset) ||
        (node.tagName === 'ol' &&
          (file.data.legacyListJsxContinuations?.has(node.position?.start.offset) ||
            file.data.legacyLiteralListContinuations?.has(node.position?.start.offset) ||
            file.data.legacyMixedLooseListContinuations?.has(node.position?.start.offset))));
    const restoredJsx = (node: any) =>
      node?.type === 'mdxJsxFlowElement' &&
      file.data.legacyTitleListContinuations?.has(node.position?.start.offset);
    const singleParagraphList = (node: any) => {
      let paragraph = false,
        continuation = false;
      const rawOf = (child: any): string | null => {
        const start = child.position?.start.offset,
          end = child.position?.end.offset;
        return Number.isInteger(start) &&
          Number.isInteger(end) &&
          start >= 0 &&
          end > start &&
          end <= source.length
          ? source.slice(start, end)
          : null;
      };
      const controls = /[\u0000-\u001f\u007f-\u009f\uFFFD]/;
      const unsafe = (raw: string) =>
        raw.includes('\\') ||
        controls.test(raw) ||
        [...raw.matchAll(/&#(?:([0-9]+)|[xX]([\da-fA-F]+));/g)].some((reference) => {
          const numeric = reference[1] ? Number(reference[1]) : parseInt(reference[2], 16);
          return numeric < 32 || (numeric >= 127 && numeric < 160);
        });
      const inline = (child: any): boolean => {
        const raw = rawOf(child);
        if (raw === null || unsafe(raw)) return false;
        if (child.type === 'text') return !/[*_]/.test(raw) && !controls.test(child.value);
        if (child.type === 'mdxTextExpression') {
          const reference = /^&(?:[A-Za-z][\dA-Za-z]*|#(\d+)|#[xX]([\da-fA-F]+));$/.exec(raw);
          const value = child.data?.estree?.body?.[0]?.expression?.value;
          const numeric = reference?.[1]
            ? Number(reference[1])
            : reference?.[2]
              ? parseInt(reference[2], 16)
              : null;
          return Boolean(
            reference &&
              typeof value === 'string' &&
              !controls.test(value) &&
              (numeric === null || (numeric >= 32 && (numeric < 127 || numeric >= 160)))
          );
        }
        if (child.type !== 'element' || !['strong', 'em', 'a'].includes(child.tagName))
          return false;
        if (child.tagName === 'a') {
          if (
            !raw.startsWith('[') ||
            !raw.endsWith(')') ||
            Object.keys(child.properties || {}).some((key) => !['href', 'title'].includes(key))
          )
            return false;
        } else {
          const delimiter =
            child.tagName === 'strong' ? /^(\*\*|__)/.exec(raw)?.[0] : /^(\*|_)/.exec(raw)?.[0];
          if (
            !delimiter ||
            !raw.endsWith(delimiter) ||
            /[*_]/.test(raw.slice(delimiter.length, -delimiter.length)) ||
            Object.keys(child.properties || {}).length
          )
            return false;
        }
        return child.children.length > 0 && child.children.every(inline);
      };
      const block = (child: any, item: any): boolean => {
        const raw = rawOf(child);
        if (
          child.type !== 'mdxJsxFlowElement' ||
          !child.name ||
          child.children?.length ||
          raw === null ||
          !raw.endsWith('/>') ||
          unsafe(raw) ||
          child.position?.start.column !== item.position?.start.column + 2
        )
          return false;
        return child.attributes.every((attribute: any) => {
          if (attribute.type !== 'mdxJsxAttribute') return false;
          const value = attribute.value;
          if (value === null) return true;
          if (typeof value === 'string') {
            const declared = rawOf(attribute);
            const literal = declared && /^[^=\s]+[\t ]*=[\t ]*(["'])([\s\S]*)\1$/.exec(declared);
            return Boolean(
              literal &&
                !controls.test(value) &&
                (literal[2] === '' ? value === '' : decodeLegacyJsxText(literal[2]) === value)
            );
          }
          const body = value.data?.estree?.body;
          const expression = body?.[0]?.expression;
          return (
            value.type === 'mdxJsxAttributeValueExpression' &&
            body?.length === 1 &&
            expression?.type === 'Literal' &&
            (expression.value === null ||
              ['string', 'number', 'boolean'].includes(typeof expression.value))
          );
        });
      };
      const list = (element: any): boolean => {
        const raw = rawOf(element);
        if (
          element.type !== 'element' ||
          !['ul', 'ol'].includes(element.tagName) ||
          element.properties?.className?.length ||
          raw === null ||
          !/^(?:[-+*] |\d+\. )/.test(raw)
        )
          return false;
        const items = element.children.filter((child: any) => !formatting(child));
        return (
          items.length > 0 &&
          items.every((item: any) => {
            const rawItem = rawOf(item);
            if (
              item.type !== 'element' ||
              item.tagName !== 'li' ||
              item.properties?.className?.length ||
              rawItem === null ||
              !/^(?:[-+*] |\d+\. )/.test(rawItem)
            )
              return false;
            const children = item.children.filter((child: any) => !formatting(child));
            if (
              !children.length ||
              children.filter((child: any) => child.type === 'element' && child.tagName === 'p')
                .length > 1
            )
              return false;
            return children.every((child: any) => {
              if (inline(child)) return true;
              if (
                child.type === 'element' &&
                child.tagName === 'p' &&
                !Object.keys(child.properties || {}).length
              ) {
                paragraph = true;
                return child.children.length > 0 && child.children.every(inline);
              }
              if (block(child, item)) {
                continuation = true;
                return true;
              }
              if (child.type === 'element' && ['ul', 'ol'].includes(child.tagName)) {
                continuation = true;
                return list(child);
              }
              return false;
            });
          })
        );
      };
      return list(node) && paragraph && continuation;
    };
    const plainNestedList = (node: any) => {
      let nested = false,
        paragraph = false;
      const inline = (child: any) => {
        const start = child.position?.start.offset,
          end = child.position?.end.offset;
        if (!Number.isInteger(start) || !Number.isInteger(end)) return false;
        const raw = source.slice(start, end);
        if (child.type === 'text') return !raw.includes('\\');
        const reference = /^&(?:[A-Za-z][\dA-Za-z]*|#(\d+)|#[xX]([\da-fA-F]+));$/.exec(raw);
        const value = child.data?.estree?.body?.[0]?.expression?.value;
        const numeric = reference?.[1]
          ? Number(reference[1])
          : reference?.[2]
            ? parseInt(reference[2], 16)
            : null;
        return (
          child.type === 'mdxTextExpression' &&
          reference &&
          typeof value === 'string' &&
          !/[\u0000-\u001f\u007f-\u009f\uFFFD]/.test(value) &&
          (numeric === null || (numeric >= 32 && (numeric < 127 || numeric >= 160)))
        );
      };
      const list = (element: any, depth = 0): boolean => {
        if (
          element.type !== 'element' ||
          !['ul', 'ol'].includes(element.tagName) ||
          element.properties?.className?.length ||
          !Number.isInteger(element.position?.start.offset) ||
          !/^(?:[-+*] |\d+\. )/.test(source.slice(element.position.start.offset))
        )
          return false;
        if (depth) nested = true;
        const items = element.children.filter((child: any) => !formatting(child));
        return (
          items.length > 0 &&
          items.every(
            (item: any) =>
              item.type === 'element' &&
              item.tagName === 'li' &&
              !item.properties?.className?.length &&
              item.children
                .filter((child: any) => !formatting(child))
                .every((child: any) => {
                  if (inline(child)) return true;
                  if (child.type !== 'element') return false;
                  if (child.tagName === 'p' && !child.properties?.className?.length) {
                    if (depth) return false;
                    paragraph = true;
                    return child.children.every(inline);
                  }
                  return list(child, depth + 1);
                })
          )
        );
      };
      return list(node) && nested && paragraph;
    };
    const flatLooseList = (node: any) => {
      const controls = /[\u0000-\u001f\u007f-\u009f\uFFFD]/;
      const rawOf = (child: any): string | null => {
        const start = child.position?.start.offset,
          end = child.position?.end.offset;
        return Number.isInteger(start) &&
          Number.isInteger(end) &&
          start >= 0 &&
          end > start &&
          end <= source.length
          ? source.slice(start, end)
          : null;
      };
      const decoded = (raw: string, value: any) => {
        if (typeof value !== 'string' || controls.test(value)) return false;
        for (let index = 0; index < raw.length; index++) {
          if (raw[index] !== '&') continue;
          const reference = /^&(?:[A-Za-z][\dA-Za-z]*|#\d+|#[xX][\da-fA-F]+);/.exec(
            raw.slice(index)
          )?.[0];
          if (!reference || decodeLegacyJsxText(reference) === reference) return false;
          index += reference.length - 1;
        }
        return raw === '' ? value === '' : decodeLegacyJsxText(raw) === value;
      };
      const inline = (child: any): boolean => {
        const raw = rawOf(child);
        if (raw === null || controls.test(raw) || /[\\\x60]/.test(raw)) return false;
        if (child.type === 'text') return !/[&*_\[\]]/.test(raw) && raw === child.value;
        if (child.type === 'mdxTextExpression')
          return (
            /^&(?:[A-Za-z][\dA-Za-z]*|#\d+|#[xX][\da-fA-F]+);$/.test(raw) &&
            decoded(raw, child.data?.estree?.body?.[0]?.expression?.value)
          );
        if (child.type !== 'element' || !['strong', 'em', 'a'].includes(child.tagName))
          return false;
        if (child.tagName === 'a') {
          const link = /^\[([^\[\]\r\n]*)\]\(([^ \t\r\n()]*)(?: +"([^"\r\n]*)")?\)$/.exec(raw);
          if (
            !link ||
            Object.keys(child.properties || {}).some((key) => !['href', 'title'].includes(key)) ||
            !decoded(link[2], child.properties.href) ||
            (link[3] === undefined
              ? child.properties.title !== undefined
              : !decoded(link[3], child.properties.title))
          )
            return false;
        } else {
          const delimiter =
            child.tagName === 'strong' ? /^(\*\*|__)/.exec(raw)?.[0] : /^(\*|_)/.exec(raw)?.[0];
          if (
            !delimiter ||
            !raw.endsWith(delimiter) ||
            /[*_]/.test(raw.slice(delimiter.length, -delimiter.length)) ||
            Object.keys(child.properties || {}).length
          )
            return false;
        }
        return child.children.length > 0 && child.children.every(inline);
      };
      if (
        node.type !== 'element' ||
        !['ul', 'ol'].includes(node.tagName) ||
        Object.keys(node.properties || {}).some((key) => key !== 'start') ||
        rawOf(node) === null
      )
        return false;
      const items = node.children.filter((child: any) => !formatting(child));
      // MDX 1 treats a four-space continuation under these strong headings
      // as a normal paragraph with two authored leading spaces.
      const strongContinuations =
        node.tagName === 'ul' &&
        items.every((item: any) => {
          if (item.type !== 'element' || item.tagName !== 'li') return false;
          const [heading, body, ...rest] = item.children.filter((child: any) => !formatting(child));
          const [strong, ...inlineSiblings] = heading?.children || [];
          const start = body?.position?.start;
          return (
            heading?.tagName === 'p' &&
            strong?.tagName === 'strong' &&
            !inlineSiblings.length &&
            body?.tagName === 'p' &&
            !rest.length &&
            body.children?.[0]?.type === 'text' &&
            start?.column === 5 &&
            source.slice(start.offset - 4, start.offset) === '    '
          );
        });
      const pending: Array<() => void> = [];
      const textOf = (child: any): string =>
        child.type === 'text'
          ? child.value
          : child.type === 'mdxTextExpression'
            ? child.data.estree.body[0].expression.value
            : child.children.map(textOf).join('');
      let multiple = false;
      for (const item of items) {
        const rawItem = rawOf(item);
        if (
          item.type !== 'element' ||
          item.tagName !== 'li' ||
          Object.keys(item.properties || {}).length ||
          rawItem === null ||
          !/^(?:[-+*] |\d+\. )/.test(rawItem)
        )
          return false;
        const paragraphs = item.children.filter((child: any) => !formatting(child));
        if (!paragraphs.length) return false;
        if (paragraphs.length > 1) multiple = true;
        const marker = /^(?:[-+*] +|\d+\. +)/.exec(rawItem)![0];
        const indent = node.tagName === 'ul' ? 2 : Math.max(4, marker.length);
        for (const paragraph of paragraphs) {
          const raw = rawOf(paragraph);
          if (
            paragraph.type !== 'element' ||
            paragraph.tagName !== 'p' ||
            Object.keys(paragraph.properties || {}).length ||
            raw === null ||
            controls.test(raw) ||
            paragraph.position.start.line !== paragraph.position.end.line ||
            paragraph.position.end.column - paragraph.position.start.column !== raw.length ||
            !paragraph.children.length ||
            !paragraph.children.every(inline) ||
            !textOf(paragraph).trim() ||
            (paragraph !== paragraphs[0] &&
              paragraph.position.start.column !==
                item.position.start.column + indent + (strongContinuations ? 2 : 0))
          )
            return false;
          if (strongContinuations && paragraph !== paragraphs[0])
            pending.push(() => {
              const first = paragraph.children[0];
              first.value = '  ' + first.value;
              first.position = {
                ...first.position,
                start: {
                  ...first.position.start,
                  offset: first.position.start.offset - 2,
                  column: first.position.start.column - 2,
                },
              };
            });
          // Native Markdown omits final authored spaces from the last inline
          // child, but keeps their original range on the paragraph.
          const last = paragraph.children[paragraph.children.length - 1];
          const end = last.position.end.offset,
            paragraphEnd = paragraph.position.end.offset;
          if (end > paragraphEnd) return false;
          const trailing = source.slice(end, paragraphEnd);
          if (!/^ {0,2}$/.test(trailing)) return false;
          if (trailing)
            pending.push(() => {
              if (last.type === 'text') {
                last.value += trailing;
                last.position = { ...last.position, end: { ...paragraph.position.end } };
              } else
                paragraph.children.push({
                  type: 'text',
                  value: trailing,
                  position: {
                    start: { ...last.position.end },
                    end: { ...paragraph.position.end },
                  },
                });
            });
        }
      }
      if (!multiple) return false;
      pending.forEach((restore) => restore());
      return true;
    };
    const stripListFormatting = (node: any) => {
      if (node.type !== 'element' || !['ul', 'ol', 'li'].includes(node.tagName)) return;
      node.children = node.children.filter((child: any) => !formatting(child));
      node.children.forEach(stripListFormatting);
    };
    const restoreCalculationItem = (node: any) => {
      if (node.type !== 'element' || node.tagName !== 'ol' || node.position?.start.column !== 1)
        return;
      const items = node.children.filter((child: any) => !formatting(child));
      if (
        items.length !== 3 ||
        items.some(
          (item: any, index: number) =>
            item.type !== 'element' ||
            item.tagName !== 'li' ||
            item.position?.start.column !== 1 ||
            source.slice(item.position.start.offset, item.position.start.offset + 3) !==
              `${index + 1}. `
        )
      )
        return;

      const blocks = (item: any) => item.children.filter((child: any) => !formatting(child));
      const isParagraph = (child: any) => child?.type === 'element' && child.tagName === 'p';
      const isIndentedJsx = (child: any, name: string) =>
        child?.type === 'mdxJsxFlowElement' &&
        child.name === name &&
        child.position?.start.column === 5;
      const [startup, yearly, income] = items.map(blocks);
      const hasExpenseTable = (children: any[]) =>
        children.length === 2 &&
        isParagraph(children[0]) &&
        isIndentedJsx(children[1], 'TariffsTable');
      // Help renders paragraphs inside an ordered item inline, so the generated
      // separators change spacing where the calculation has adjacent paragraphs.
      if (
        hasExpenseTable(startup) &&
        hasExpenseTable(yearly) &&
        income.length === 6 &&
        isIndentedJsx(income[2], 'Admonition') &&
        isIndentedJsx(income[5], 'TariffsTable') &&
        [income[0], income[1], income[3], income[4]].every(isParagraph)
      )
        stripListFormatting(items[2]);
    };
    const changelogList = (node: any) => {
      const isTag = (child: any, tag: string) =>
        child?.type === 'element' &&
        child.tagName === tag &&
        !Object.keys(child.properties || {}).length;
      const visible = (child: any): any[] =>
        (child.children || []).filter((part: any) => !formatting(part));
      const startsWithBullet = (item: any, paragraph: any) => {
        const from = item.position?.start;
        const to = paragraph?.position?.start;
        return (
          isTag(item, 'li') &&
          isTag(paragraph, 'p') &&
          Number.isInteger(from?.offset) &&
          Number.isInteger(to?.offset) &&
          from.line === to.line &&
          source.slice(from.offset, to.offset) === '* '
        );
      };
      if (!isTag(node, 'ul') || node.position?.start.column !== 1) return false;
      const items = visible(node);
      if (items.length < 2) return false;
      const blocks = items.map(visible);
      if (!items.every((item, index) => startsWithBullet(item, blocks[index][0]))) return false;

      // The changelog inserts LinkIconList directly after the final bullet,
      // and both compilers keep it in the item after its inline paragraph.
      const last = blocks[blocks.length - 1];
      const iconList = last[1];
      if (
        last.length === 2 &&
        iconList?.type === 'mdxJsxFlowElement' &&
        iconList.name === 'LinkIconList' &&
        !iconList.children?.length &&
        iconList.position?.start.column === 1 &&
        /^\r?\n$/.test(source.slice(last[0].position.end.offset, iconList.position.start.offset)) &&
        blocks.slice(0, -1).every((children) => children.length === 1)
      )
        return true;

      const isImage = (child: any) =>
        child?.type === 'mdxJsxFlowElement' &&
        child.name === 'Image' &&
        !child.children?.length &&
        child.position?.start.column === 3 &&
        child.position.start.line === child.position.end.line;
      // Illustrated release notes have two strong-led bullets with images,
      // and the second contains the nested list of prompt examples.
      if (
        blocks.length !== 2 ||
        blocks[0].length !== 2 ||
        blocks[1].length !== 3 ||
        !blocks.every(([paragraph]) => isTag(paragraph.children[0], 'strong')) ||
        !isImage(blocks[0][1]) ||
        !isImage(blocks[1][2])
      )
        return false;
      const nested = blocks[1][1];
      if (!isTag(nested, 'ul') || nested.position?.start.column !== 6) return false;
      const nestedItems = visible(nested);
      return (
        nestedItems.length > 1 &&
        nestedItems.every((item) => {
          const paragraphs = visible(item);
          return (
            startsWithBullet(item, paragraphs[0]) &&
            item.position.start.column === 6 &&
            paragraphs.length <= 2 &&
            paragraphs.every((part) => isTag(part, 'p'))
          );
        })
      );
    };
    // Restrict the additional loose-list case to source-proven Markdown items
    // with plain paragraphs and a leading strong span. Never touch JSX lists.
    const repairStrongParagraphList = (node: any) => {
      if (node?.type !== 'element' || !['ul', 'ol'].includes(node.tagName)) return;
      const start = node.position?.start.offset;
      if (!Number.isInteger(start)) return;
      const lineStart = source.lastIndexOf('\n', start - 1) + 1;
      if (!/^ *$/.test(source.slice(lineStart, start))) return;
      const items = node.children.filter((child: any) => !formatting(child));
      if (!items.length) return;
      const pending: Array<() => void> = [];
      let qualified = false;
      const safeText = (child: any): boolean => {
        const from = child.position?.start.offset,
          to = child.position?.end.offset;
        if (![from, to].every(Number.isInteger)) return false;
        const raw = source.slice(from, to);
        if (child.type === 'text')
          return (
            raw === child.value &&
            !/[\\`*_\[\]\u0000-\u001f\u007f-\u009f]/.test(raw) &&
            !raw.replace(/[A-Za-z]&[A-Za-z](?=\s|$)/g, '').includes('&')
          );
        if (
          child.type !== 'element' ||
          child.tagName !== 'strong' ||
          Object.keys(child.properties || {}).length
        )
          return false;
        const delimiter = /^(\*\*|__)/.exec(raw)?.[0];
        return Boolean(
          delimiter &&
            raw.endsWith(delimiter) &&
            child.children.length &&
            child.children.every(safeText)
        );
      };
      for (const item of items) {
        const from = item.position?.start.offset,
          content = item.children?.find((child: any) => !formatting(child));
        const contentStart = content?.position?.start.offset;
        if (
          item.type !== 'element' ||
          item.tagName !== 'li' ||
          Object.keys(item.properties || {}).length ||
          ![from, contentStart].every(Number.isInteger)
        )
          return;
        const marker = source.slice(from, contentStart);
        if (!/^(?:[-+*] |\d+\. )$/.test(marker)) return;
        const paragraphs = item.children.filter((child: any) => !formatting(child));
        if (!paragraphs.length) return;
        if (paragraphs.length > 1 && paragraphs[0].children?.[0]?.tagName === 'strong')
          qualified = true;
        const baseIndent = node.tagName === 'ul' ? 2 : Math.max(4, marker.length);
        for (const [index, paragraph] of paragraphs.entries()) {
          if (
            paragraph.type !== 'element' ||
            paragraph.tagName !== 'p' ||
            Object.keys(paragraph.properties || {}).length ||
            paragraph.position?.start.line !== paragraph.position?.end.line ||
            !paragraph.children?.length ||
            !paragraph.children.every(safeText)
          )
            return;
          if (index === 0) continue;
          const offset = paragraph.position.start.offset,
            paragraphLine = source.lastIndexOf('\n', offset - 1) + 1,
            prefix = source.slice(paragraphLine, offset),
            relativeIndent = paragraph.position.start.column - item.position.start.column,
            extra = Math.max(0, relativeIndent - baseIndent);
          if (
            !/^ *$/.test(prefix) ||
            relativeIndent < marker.length ||
            extra > 3 ||
            paragraph.children[0].type !== 'text'
          )
            return;
          if (extra)
            pending.push(() => {
              const first = paragraph.children[0];
              first.value = ' '.repeat(extra) + first.value;
              first.position = {
                ...first.position,
                start: {
                  ...first.position.start,
                  offset: first.position.start.offset - extra,
                  column: first.position.start.column - extra,
                },
              };
            });
        }
      }
      if (!qualified) return;
      pending.forEach((apply) => apply());
      for (const item of items)
        item.children = item.children.filter((child: any) => !formatting(child));
    };
    const walk = (node: any, parent?: any) => {
      if (
        parent?.type === 'root' &&
        node.type === 'element' &&
        node.tagName === 'ol' &&
        file.data.legacyCommentListContinuations?.has(node.position?.start.offset)
      )
        node.children = node.children.filter((child: any) => !formatting(child));
      // Only remove generated separators in a proven supported Markdown tree.
      // Positioned text, paragraph content and all unsupported trees stay intact.
      const nestedList =
        parent?.type === 'root' && (singleParagraphList(node) || plainNestedList(node));
      const looseList = parent?.type === 'root' && !nestedList && flatLooseList(node);
      if (nestedList || looseList || (parent?.type === 'root' && changelogList(node)))
        stripListFormatting(node);
      if (parent?.type === 'root') restoreCalculationItem(node);
      if (!looseList) repairStrongParagraphList(node);
      if (parent?.type === 'root' && restoredList(node)) {
        node.children = node.children.filter((child: any) => !formatting(child));
        for (const item of node.children)
          if (item.type === 'element' && item.tagName === 'li')
            item.children = item.children.filter((child: any) => !formatting(child));
      }
      if (node.type === 'root') {
        node.children = node.children.filter(
          (child: any, index: number, children: any[]) =>
            !formatting(child) ||
            (!restoredList(children[index - 1]) &&
              !restoredList(children[index + 1]) &&
              !restoredJsx(children[index - 1]) &&
              !restoredJsx(children[index + 1]))
        );
      }
      if (
        parent?.type === 'root' &&
        node.type === 'element' &&
        ['ul', 'ol'].includes(node.tagName) &&
        !node.properties?.className?.length &&
        Number.isInteger(node.position?.start.offset) &&
        /^(?:[-+*] |\d+\. )/.test(source.slice(node.position?.start.offset)) &&
        node.children
          ?.filter((child: any) => !formatting(child))
          .every(
            (item: any) =>
              item.type === 'element' &&
              item.tagName === 'li' &&
              !item.properties?.className?.length &&
              item.children.filter((child: any) => !formatting(child)).length === 1 &&
              item.children.some((child: any) => child.type === 'element' && child.tagName === 'p')
          )
      ) {
        for (const item of node.children.filter((child: any) => child.tagName === 'li'))
          item.children = item.children.filter((child: any) => !formatting(child));
      }
      for (const child of node.children || []) walk(child, node);
    };
    walk(tree);
  };
}
