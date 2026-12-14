import type { ElementType } from 'react';

export type MdxComponents = Record<string, any>;
export type MdxProvider = { component: ElementType<any>; props?: Record<string, unknown> };
export type MdxRuntimeOptions = {
  components?: MdxComponents;
  scope?: Record<string, unknown>;
  provider?: MdxProvider;
  contentWrapper?: MdxProvider;
};
export type MDXSource = {
  mdxVersion: 3;
  legacyTightJsxParagraphs?: boolean;
  legacyTightJsxParagraphsRevision?: number;
  renderedOutput: string;
  compiledSource: string;
  styleTag?: string;
  scope?: Record<string, unknown>;
};

export type MdxSource = MDXSource;
