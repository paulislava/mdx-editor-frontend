#!/usr/bin/env node

/* eslint-disable no-console */
import ts from 'typescript';
import path from 'path';
import { writeFile, readFile } from 'fs/promises';

/**
 * TODO:
 * Сделать что-то с тем, что нужно импортировать типы (не работает если сделать React.FC),
 * также не работают из-за этого lazy-компоненты.
 * Придумать вариант для React.memo и React.forwardRef
 */

type ComponentsConfig = {
  sources?: {
    file: string;
    varName: string;
  }[];
  outputFile?: string;
};

export async function getComponentsConfig() {
  const root = process.cwd();

  const componentConfig = await readFile(path.join(root, 'mdx-settings.json'), 'utf-8');

  return JSON.parse(componentConfig) as ComponentsConfig;
}

export async function generateComponentsTypes(config?: ComponentsConfig) {
  const root = process.cwd();

  const { sources, outputFile } = config ?? (await getComponentsConfig());

  if (!sources?.length) {
    throw new Error('Sources are not defined. Check mdx-settings.json.');
  }

  const configPath = ts.findConfigFile(root, ts.sys.fileExists, 'tsconfig.json');

  if (!configPath) {
    throw new Error("Could not find a valid 'tsconfig.json'.");
  }

  const configFile = ts.readJsonConfigFile(configPath, ts.sys.readFile);

  // Берем все файлы, отслеживаемые tsconfig.json
  const {
    fileNames,
    options: { paths, baseUrl },
  } = ts.parseJsonSourceFileConfigFileContent(configFile, ts.sys, './');

  const program = ts.createProgram(fileNames, { paths, baseUrl });

  const checker = program.getTypeChecker() as ts.TypeChecker;
  function serializeAttrs(symbol: any) {
    const rootType = checker.getTypeOfSymbol(symbol);

    // Берем пропсы из типа Component.defaultProps
    let defaultPropsVar = rootType.getProperty('defaultProps');

    if (!defaultPropsVar) {
      defaultPropsVar = rootType.getCallSignatures()?.[0]?.getParameters()[0];

      if (!defaultPropsVar) {
        return [];
      }
    }

    return checker
      .getTypeOfSymbol(defaultPropsVar)
      .getProperties()
      .map((s) => {
        const propType = checker.getTypeOfSymbol(s);

        // @ts-expect-error
        let propTypeName = propType.intrinsicName;

        const possibleValues: any[] = [];
        const possibleTypes: any[] = [];

        // @ts-expect-error
        propType.types?.forEach((t) => {
          if (t.intrinsicName) {
            possibleTypes.push(t.intrinsicName);
          }

          if (t.value) {
            possibleValues.push(t.value);
          }
        });

        if (!propTypeName && possibleValues.length > 0) {
          propTypeName = 'enum';
        }

        return { name: s.getName(), type: propTypeName, possibleTypes, possibleValues };
      });
  }

  // Разворачиваем только объекты наборов компонентов, не тела самих компонентов.
  function getComponentsRows(
    expression: ts.Expression,
    active = new Set<ts.Node>()
  ): ts.ObjectLiteralElementLike[] {
    if (
      ts.isParenthesizedExpression(expression) ||
      ts.isAsExpression(expression) ||
      ts.isTypeAssertionExpression(expression) ||
      ts.isSatisfiesExpression(expression) ||
      ts.isNonNullExpression(expression)
    ) {
      return getComponentsRows(expression.expression, active);
    }

    if (ts.isObjectLiteralExpression(expression)) {
      if (active.has(expression)) return [];
      active.add(expression);
      const rows = expression.properties.flatMap((property) => {
        if (ts.isSpreadAssignment(property)) return getComponentsRows(property.expression, active);
        if (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property))
          return [property];
        return [];
      });
      active.delete(expression);
      return rows;
    }

    if (ts.isIdentifier(expression) || ts.isPropertyAccessExpression(expression)) {
      let symbol = checker.getSymbolAtLocation(expression);
      if (symbol?.flags && symbol.flags & ts.SymbolFlags.Alias)
        symbol = checker.getAliasedSymbol(symbol);
      const declaration = symbol?.valueDeclaration;
      if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) {
        if (active.has(declaration)) return [];
        active.add(declaration);
        const rows = getComponentsRows(declaration.initializer, active);
        active.delete(declaration);
        return rows;
      }
    }
    return [];
  }

  const mdxTypes: Record<string, any> = {};

  console.log('Generate MDX-components info...');

  let attributesCount = 0;

  sources.forEach((sourceData) => {
    const source = program.getSourceFile(sourceData.file);

    if (!source) {
      throw new Error(`Source file ${sourceData.file} not found.`);
    }

    ts.forEachChild(source, (node) => {
      if (!ts.isVariableStatement(node)) return;
      const declaration = node.declarationList.declarations.find(
        (item) => ts.isIdentifier(item.name) && item.name.text === sourceData.varName
      );
      if (!declaration?.initializer) return;

      const components = getComponentsRows(declaration.initializer);
      components.forEach((component) => {
        if (!ts.isPropertyAssignment(component) && !ts.isShorthandPropertyAssignment(component))
          return;
        const tag = component.name;
        const tagText = tag.getText();

        console.log(`Tag: ${tagText}`);
        const symbol = checker.getSymbolAtLocation(tag);
        if (!symbol) {
          mdxTypes[tagText] = [];
          return;
        }
        const attributes = serializeAttrs(symbol);
        console.log(`Attrs count: (${attributes.length})`);
        mdxTypes[tagText] = attributes;
        attributesCount += attributes.length;
      });
    });
  });

  const OUTPUT_FILE_NAME = outputFile ?? 'public/mdx-components.json';

  const OUT_PATH = path.join(root, OUTPUT_FILE_NAME);

  await writeFile(OUT_PATH, JSON.stringify(mdxTypes));

  console.log(
    `${
      Object.keys(mdxTypes).length
    } MDX components with ${attributesCount} attributes were serialized to ${OUTPUT_FILE_NAME}.`
  );
}
