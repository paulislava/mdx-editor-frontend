const jsx = (node: any, name?: string) =>
  (node?.type === 'mdxJsxTextElement' || node?.type === 'mdxJsxFlowElement') &&
  (name === undefined || node.name === name);

type LegacyPortalOptions = {
  knownComponents: ReadonlySet<string>;
  adaptedRanges: ReadonlyArray<readonly [number, number]>;
};

/** Restore source-verified layout of Portal JSX content in legacy mode. */
export function remarkLegacyPortalLayout({ knownComponents, adaptedRanges }: LegacyPortalOptions) {
  return (tree: any, file: any) => {
    const source = String(file);
    const raw = (node: any) => {
      const from = node?.position?.start?.offset,
        to = node?.position?.end?.offset;
      return Number.isInteger(from) &&
        Number.isInteger(to) &&
        from >= 0 &&
        to > from &&
        to <= source.length
        ? source.slice(from, to)
        : '';
    };
    const gap = (before: any, after: any) => {
      const start = before?.position?.end?.offset;
      const end = after?.position?.start?.offset;
      return Number.isInteger(start) &&
        Number.isInteger(end) &&
        start >= 0 &&
        start <= end &&
        end <= source.length
        ? source.slice(start, end)
        : '\0';
    };
    const softLine = /^[\t ]*(?:\r\n|\r|\n)[\t ]*$/;
    const tightGap = /^[\t ]*(?:(?:\r\n|\r|\n)[\t ]*)?$/;
    const whitespace = /^[\t \r\n]*$/;
    const safeRootContext = () => {
      if (tree.type !== 'root' || !Array.isArray(tree.children)) return false;
      let cursor = 0;
      for (const child of tree.children) {
        if (
          !raw(child) ||
          child.type === 'mdxjsEsm' ||
          child.position.start.offset < cursor ||
          !whitespace.test(source.slice(cursor, child.position.start.offset))
        )
          return false;
        cursor = child.position.end.offset;
      }
      // Removed HTML comments leave a source gap without a matching AST node.
      return whitespace.test(source.slice(cursor));
    };
    const allowedFrame = (node: any) =>
      jsx(node) &&
      typeof node.name === 'string' &&
      (/^[a-z][a-z\d]*$/.test(node.name) ||
        (/^[A-Z][a-zA-Z\d]*$/.test(node.name) &&
          node.name !== 'MDXLayout' &&
          knownComponents.has(node.name)));
    const textOnly = (p: any) =>
      p?.type === 'paragraph' && p.children?.length === 1 && p.children[0].type === 'text';
    const oneSpace = (node: any) =>
      (node?.type === 'mdxTextExpression' || node?.type === 'mdxFlowExpression') &&
      /^\{["'] ["']\}$/.test(raw(node)) &&
      node.data?.estree?.body?.[0]?.expression?.value === ' ';
    const explicitBreak = (node: any) => jsx(node, 'br') && /^<br[\t ]*\/>$/.test(raw(node));
    const textAnchor = (node: any) =>
      node?.type === 'mdxJsxTextElement' &&
      node.name === 'a' &&
      node.children.length === 1 &&
      node.children[0].type === 'text';
    const flowAnchorLabel = (node: any) => {
      if (node?.type !== 'mdxJsxFlowElement' || node.name !== 'a' || node.children.length !== 1)
        return;
      const paragraph = node.children[0];
      if (textOnly(paragraph)) return paragraph.children[0];
      // GFM auto-links a bare address inside the explicit mailto anchor.
      const link = paragraph.children?.[0];
      const label = link?.children?.[0];
      if (
        paragraph.type === 'paragraph' &&
        paragraph.children.length === 1 &&
        link?.type === 'link' &&
        link.children.length === 1 &&
        label?.type === 'text' &&
        link.url === 'mailto:' + label.value &&
        raw(link) === label.value &&
        node.attributes.some(
          (attr: any) =>
            attr.name === 'href' &&
            typeof attr.value === 'string' &&
            attr.value.startsWith('mailto:')
        )
      )
        return label;
    };
    const jsxWhiteSpace = (value: string) => {
      const lines = value.replace(/\t/g, ' ').split(/\r\n|\r|\n/);
      return lines
        .map((line, index) => {
          const left = index ? line.replace(/^ +/, '') : line;
          return index === lines.length - 1 ? left : left.replace(/ +$/, '');
        })
        .filter(Boolean)
        .join(' ');
    };
    const adaptedAnchor = (node: any) => {
      if (node?.type !== 'mdxTextExpression' || !/^\{<a[\t \r\n]/.test(raw(node))) return false;
      const expression = node.data?.estree?.body?.[0]?.expression;
      return (
        expression?.type === 'JSXElement' &&
        expression.openingElement.name.name === 'a' &&
        expression.children.length === 1 &&
        expression.children[0].type === 'JSXText' &&
        expression.start === node.position.start.offset + 1 &&
        expression.end === node.position.end.offset - 1 &&
        adaptedRanges.some(([start, end]) => start === expression.start && end === expression.end)
      );
    };
    const fontBold = (node: any) =>
      node?.type === 'mdxJsxTextElement' &&
      node.name === 'b' &&
      node.children.length === 1 &&
      node.children[0].type === 'text' &&
      node.attributes.some((attr: any) => attr.name === 'className' && attr.value === 'font-bold');

    const tightProseBody = (node: any) => {
      const [first] = node.children;
      const last = node.children[node.children.length - 1];
      if (!raw(node) || !raw(first) || !raw(last)) return false;
      const opening = source.slice(node.position.start.offset, first.position.start.offset);
      const closing = source.slice(last.position.end.offset, node.position.end.offset);
      const closingTag = closing.lastIndexOf('</');
      return (
        />[\t ]*(?:(?:\r\n|\r|\n)[\t ]*)?$/.test(opening) &&
        closingTag >= 0 &&
        tightGap.test(closing.slice(0, closingTag)) &&
        node.children
          .slice(1)
          .every((child: any, index: number) => tightGap.test(gap(node.children[index], child)))
      );
    };

    const restoreInlineProse = (node: any) => {
      if (!jsx(node) || !['p', 'TextM'].includes(node.name)) return;
      const parts = node.children.flatMap((child: any) =>
        child.type === 'paragraph' ? child.children : [child]
      );
      const hasAnchor = parts.some(
        (part: any) => textAnchor(part) || flowAnchorLabel(part) || adaptedAnchor(part)
      );
      const hasBoldSteps = node.name === 'p' && parts.some(fontBold) && parts.some(explicitBreak);
      // These anchor chains were observed in text with authored NBSPs.
      const hasNonBreakingText = parts.some(
        (part: any) => part.type === 'text' && raw(part).includes('\u00a0')
      );
      if (!(hasAnchor && hasNonBreakingText) && !hasBoldSteps) return;
      if (!tightProseBody(node) || parts.some((part: any) => !raw(part))) return;
      const inline = [];
      for (const [index, part] of parts.entries()) {
        const before = parts[index - 1];
        const after = parts[index + 1];
        const flowLabel = flowAnchorLabel(part);
        if (part.type === 'text') {
          const value = jsxWhiteSpace(part.value);
          if (raw(part).includes('\\') || value !== jsxWhiteSpace(raw(part))) return;
          inline.push({ ...part, value });
        } else if (flowLabel) {
          // Verify the authored join before moving JSX out of a Markdown flow
          // node. A bare paragraph before the link is a different layout.
          if (
            !(
              oneSpace(before) ||
              (before?.type === 'text' && /\u00a0(?:\r\n|\r|\n)?$/.test(raw(before)))
            ) ||
            !softLine.test(gap(before, part))
          )
            return;
          inline.push({
            ...part,
            type: 'mdxJsxTextElement',
            children: [flowLabel],
          });
        } else if (oneSpace(part) || (hasBoldSteps && explicitBreak(part))) {
          inline.push({
            ...part,
            type: oneSpace(part) ? 'mdxTextExpression' : 'mdxJsxTextElement',
          });
        } else if (textAnchor(part) || adaptedAnchor(part) || (hasBoldSteps && fontBold(part))) {
          inline.push(part);
        } else if (
          part.type !== 'break' ||
          node.name !== 'p' ||
          before?.type !== 'text' ||
          !/^[ ]{2,}(?:\r\n|\r|\n)$/.test(raw(part)) ||
          !textAnchor(after) ||
          !after.children[0].value.startsWith(' ')
        ) {
          return;
        }
      }
      node.children = inline;
    };

    const restoreFootnoteDomain = (node: any) => {
      if (!jsx(node, 'TextXS') || node.children.length !== 1 || !tightProseBody(node)) return;
      const [paragraph] = node.children;
      if (paragraph.type !== 'paragraph' || paragraph.children.length !== 3) return;
      const [before, link, after] = paragraph.children;
      const label = link.children?.[0];
      if (
        before.type !== 'text' ||
        !before.value.endsWith('\u00a0') ||
        link.type !== 'link' ||
        link.children.length !== 1 ||
        label?.type !== 'text' ||
        !/^www\.(?:[\w-]+\.)+[a-z]+$/i.test(label.value) ||
        link.url !== 'http://' + label.value ||
        after.type !== 'text' ||
        !after.value.startsWith(',')
      )
        return;
      // GFM sometimes leaves its inferred link and adjacent text unpositioned
      // after NBSP. Use the entire positioned paragraph to prove the literal.
      const body = raw(paragraph);
      const value = jsxWhiteSpace(before.value) + label.value + jsxWhiteSpace(after.value);
      if (body.includes('\\') || value !== jsxWhiteSpace(body)) return;
      node.children = [{ type: 'text', value, position: paragraph.position }];
    };

    const restoreHeadingBadge = (heading: any) => {
      if (!jsx(heading) || !/^h[1-6]$/.test(heading.name)) return;
      const contents =
        heading.children.length === 1 && heading.children[0].type === 'paragraph'
          ? heading.children[0].children
          : heading.children;
      const [before, badge] = contents;
      if (
        contents.length !== 2 ||
        !jsx(badge, 'span') ||
        !badge.attributes.some(
          (attribute: any) =>
            attribute.name === 'className' && attribute.value === 'custom-new-span'
        )
      )
        return;
      if (typeof before?.value === 'string' && before.type === 'text') {
        const tail = /[\t ]*(?:\r\n|\r|\n)[\t ]*$/.exec(raw(before));
        if (
          tail &&
          /^[\t ]*$/.test(gap(before, badge)) &&
          before.value.endsWith(tail[0].replace(/\r\n|\r/g, '\n'))
        )
          before.value = before.value.slice(0, -tail[0].replace(/\r\n|\r/g, '\n').length);
      } else if (textOnly(before) && softLine.test(gap(before, badge))) {
        heading.children = [before.children[0], { ...badge, type: 'mdxJsxTextElement' }];
      }
    };

    const restoreLiteralDashes = (node: any) => {
      if (!jsx(node, 'TextM') || node.children.length !== 1) return;
      const [list] = node.children;
      if (list?.type !== 'list' || list.ordered || list.spread) return;
      const items = list.children;
      if (items.length === 0) return;
      for (let index = 0; index < items.length; index++) {
        const item = items[index];
        if (
          item.type !== 'listItem' ||
          item.spread ||
          item.checked != null ||
          item.children.length !== 1 ||
          !textOnly(item.children[0]) ||
          !/^- [^\r\n]+$/.test(raw(item)) ||
          source.slice(item.position.start.offset, item.children[0].position.start.offset) !==
            '- ' ||
          (index > 0 && !softLine.test(gap(items[index - 1], item)))
        )
          return;
      }
      const before = source.slice(node.position.start.offset, list.position.start.offset);
      const after = source.slice(list.position.end.offset, node.position.end.offset);
      if (
        !/>[\t ]*(?:\r\n|\r|\n)[\t ]*$/.test(before) ||
        !/^[\t ]*(?:\r\n|\r|\n)[\t ]*<\/TextM>$/.test(after)
      )
        return;
      node.children = [
        {
          type: 'text',
          value: items.map((item: any) => '- ' + item.children[0].children[0].value).join(' '),
          position: list.position,
        },
      ];
    };

    const restoreInlineAnchor = (node: any) => {
      if (!jsx(node, 'li') || node.children.length !== 4) return;
      const [first, anchor, space, last] = node.children;
      const authoredSpace =
        first.type === 'paragraph' &&
        first.children.length === 2 &&
        first.children[0].type === 'text' &&
        oneSpace(first.children[1]);
      const nonBreakingSpace =
        textOnly(first) &&
        first.children[0].value.endsWith('\u00a0') &&
        raw(first.children[0]) === first.children[0].value;
      if (
        (!authoredSpace && !nonBreakingSpace) ||
        !jsx(anchor, 'a') ||
        anchor.type !== 'mdxJsxFlowElement' ||
        anchor.children.length !== 1 ||
        !textOnly(anchor.children[0]) ||
        !oneSpace(space) ||
        last.type !== 'paragraph' ||
        !softLine.test(gap(first, anchor)) ||
        gap(anchor, space) !== '' ||
        !softLine.test(gap(space, last))
      )
        return;
      let continuation = last.children;
      if (!textOnly(last)) {
        // For the confirmed two-link form the line between a non-breaking space
        // and the second anchor was consumed by MDX 1 JSX whitespace handling.
        const [text, link, punctuation] = continuation;
        const nbspLine = /\u00a0(?:\r\n|\r|\n)$/;
        if (
          !nonBreakingSpace ||
          continuation.length !== 3 ||
          text.type !== 'text' ||
          !nbspLine.test(text.value) ||
          !nbspLine.test(raw(text)) ||
          link.type !== 'mdxJsxTextElement' ||
          !jsx(link, 'a') ||
          link.children.length !== 1 ||
          link.children[0].type !== 'text' ||
          punctuation.type !== 'text' ||
          punctuation.value !== '.' ||
          !/^[\t ]*$/.test(gap(text, link)) ||
          gap(link, punctuation) !== ''
        )
          return;
        continuation = [
          { ...text, value: text.value.replace(nbspLine, '\u00a0') },
          link,
          punctuation,
        ];
      }
      node.children = [
        ...first.children,
        { ...anchor, type: 'mdxJsxTextElement', children: anchor.children[0].children },
        { ...space, type: 'mdxTextExpression' },
        ...continuation,
      ];
    };

    const walk = (node: any, insideTextL: boolean, safeContext: boolean) => {
      if (!Array.isArray(node.children)) return;
      restoreHeadingBadge(node);
      restoreLiteralDashes(node);
      restoreInlineAnchor(node);
      if (safeContext && allowedFrame(node)) {
        restoreInlineProse(node);
        restoreFootnoteDomain(node);
      }
      const textL = insideTextL || jsx(node, 'TextL');
      if (textL) {
        node.children = node.children.filter((child: any, index: number, siblings: any[]) => {
          const first = siblings[index - 2],
            second = siblings[index - 1],
            label = siblings[index + 1];
          return !(
            child.type === 'break' &&
            /^[ ]{2,}(?:\r\n|\r|\n)[\t ]*$/.test(raw(child)) &&
            explicitBreak(first) &&
            explicitBreak(second) &&
            jsx(label, 'span') &&
            gap(first, second) === '' &&
            gap(second, child) === '' &&
            /^[\t ]*$/.test(gap(child, label))
          );
        });
      }
      const safeChildren = safeContext && (node.type === 'root' || allowedFrame(node));
      node.children.forEach((child: any) => walk(child, textL, safeChildren));
    };
    walk(tree, false, safeRootContext());
  };
}
