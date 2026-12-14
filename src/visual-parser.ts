import { createProcessor } from '@mdx-js/mdx';
import { toMarkdown } from 'mdast-util-to-markdown';
import type { Options } from 'mdast-util-to-markdown';
import remarkGfm from 'remark-gfm';

import { remarkHeadingAnnotations } from './headingAnnotations.js';
import { remarkLegacyDisplayMath } from './legacyDisplayMath.js';
import { remarkLegacyHtmlComments } from './legacyHtmlComments.js';
import { remarkLegacyMalformedText } from './legacyMalformedText.js';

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
  position?: { start: { offset?: number }; end: { offset?: number } };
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
  return processor.parse(source) as VisualMdxNode;
}

export function stringifyVisualMdx(node: VisualMdxNode): string {
  const { toMarkdownExtensions = [] } = processor.data() as { toMarkdownExtensions?: Options[] };
  return toMarkdown(node as Parameters<typeof toMarkdown>[0], {
    extensions: toMarkdownExtensions,
  }).replace(/\n$/, '');
}
