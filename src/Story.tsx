import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { compileMdx as compileMdxSource } from './compiler.js';
import { createMdxElement } from './runtime.js';
import type { MDXComponents } from 'mdx/types';
import { StoryFn } from '@storybook/react';
import { Node } from 'unist';
import { visit } from 'unist-util-visit';

const MissingComponent = ({ originalName }: { originalName: string }) => (
  <span title="Компонент не найден">{originalName}</span>
);

type Position = {
  _bufferIndex?: number;
  _index?: number;
  line: number;
  column: number;
  offset?: number;
};

export type MdxRenderError = {
  column?: number;
  file?: string;
  message: string;
  line?: number;
  name?: string;
  place?:
    | Position
    | {
        start: Position;
        end: Position;
      };
  reason?: string;
  ruleId?: string;
  source?: string;
  url?: string;
  type?: 'error' | 'warning' | 'hint';
};

type ReactNode = Node & {
  name: string;
  attributes: any[];
};

type PreviewRequest = {
  source: string;
  fromEditor: boolean;
  batch: boolean;
  validation?: { id: string; origin: string };
};

const reportDiagnostics = (request: PreviewRequest, diagnostics: MdxRenderError[]) => {
  if (request.validation) {
    window.parent.postMessage(
      {
        mdxValidationId: request.validation.id,
        mdxSource: request.source,
        mdxDiagnostics: diagnostics,
      },
      request.validation.origin
    );
  } else if (request.batch) {
    window.parent.postMessage({ mdxSource: request.source, mdxDiagnostics: diagnostics }, '*');
  } else if (request.fromEditor || window.parent === window) {
    diagnostics.forEach((diagnostic) => {
      window.parent.postMessage({ mdxError: JSON.stringify(diagnostic) }, '*');
    });
  }
};

const toRenderError = (error: unknown): MdxRenderError =>
  error instanceof Error ? { ...error, message: error.message } : { message: String(error) };

