import { createProcessor } from '@mdx-js/mdx';
import { toMarkdown } from 'mdast-util-to-markdown';
import type { Options } from 'mdast-util-to-markdown';
import remarkGfm from 'remark-gfm';

import { remarkHeadingAnnotations } from './headingAnnotations.js';
import { remarkLegacyDisplayMath } from './legacyDisplayMath.js';
import { remarkLegacyHtmlComments } from './legacyHtmlComments.js';
import { remarkLegacyMalformedText } from './legacyMalformedText.js';
import {
  extendLegacyJsxAdaptation,
  restoreOriginalErrorPosition,
  restoreOriginalOffset,
} from './sourceCompatibility.js';

type VisualSourcePoint = { offset?: number; line?: number; column?: number };

export type VisualMdxNode = {
  type: string;
  value?: string;
  children?: VisualMdxNode[];
  depth?: number;
  lang?: string | null;
  meta?: string | null;
  name?: string | null;
  ordered?: boolean | null;
  start?: number | null;
  spread?: boolean | null;
  checked?: boolean | null;
  align?: ('left' | 'center' | 'right' | null)[];
  url?: string;
  title?: string | null;
  alt?: string | null;
  attributes?: { position?: VisualMdxNode['position'] }[];
  position?: { start: VisualSourcePoint; end: VisualSourcePoint };
};

// Parse only. Remark transforms in the render pipeline may trim or move nodes.
const processor = createProcessor({
  remarkPlugins: [
    remarkGfm,
    remarkHeadingAnnotations,
    remarkLegacyHtmlComments,
    remarkLegacyDisplayMath,
    remarkLegacyMalformedText,
  ],
}).freeze();

export function parseVisualMdx(source: string): VisualMdxNode {
  let adapted = source;
  let ranges: Array<[number, number]> = [];
  let insertions: number[] = [];

  for (;;) {
    try {
      const root = processor.parse(adapted) as VisualMdxNode;
      if (!insertions.length) return root;

      function restorePoint(point: VisualSourcePoint) {
        if (point.offset === undefined) return;
        const offset = restoreOriginalOffset(point.offset, insertions);
        const lineStart = point.offset - (point.column ?? 1) + 1;
        if (point.column !== undefined) {
          point.column = offset - restoreOriginalOffset(lineStart, insertions) + 1;
        }
        point.offset = offset;
      }

      function restoreNode(node: Pick<VisualMdxNode, 'position' | 'children' | 'attributes'>) {
        if (node.position) {
          restorePoint(node.position.start);
          restorePoint(node.position.end);
        }
        node.attributes?.forEach(restoreNode);
        node.children?.forEach(restoreNode);
      }

      restoreNode(root);
      return root;
    } catch (error) {
      const wrapped = extendLegacyJsxAdaptation(
        adapted,
        error as Parameters<typeof extendLegacyJsxAdaptation>[1],
        ranges,
        insertions
      );
      if (!wrapped) throw restoreOriginalErrorPosition(error, source, adapted, insertions);
      adapted = wrapped.source;
      ranges = wrapped.ranges;
      insertions = wrapped.insertions;
    }
  }
}

export function stringifyVisualMdx(node: VisualMdxNode): string {
  const { toMarkdownExtensions = [] } = processor.data() as { toMarkdownExtensions?: Options[] };
  return toMarkdown(node as Parameters<typeof toMarkdown>[0], {
    extensions: toMarkdownExtensions,
  }).replace(/\n$/, '');
}
