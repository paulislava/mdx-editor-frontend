/** Detect persisted sources with an incompatible MDX format or requested JSX paragraph mode. */
export function hasLegacyMdx(
  value: unknown,
  options: { legacyTightJsxParagraphs?: boolean } = {}
): boolean {
  const pending: unknown[] = [value];
  const visited = new WeakSet<object>();
  while (pending.length) {
    const node = pending.pop();
    if (node && typeof node === 'object' && !visited.has(node)) {
      visited.add(node);
      if (
        'compiledSource' in node &&
        typeof node.compiledSource === 'string' &&
        'renderedOutput' in node &&
        typeof node.renderedOutput === 'string'
      ) {
        if (!('mdxVersion' in node) || node.mdxVersion !== 3) return true;
        if (typeof options.legacyTightJsxParagraphs === 'boolean') {
          const mode = 'legacyTightJsxParagraphs' in node ? node.legacyTightJsxParagraphs : false;
          if (mode !== options.legacyTightJsxParagraphs) return true;
          if (
            mode === true &&
            (!('legacyTightJsxParagraphsRevision' in node) ||
              node.legacyTightJsxParagraphsRevision !== LEGACY_TIGHT_JSX_PARAGRAPHS_REVISION)
          )
            return true;
        }
      }
      pending.push(...Object.values(node));
    }
  }
  return false;
}
import { LEGACY_TIGHT_JSX_PARAGRAPHS_REVISION } from './sourceMetadata.js';
