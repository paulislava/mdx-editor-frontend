import type { MDXSource } from './types.js';

export const LEGACY_TIGHT_JSX_PARAGRAPHS_REVISION = 9;

/** Metadata for serialized output from either compiler policy (strict or fallback). */
export function getMdxSourceMetadata(
  options: { legacyTightJsxParagraphs?: boolean } = {}
): Pick<MDXSource, 'mdxVersion' | 'legacyTightJsxParagraphs' | 'legacyTightJsxParagraphsRevision'> {
  return {
    mdxVersion: 3,
    legacyTightJsxParagraphs: options.legacyTightJsxParagraphs === true,
    ...(options.legacyTightJsxParagraphs === true
      ? { legacyTightJsxParagraphsRevision: LEGACY_TIGHT_JSX_PARAGRAPHS_REVISION }
      : {}),
  };
}
