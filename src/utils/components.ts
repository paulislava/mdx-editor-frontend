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

type LiteralValue = string | number | boolean;
type ValueDescription = { value: LiteralValue; description: string };

type Attribute = {
  name: string;
  required: boolean;
  type?: string;
  possibleTypes: string[];
  possibleValues: LiteralValue[];
  description?: string;
  valueDescriptions?: ValueDescription[];
};

type ComponentInfo = Attribute[] | { description: string; attributes: Attribute[] };

const primitiveTypes = new Map<number, string>([
  [ts.TypeFlags.Any, 'any'],
  [ts.TypeFlags.Unknown, 'unknown'],
  [ts.TypeFlags.String, 'string'],
  [ts.TypeFlags.Number, 'number'],
  [ts.TypeFlags.BigInt, 'bigint'],
  [ts.TypeFlags.ESSymbol, 'symbol'],
  [ts.TypeFlags.Void, 'void'],
  [ts.TypeFlags.Undefined, 'undefined'],
  [ts.TypeFlags.Null, 'null'],
  [ts.TypeFlags.Never, 'never'],
  [ts.TypeFlags.NonPrimitive, 'object'],
]);

function getPrimitiveType(type: ts.Type) {
  if (type.flags & ts.TypeFlags.Boolean) return 'boolean';
  if (type.getCallSignatures().length) return 'function';
  return primitiveTypes.get(type.flags);
}

function getLiteralValue(type: ts.Type, checker: ts.TypeChecker) {
  if (type.isStringLiteral() || type.isNumberLiteral()) return type.value;
  if (type.flags & ts.TypeFlags.BooleanLiteral) return checker.typeToString(type) === 'true';
  return undefined;
}

function parseValueDescription(text: string): ValueDescription | undefined {
  const match =
    /^("(?:\\.|[^"\\])*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false)\s+([\s\S]+)$/.exec(
      text.trim()
    );
  if (!match) return undefined;

  try {
    const value = JSON.parse(match[1]) as LiteralValue;
    if (typeof value === 'number' && !Number.isFinite(value)) return undefined;
    return { value, description: match[2].trim() };
  } catch {
    return undefined;
  }
}