const pluginReplaceMissingComponents = (
  knownComponents: Record<string, any>,
  diagnostics: MdxRenderError[]
) => {
  return (tree: ReactNode, file: any) => {
    const isMissing = (name: string | undefined, node: any) => {
      if (
        !name ||
        /^[a-z]/.test(name) ||
        name in knownComponents ||
        file.data.mdxLocalBindings?.get(node)?.has(name.split('.')[0])
      )
        return false;
      let namespace: any = knownComponents;
      for (const segment of name.split('.')) {
        if (
          !namespace ||
          !['object', 'function'].includes(typeof namespace) ||
          !(segment in namespace)
        )
          return true;
        namespace = namespace[segment];
      }
      return false;
    };
    const warn = (name: string, position: any) => {
      const original = file.data.mdxOriginalPosition?.(position) || position;
      diagnostics.push({
        message: `Компонент "${name}" не найден в списке доступных компонентов и заменен на заглушку`,
        place: original,
        ruleId: 'missing-component',
        type: 'warning',
        source: 'missingComponents',
        line: original?.start?.line,
        column: original?.start?.column,
      });
    };
    const jsxName = (name: any): string | undefined => {
      if (name?.type === 'JSXIdentifier') return name.name;
      if (name?.type === 'JSXMemberExpression')
        return `${jsxName(name.object)}.${jsxName(name.property)}`;
      return undefined;
    };
    const walkExpression = (node: any) => {
      if (node?.type === 'JSXElement') {
        const name = jsxName(node.openingElement.name);
        if (name && isMissing(name, node)) {
          const position = node.loc && {
            start: { ...node.loc.start, column: node.loc.start.column + 1 },
            end: { ...node.loc.end, column: node.loc.end.column + 1 },
          };
          warn(name, position);
          node.openingElement.name = { type: 'JSXIdentifier', name: 'MissingComponent' };
          if (node.closingElement)
            node.closingElement.name = { type: 'JSXIdentifier', name: 'MissingComponent' };
          node.openingElement.attributes.push({
            type: 'JSXAttribute',
            name: { type: 'JSXIdentifier', name: 'originalName' },
            value: { type: 'Literal', value: name },
          });
        }
      }
      for (const [key, value] of Object.entries(node || {})) {
        if (key === 'loc' || key === 'position' || key === 'comments') continue;
        if (Array.isArray(value))
          value.forEach((child) => {
            if (child?.type) walkExpression(child);
          });
        else if ((value as any)?.type) walkExpression(value);
      }
    };
    visit(tree, (node: any) => {
      if (
        (node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') &&
        isMissing(node.name, node)
      ) {
        const name = node.name;
        warn(name, node.position);
        node.name = 'MissingComponent';
        node.attributes = node.attributes || [];
        node.attributes.push({ type: 'mdxJsxAttribute', name: 'originalName', value: name });
      }
      if (node.data?.estree) walkExpression(node.data.estree);
      for (const attribute of node.attributes || []) {
        if (attribute.data?.estree) walkExpression(attribute.data.estree);
        if (attribute.value?.data?.estree) walkExpression(attribute.value.data.estree);
      }
    });
  };
};

type MdxWithBoundaryProps = {
  onRenderComplete?: () => void;
  onRenderError: (error: Error) => void;
  Mdx: React.ReactNode;
  SectionComp: React.ComponentType<any>;
  sectionProps: any;
  sectionPropsWhite: any;
};

type MdxWithBoundaryState = {
  error?: Error;
};

function ReportRenderComplete({ onComplete }: { onComplete: () => void }) {
  useEffect(() => {
    // Let the error boundary handle commit errors before reporting success.
    const timer = window.setTimeout(onComplete, 0);
    return () => window.clearTimeout(timer);
  }, [onComplete]);

  return null;
}

class MdxWithBoundary extends React.Component<MdxWithBoundaryProps, MdxWithBoundaryState> {
  constructor(props: MdxWithBoundaryProps) {
    super(props);

    this.state = { error: undefined };
  }

  componentDidUpdate(prevProps: MdxWithBoundaryProps) {
    if (prevProps.Mdx !== this.props.Mdx && this.state.error) {
      this.setState((state) => ({ ...state, error: undefined }));
    }
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    this.props.onRenderError(error);
  }

  render() {
    if (this.state.error) {
      return (
        <div>
          <h1>Ошибка при рендеринге MDX</h1>
          <pre>{this.state.error.message}</pre>
        </div>
      );
    }

    const { Mdx, SectionComp, sectionProps, sectionPropsWhite, onRenderComplete } = this.props;

    return (
      <>
        <SectionComp {...sectionProps}>{Mdx}</SectionComp>
        <SectionComp white {...sectionPropsWhite}>
          {Mdx}
        </SectionComp>
        {onRenderComplete && <ReportRenderComplete onComplete={onRenderComplete} />}
      </>
    );
  }
}

export function getTemplate<SectionProps extends Record<string, any>>(
  components: MDXComponents,
  SectionComp: React.ComponentType<SectionProps>,
  sectionPropsGetter?: (white: boolean, props: any) => SectionProps
): StoryFn<{ source: string }> {
  return ({ source, ...otherProps }) => {
    const requestRef = useRef<PreviewRequest | null>(null);
    const [error, setError] = useState<MdxRenderError | null>(null);
    const [preview, setPreview] = useState<{
      element: React.ReactNode;
      validationId?: string;
      onRenderComplete?: () => void;
      onRenderError: (error: Error) => void;
    } | null>(null);

    const [sectionProps, sectionPropsWhite] = useMemo(
      () => [
        (sectionPropsGetter?.(false, otherProps) ?? {}) as SectionProps,
        (sectionPropsGetter?.(true, otherProps) ?? {}) as SectionProps,
      ],
      [otherProps, sectionPropsGetter]
    );

    const compileMdx = useCallback(
      async (request: PreviewRequest) => {
        const previous = requestRef.current;
        if (
          previous?.source === request.source &&
          previous.fromEditor === request.fromEditor &&
          previous.batch === request.batch &&
          previous.validation?.id === request.validation?.id &&
          previous.validation?.origin === request.validation?.origin
        ) {
          return;
        }

        requestRef.current = request;
        const diagnostics: MdxRenderError[] = [];
        let reported = false;
        const report = (result: MdxRenderError[]) => {
          if (requestRef.current !== request || (request.validation && reported)) return;
          reported = true;
          reportDiagnostics(request, result);
        };

        try {
          const compiledSource = await compileMdxSource(request.source, {
            knownComponents: null,
            unknownComponents: 'ignore',
            legacyTightJsxParagraphs: true,
            mdxOptions: {
              remarkPlugins: [[pluginReplaceMissingComponents, components, diagnostics]],
            },
          });
          if (requestRef.current !== request) return;

          const element = await createMdxElement(compiledSource, {
            components: { MissingComponent, ...components },
          });
          if (requestRef.current !== request) return;

          if (!request.validation) report(diagnostics);
          setPreview({
            element,
            validationId: request.validation?.id,
            onRenderComplete: request.validation ? () => report(diagnostics) : undefined,
            onRenderError: (error) => {
              const diagnostic = toRenderError(error);
              report(
                request.batch || request.validation ? [...diagnostics, diagnostic] : [diagnostic]
              );
            },
          });
          setError(null);
        } catch (error) {
          if (requestRef.current !== request) return;
          const diagnostic = toRenderError(error);
          setError(diagnostic);
          report([diagnostic]);
        }
      },
      [components]
    );

    useEffect(() => {
      const handleMessage = (event: MessageEvent) => {
        if (event.source !== window.parent || typeof event.data?.mdx !== 'string') return;
        const id = event.data.mdxValidationId;
        if (
          id !== undefined &&
          (typeof id !== 'string' || !id || !/^https?:\/\//.test(event.origin))
        )
          return;
        void compileMdx({
          source: event.data.mdx,
          fromEditor: true,
          batch: event.data.mdxDiagnostics === true,
          validation: id === undefined ? undefined : { id, origin: event.origin },
        });
      };

      window.addEventListener('message', handleMessage);
      window.parent.postMessage({ mdxLoaded: true, mdxValidation: true }, '*');

      return () => {
        requestRef.current = null;
        window.removeEventListener('message', handleMessage);
      };
    }, [compileMdx]);

    useEffect(() => {
      if (!requestRef.current?.fromEditor) {
        void compileMdx({ source, fromEditor: false, batch: false });
      }
    }, [source, compileMdx]);

    if (error) {
      return (
        <div>
          <h1>Ошибка при рендеринге MDX</h1>
          <pre>{error.message}</pre>
        </div>
      );
    }

    if (!preview) {
      return <>no content</>;
    }

    return (
      <MdxWithBoundary
        key={preview.validationId}
        SectionComp={SectionComp}
        sectionProps={sectionProps}
        sectionPropsWhite={sectionPropsWhite}
        Mdx={preview.element}
        onRenderComplete={preview.onRenderComplete}
        onRenderError={preview.onRenderError}
      />
    );
  };
}
