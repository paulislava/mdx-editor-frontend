import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { evaluate } from '@mdx-js/mdx';
import type { MDXComponents } from 'mdx/types';
import * as runtime from 'react/jsx-runtime';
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

const errorContent = (error: Error | MdxRenderError | null) => {
  if (!error) return null;

  // Если это уже объект MdxRenderError, возвращаем как есть
  if ('type' in error) {
    return JSON.stringify(error);
  }

  // Если это обычная ошибка
  const content = JSON.stringify(error);

  try {
    const parsedError = JSON.parse(content);

    if (!parsedError || !Object.keys(parsedError).length) {
      console.log(`Parsed`, parsedError);
      console.log(`New content`, JSON.stringify({ message: error.message }));
      return JSON.stringify({ message: error.message });
    }

    return content;
  } catch {
    return content;
  }
};

const sendError = (error: Error | MdxRenderError | null, source?: string) => {
  console.log(`sendError${source ? ` from ${source}` : ''}: `);

  if (error && 'type' in error && error.type === 'warning') {
    console.warn('MDX Warning:', error.message);
    console.dir(error, { depth: null });
  } else if (error) {
    console.error('MDX Error:', error);
    console.dir(error, { depth: null });
  }

  window.parent.postMessage(
    {
      mdxError: error && errorContent(error),
    },
    '*'
  );
};

const pluginReplaceMissingComponents = (knownComponents: Record<string, any> = {}) => {
  return (tree: ReactNode) => {
    const warnings: Array<MdxRenderError> = [];

    visit(tree, (node) => {
      // Находим JSX элементы
      if (node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') {
        const componentName = node.name;

        // Если компонент не HTML-элемент и не в списке известных
        if (componentName && !/^[a-z]/.test(componentName) && !(componentName in knownComponents)) {
          // Сохраняем предупреждение
          warnings.push({
            message: `Компонент "${componentName}" не найден в списке доступных компонентов и заменен на заглушку`,
            place: node.position,
            ruleId: 'missing-component',
            type: 'warning',
            source: 'missingComponents',
            line: node.position?.start?.line,
            column: node.position?.start?.column,
          });

          // Заменяем на компонент-заглушку
          node.name = 'MissingComponent';
          // Добавляем оригинальное имя как prop
          node.attributes = node.attributes || [];
          node.attributes.push({
            type: 'mdxJsxAttribute',
            name: 'originalName',
            value: componentName,
          });
        }
      }
    });

    // Отправляем все предупреждения после обхода дерева
    if (warnings.length > 0) {
      warnings.forEach((warning) => {
        sendError(warning, 'pluginReplaceMissingComponents');
      });

      // Также отправляем сводку в консоль
      console.warn(`🔔 Найдено ${warnings.length} отсутствующих компонентов:`);
      warnings.forEach((warning) => {
        console.warn(`   - ${warning.message}${warning.place ? ` (строка ${warning.line})` : ''}`);
      });
    }
  };
};

type MdxWithBoundaryProps = {
  sendError?: boolean;
  Mdx: React.ReactNode;
  SectionComp: React.ComponentType<any>;
  sectionProps: any;
  sectionPropsWhite: any;
};

type MdxWithBoundaryState = {
  error?: Error;
};

class MdxWithBoundary extends React.Component<MdxWithBoundaryProps, MdxWithBoundaryState> {
  constructor(props: MdxWithBoundaryProps) {
    super(props);

    this.state = { error: undefined };
  }

  async componentDidUpdate(prevProps: MdxWithBoundaryProps) {
    if (prevProps.Mdx !== this.props.Mdx && this.state.error) {
      sendError(null);
      this.setState((state) => ({ ...state, error: undefined }));
    }
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    sendError(error, 'MdxWithBoundary');
    console.dir(error, { depth: null });
    console.error('Error caught by Error Boundary:', error);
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

    const { Mdx, SectionComp, sectionProps, sectionPropsWhite } = this.props;

    return (
      <>
        <SectionComp {...sectionProps}>{Mdx}</SectionComp>
        <SectionComp white {...sectionPropsWhite}>
          {Mdx}
        </SectionComp>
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
    const [error, setError] = useState<Error | null>(null);

    const [MDX, setMDX] = useState<React.ReactNode>(null);

    const [sectionProps, sectionPropsWhite] = useMemo(
      () => [
        (sectionPropsGetter?.(false, otherProps) ?? {}) as SectionProps,
        (sectionPropsGetter?.(true, otherProps) ?? {}) as SectionProps,
      ],
      [otherProps, sectionPropsGetter]
    );

    useEffect(() => {
      window.parent.postMessage(
        {
          mdxLoaded: true,
        },
        '*'
      );
      console.log('MDX Loaded');
    }, []);

    const compileMdx = useCallback(
      async (content: string) => {
        // const preparedContent = content.replace(/\{[a-zA-Z0-9_]+\}/gim, '{undefined}');

        const MdxContent = await evaluate(content, {
          ...runtime,
          remarkPlugins: [[pluginReplaceMissingComponents, components]],
        }).catch((e) => {
          setError(e);

          sendError(e, 'evaluate');

          return null;
        });

        if (!MdxContent) return;

        try {
          const Mdx = MdxContent.default({ components: { MissingComponent, ...components } });
          setMDX(Mdx);
          setError(null);
        } catch (e: any) {
          setError(e);
          sendError(e, 'render MdxContent.default');
        }
      },
      [components]
    );

    useEffect(() => {
      compileMdx(source);
    }, [source, compileMdx]);

    useEffect(() => {
      const handleMessage = (message: MessageEvent) => {
        if (message.data?.mdx !== undefined) {
          compileMdx(String(message.data.mdx));
        }
      };

      window.addEventListener('message', handleMessage);

      return () => window.removeEventListener('message', handleMessage);
    }, [compileMdx]);

    if (error) {
      return (
        <div>
          <h1>Ошибка при рендеринге MDX</h1>
          <pre>{error.message}</pre>
        </div>
      );
    }

    if (!MDX) {
      return <>no content</>;
    }

    return (
      <MdxWithBoundary
        SectionComp={SectionComp}
        sectionProps={sectionProps}
        sectionPropsWhite={sectionPropsWhite}
        Mdx={MDX}
      />
    );
  };
}