function unwrapExpression(expression: ts.Expression): ts.Expression {
  if (
    ts.isParenthesizedExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isTypeAssertionExpression(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isNonNullExpression(expression)
  ) {
    return unwrapExpression(expression.expression);
  }
  return expression;
}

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
  const { fileNames, options } = ts.parseJsonSourceFileConfigFileContent(
    configFile,
    ts.sys,
    path.dirname(configPath)
  );
  const program = ts.createProgram(fileNames, options);
  const checker = program.getTypeChecker();

  function getDocumentation(symbol: ts.Symbol): string | undefined {
    const summary = ts.displayPartsToString(symbol.getDocumentationComment(checker)).trim();
    if (summary) return summary;

    const description = symbol.getJsDocTags(checker).find((tag) => tag.name === 'description');
    return ts.displayPartsToString(description?.text).trim() || undefined;
  }

  function resolveAlias(symbol: ts.Symbol): ts.Symbol {
    return symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  }

  function getValueSymbol(declaration?: ts.Declaration): ts.Symbol | undefined {
    if (!declaration) return undefined;
    if (ts.isShorthandPropertyAssignment(declaration)) {
      return checker.getShorthandAssignmentValueSymbol(declaration);
    }
    if (
      (ts.isVariableDeclaration(declaration) || ts.isPropertyAssignment(declaration)) &&
      declaration.initializer
    ) {
      return checker.getSymbolAtLocation(unwrapExpression(declaration.initializer));
    }
    return undefined;
  }

  function describeComponent(
    symbol: ts.Symbol | undefined,
    visited = new Set<ts.Symbol>()
  ): string | undefined {
    if (!symbol || visited.has(symbol)) return undefined;
    visited.add(symbol);

    const description = getDocumentation(symbol);
    if (description) return description;
    if (symbol.flags & ts.SymbolFlags.Alias)
      return describeComponent(resolveAlias(symbol), visited);

    return describeComponent(getValueSymbol(symbol.valueDeclaration), visited);
  }

  function getValueDescriptions(
    property: ts.Symbol,
    propType: ts.Type,
    possibleValues: LiteralValue[]
  ): ValueDescription[] {
    const descriptions = new Map<LiteralValue, string>();
    const visitedTypes = new Set<ts.Symbol>();

    function readValueTags(symbol: ts.Symbol) {
      for (const tag of symbol.getJsDocTags(checker)) {
        if (tag.name !== 'value') continue;
        const parsed = parseValueDescription(ts.displayPartsToString(tag.text));
        if (parsed) descriptions.set(parsed.value, parsed.description);
      }
    }

    function readTypeAliases(node: ts.TypeNode) {
      if (ts.isParenthesizedTypeNode(node)) readTypeAliases(node.type);
      if (ts.isUnionTypeNode(node) || ts.isIntersectionTypeNode(node))
        node.types.forEach(readTypeAliases);
      if (!ts.isTypeReferenceNode(node)) return;

      const reference = checker.getSymbolAtLocation(node.typeName);
      if (!reference) return;
      const alias = resolveAlias(reference);
      if (visitedTypes.has(alias) || !(alias.flags & ts.SymbolFlags.TypeAlias)) return;
      visitedTypes.add(alias);
      for (const declaration of alias.declarations ?? []) {
        if (ts.isTypeAliasDeclaration(declaration)) readTypeAliases(declaration.type);
      }
      readValueTags(alias);
    }

    for (const part of propType.isUnion() ? propType.types : [propType]) {
      const symbol = part.getSymbol();
      if (!symbol || !(symbol.flags & ts.SymbolFlags.EnumMember)) continue;
      const value = getLiteralValue(part, checker);
      const description = getDocumentation(symbol);
      if (value !== undefined && description) descriptions.set(value, description);
    }

    for (const declaration of property.declarations ?? []) {
      if (
        (ts.isPropertySignature(declaration) || ts.isPropertyDeclaration(declaration)) &&
        declaration.type
      ) {
        readTypeAliases(declaration.type);
      }
    }
    readValueTags(property);

    return possibleValues.flatMap((value) => {
      const description = descriptions.get(value);
      return description ? [{ value, description }] : [];
    });
  }

  function serializeAttrs(symbol: ts.Symbol): Attribute[] {
    const componentType = checker.getTypeOfSymbol(symbol);
    const props =
      componentType.getCallSignatures()[0]?.getParameters()[0] ??
      componentType.getProperty('defaultProps');
    if (!props) return [];

    return checker
      .getTypeOfSymbol(props)
      .getProperties()
      .filter((property) => property.getName() !== '__typename')
      .map((property) => {
        const propType = checker.getTypeOfSymbol(property);
        const primitive =
          getPrimitiveType(propType) ?? getPrimitiveType(checker.getNonNullableType(propType));
        const possibleTypes: string[] = [];
        const possibleValues: Attribute['possibleValues'] = [];

        for (const part of propType.isUnion() ? propType.types : [propType]) {
          const literal = getLiteralValue(part, checker);
          const name =
            getPrimitiveType(part) ?? (typeof literal === 'boolean' ? String(literal) : undefined);
          if (propType.isUnion() && name) possibleTypes.push(name);
          if (primitive !== 'boolean' && literal !== undefined) possibleValues.push(literal);
        }

        const description = getDocumentation(property);
        const valueDescriptions = possibleValues.length
          ? getValueDescriptions(property, propType, possibleValues)
          : [];
        return {
          name: property.getName(),
          required: !(property.flags & ts.SymbolFlags.Optional),
          type: primitive ?? (possibleValues.length > 0 ? 'enum' : undefined),
          possibleTypes,
          possibleValues,
          ...(description ? { description } : {}),
          ...(valueDescriptions.length ? { valueDescriptions } : {}),
        };
      });
  }

  // Разворачиваем только объекты наборов компонентов, не тела самих компонентов.
  function getComponentsRows(
    expression: ts.Expression,
    active = new Set<ts.Node>()
  ): ts.ObjectLiteralElementLike[] {
    expression = unwrapExpression(expression);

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
      const symbol = checker.getSymbolAtLocation(expression);
      const declaration = symbol && resolveAlias(symbol).valueDeclaration;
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

  const mdxTypes: Record<string, ComponentInfo> = Object.create(null);

  console.log('Generate MDX-components info...');

  let attributesCount = 0;

  sources.forEach((sourceData) => {
    const source = program.getSourceFile(path.resolve(root, sourceData.file));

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
        const description =
          getDocumentation(symbol) ?? describeComponent(getValueSymbol(component));
        console.log(`Attrs count: (${attributes.length})`);
        mdxTypes[tagText] = description ? { description, attributes } : attributes;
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
