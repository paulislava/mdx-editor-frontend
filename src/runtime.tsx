import React, { useEffect, useRef, useState } from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import type { MDXSource, MdxRuntimeOptions } from './types.js';

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const emptyRecord = {};
type JsxFunction = (type: any, props: any, key?: string) => React.ReactElement;
const runtimeFunctions = jsxRuntime as typeof jsxRuntime & { jsx: JsxFunction; jsxs: JsxFunction };

export async function createMdxElement(
  compiledSource: string,
  {
    components = emptyRecord,
    scope = emptyRecord,
    provider,
    contentWrapper,
  }: MdxRuntimeOptions = {}
): Promise<React.ReactElement> {
  const resolveComponent = (type: any, props: any) => {
    if (typeof type !== 'string') return type;
    const localComponents = props?.components;
    const elementComponents = localComponents
      ? typeof localComponents === 'function'
        ? localComponents(components)
        : { ...components, ...localComponents }
      : components;
    return elementComponents[type] || type;
  };
  const runtime = {
    ...jsxRuntime,
    jsx: (type: any, props: any, key?: string) =>
      runtimeFunctions.jsx(resolveComponent(type, props), props, key),
    jsxs: (type: any, props: any, key?: string) =>
      runtimeFunctions.jsxs(resolveComponent(type, props), props, key),
  };
  const keys = Object.keys(scope);
  if (keys.includes('React'))
    throw new Error('Имя React зарезервировано и не может передаваться через scope');
  const evaluate = await new AsyncFunction(
    'React',
    ...keys,
    `return async function() {\n${compiledSource}\n}`
  )(React, ...Object.values(scope));
  const evaluated = await evaluate(runtime);
  let element: React.ReactElement = React.createElement(evaluated.default, {
    components: { ...scope, ...components, React },
  });
  if (contentWrapper)
    element = React.createElement(contentWrapper.component, contentWrapper.props || {}, element);
  if (provider) element = React.createElement(provider.component, provider.props || {}, element);
  return element;
}

function sameRecord(left: Record<string, any>, right: Record<string, any>) {
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) => Object.prototype.hasOwnProperty.call(right, key) && Object.is(left[key], right[key])
    )
  );
}
function sameSource(left: MDXSource | null, right: MDXSource | null) {
  return (
    left === right ||
    Boolean(
      left &&
        right &&
        left.mdxVersion === right.mdxVersion &&
        left.compiledSource === right.compiledSource &&
        left.renderedOutput === right.renderedOutput &&
        left.styleTag === right.styleTag &&
        sameRecord(left.scope || emptyRecord, right.scope || emptyRecord)
    )
  );
}
function useStableRecord(value: Record<string, any>) {
  const cached = useRef(value);
  if (!sameRecord(cached.current, value)) cached.current = value;
  return cached.current;
}

export function useHydratedMdx(
  input?: MDXSource | null,
  {
    components: suppliedComponents = emptyRecord,
    scope: suppliedScope,
    provider,
    contentWrapper,
    onError,
  }: MdxRuntimeOptions & { onError?: (error: unknown) => void } = {}
): React.ReactElement | null {
  const cachedSource = useRef(input || null);
  if (!sameSource(cachedSource.current, input || null)) cachedSource.current = input || null;
  const source = cachedSource.current;
  const components = useStableRecord(suppliedComponents);
  const scope = useStableRecord(suppliedScope || source?.scope || emptyRecord);
  const errorHandler = useRef(onError);
  errorHandler.current = onError;
  const [hydrated, setHydrated] = useState<{
    source: MDXSource;
    components: typeof components;
    scope: typeof scope;
    provider: typeof provider;
    contentWrapper: typeof contentWrapper;
    element: React.ReactElement;
  }>();
  useEffect(() => {
    if (!source) return undefined;
    let active = true;
    const load = () => {
      createMdxElement(source.compiledSource, { components, scope, provider, contentWrapper }).then(
        (element) => {
          if (active) setHydrated({ source, components, scope, provider, contentWrapper, element });
        },
        (error) => {
          if (active) errorHandler.current?.(error);
        }
      );
    };
    const idle = typeof window.requestIdleCallback === 'function';
    const handle = idle ? window.requestIdleCallback(load) : window.setTimeout(load, 0);
    return () => {
      active = false;
      if (idle) window.cancelIdleCallback(handle);
      else window.clearTimeout(handle);
    };
  }, [source, components, scope, provider, contentWrapper]);
  if (!source) return null;
  if (
    hydrated?.source === source &&
    hydrated.components === components &&
    hydrated.scope === scope &&
    hydrated.provider === provider &&
    hydrated.contentWrapper === contentWrapper
  )
    return hydrated.element;
  return React.createElement(provider?.component || 'div', {
    ...provider?.props,
    dangerouslySetInnerHTML: { __html: source.renderedOutput },
  });
}
