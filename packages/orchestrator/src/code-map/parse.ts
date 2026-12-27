import { createHash } from "node:crypto";

import ts from "typescript";

import {
  noFacts,
  type Declared,
  type Dialect,
  type Exported,
  type FileFacts,
  type Imported,
  type PackageFacts,
  type TsconfigFacts,
} from "./facts.ts";

// Parses one file for the Code Map (Code Map PRD, FR-627, FR-628; ADR
// 0036), with the TypeScript parser alone: no type checker, no other file
// and nothing the repository configures. Which declaration a name means is
// told from the scopes of the file itself. What it reads may be hostile, so
// it is only ever run in the worker (`worker.ts`), which can be stopped.

/** A scope's names; each says whether it is the file's own top level's. */
class Scope {
  readonly names = new Set<string>();
  readonly parent: Scope | undefined;
  constructor(parent?: Scope) {
    this.parent = parent;
  }
}

/** Every name a binding pattern (or a plain name) declares. */
function boundNames(name: ts.BindingName, into: Set<string>): void {
  if (ts.isIdentifier(name)) {
    into.add(name.text);
    return;
  }
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) {
      boundNames(element.name, into);
    }
  }
}

const isBlockScoped = (list: ts.VariableDeclarationList): boolean =>
  (list.flags & ts.NodeFlags.BlockScoped) !== 0;

/** What a statement declares in the scope it stands in, itself. */
function declaredBy(statement: ts.Node, into: Set<string>): void {
  if (ts.isVariableStatement(statement)) {
    for (const { name } of statement.declarationList.declarations) {
      boundNames(name, into);
    }
  } else if (
    (ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isEnumDeclaration(statement) ||
      ts.isImportEqualsDeclaration(statement)) &&
    statement.name !== undefined
  ) {
    into.add(statement.name.text);
  } else if (
    ts.isModuleDeclaration(statement) &&
    ts.isIdentifier(statement.name) &&
    (statement.flags & ts.NodeFlags.GlobalAugmentation) === 0
  ) {
    into.add(statement.name.text);
  } else if (ts.isImportDeclaration(statement)) {
    const clause = statement.importClause;
    if (clause?.name !== undefined) {
      into.add(clause.name.text);
    }
    const named = clause?.namedBindings;
    if (named !== undefined) {
      if (ts.isNamespaceImport(named)) {
        into.add(named.name.text);
      } else {
        for (const { name } of named.elements) {
          into.add(name.text);
        }
      }
    }
  }
}

/** The `var`s of a function or a file, from anywhere in it but functions. */
function hoisted(node: ts.Node, into: Set<string>): void {
  ts.forEachChild(node, (child) => {
    if (
      ts.isFunctionLike(child) ||
      ts.isClassStaticBlockDeclaration(child) ||
      ts.isModuleBlock(child)
    ) {
      return;
    }
    if (ts.isVariableDeclarationList(child) && !isBlockScoped(child)) {
      for (const { name } of child.declarations) {
        boundNames(name, into);
      }
    }
    hoisted(child, into);
  });
}

const stringOf = (node: ts.Node | undefined): string | undefined =>
  node !== undefined && ts.isStringLiteralLike(node) ? node.text : undefined;

/** `require("x")` or `import("x")`, awaited or not: the module it names. */
function moduleCalled(node: ts.Node | undefined): string | undefined {
  let given = node;
  while (
    given !== undefined &&
    (ts.isAwaitExpression(given) ||
      ts.isParenthesizedExpression(given) ||
      ts.isAsExpression(given))
  ) {
    given = given.expression;
  }
  if (given === undefined || !ts.isCallExpression(given)) {
    return undefined;
  }
  const { expression } = given;
  return expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(expression) && expression.text === "require")
    ? stringOf(given.arguments[0])
    : undefined;
}

const isRequire = (node: ts.Node | undefined): boolean =>
  node !== undefined &&
  ts.isCallExpression(node) &&
  ts.isIdentifier(node.expression);

const nameText = (name: ts.Node | undefined): string | undefined =>
  name !== undefined &&
  (ts.isIdentifier(name) ||
    ts.isPrivateIdentifier(name) ||
    ts.isStringLiteralLike(name))
    ? name.text
    : undefined;

const hasModifier = (node: ts.Node, kind: ts.SyntaxKind): boolean =>
  ts.canHaveModifiers(node) &&
  ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) === true;

const scriptKinds: Partial<Record<Dialect, readonly [string, ts.ScriptKind]>> =
  {
    ts: ["file.ts", ts.ScriptKind.TS],
    dts: ["file.d.ts", ts.ScriptKind.TS],
    tsx: ["file.tsx", ts.ScriptKind.TSX],
    // JSX is read in any JavaScript file: many hold it.
    js: ["file.jsx", ts.ScriptKind.JSX],
  };

/** Names to lines, each line once, whatever a name is (`__proto__` too). */
class Uses {
  readonly #lines = new Map<string, Set<number>>();
  add(name: string, line: number): void {
    const lines = this.#lines.get(name) ?? new Set();
    lines.add(line);
    this.#lines.set(name, lines);
  }
  written(): Record<string, number[]> {
    return Object.fromEntries(
      [...this.#lines].map(([name, lines]) => [
        name,
        [...lines].sort((a, b) => a - b),
      ]),
    );
  }
}

function parseScript(text: string, dialect: Dialect): FileFacts {
  const [name, kind] = scriptKinds[dialect] ?? ["file.ts", ts.ScriptKind.TS];
  const source = ts.createSourceFile(
    name,
    text,
    { languageVersion: ts.ScriptTarget.Latest },
    true,
    kind,
  );
  const lineAt = (position: number): number =>
    source.getLineAndCharacterOfPosition(position).line + 1;
  const lineOf = (node: ts.Node): number => lineAt(node.getStart(source));

  const declared: Declared[] = [];
  const imports: Imported[] = [];
  const exports: Exported[] = [];
  const topUses = new Uses();
  const through = new Uses();
  const members = new Uses();
  const globals = new Uses();
  let commonJs = false;

  const declare = (
    node: ts.Node,
    called: string | undefined,
    kindOf: Declared["kind"],
    whole: ts.Node = node,
  ): void => {
    if (called !== undefined && called !== "" && called.length <= maxName) {
      declared.push({
        name: called,
        line: lineOf(node),
        kind: kindOf,
        hash: createHash("sha256")
          .update(whole.getText(source))
          .digest("base64url")
          .slice(0, 16),
      });
    }
  };

  const top = new Scope();
  /** The scope that declares `called`; none when nothing in the file does. */
  const scopeOf = (called: string, from: Scope): Scope | undefined => {
    for (let at: Scope | undefined = from; at !== undefined; at = at.parent) {
      if (at.names.has(called)) {
        return at;
      }
    }
    return undefined;
  };
  const use = (node: ts.Identifier, scope: Scope): void => {
    const found = scopeOf(node.text, scope);
    if (found === top) {
      topUses.add(node.text, lineOf(node));
    } else if (found === undefined) {
      globals.add(node.text, lineOf(node));
    }
  };

  /** `const { a: b } = require("x")`, `const x = await import("x")`. */
  const calledFor = (
    declaration: ts.VariableDeclaration,
    atTop: boolean,
  ): void => {
    let from = moduleCalled(declaration.initializer);
    let picked: string | undefined;
    // `require("x").a`
    const given = declaration.initializer;
    if (from === undefined && given !== undefined) {
      if (ts.isPropertyAccessExpression(given)) {
        from = moduleCalled(given.expression);
        picked = given.name.text;
      }
    }
    if (from === undefined) {
      return;
    }
    const line = lineOf(declaration);
    const required = isRequire(declaration.initializer)
      ? ({ required: true } as const)
      : {};
    if (ts.isIdentifier(declaration.name)) {
      // Below the top level its uses are not told apart from others'.
      if (atTop) {
        imports.push({
          local: declaration.name.text,
          imported: picked ?? "*",
          from,
          line,
          ...(picked === undefined ? required : {}),
        });
      } else if (picked !== undefined) {
        imports.push({ local: "", imported: picked, from, line });
      }
      return;
    }
    if (ts.isObjectBindingPattern(declaration.name)) {
      for (const element of declaration.name.elements) {
        const local = nameText(element.name);
        const imported = nameText(element.propertyName) ?? local;
        if (local !== undefined && imported !== undefined) {
          imports.push({
            local: atTop ? local : "",
            imported,
            from,
            line: lineOf(element),
          });
        }
      }
    }
  };

  /** `exports.a = …`, `module.exports.a = …`, `module.exports = …`. */
  const commonJsExport = (node: ts.BinaryExpression): void => {
    const isExports = (given: ts.Expression): boolean =>
      (ts.isIdentifier(given) && given.text === "exports") ||
      (ts.isPropertyAccessExpression(given) &&
        ts.isIdentifier(given.expression) &&
        given.expression.text === "module" &&
        given.name.text === "exports");
    const { left, right } = node;
    const line = lineOf(node);
    const as = (called: string, value: ts.Expression): void => {
      commonJs = true;
      const from = moduleCalled(value);
      exports.push(
        from !== undefined
          ? { name: called, from, imported: "*", line }
          : ts.isIdentifier(value)
            ? { name: called, local: value.text, line }
            : { name: called, local: called, line },
      );
      if (from === undefined && !ts.isIdentifier(value)) {
        declare(node, called, "top");
      }
    };
    if (ts.isPropertyAccessExpression(left) && isExports(left.expression)) {
      as(left.name.text, right);
      return;
    }
    if (!isExports(left)) {
      return;
    }
    commonJs = true;
    const from = moduleCalled(right);
    if (from !== undefined) {
      exports.push({ name: "*", from, line });
      return;
    }
    if (!ts.isObjectLiteralExpression(right)) {
      as("default", right);
      return;
    }
    for (const property of right.properties) {
      const called = nameText(property.name);
      if (called === undefined) {
        continue;
      }
      if (ts.isShorthandPropertyAssignment(property)) {
        exports.push({ name: called, local: called, line: lineOf(property) });
      } else if (ts.isPropertyAssignment(property)) {
        as(called, property.initializer);
      } else {
        exports.push({ name: called, local: called, line: lineOf(property) });
        declare(property, called, "top");
      }
    }
  };

  const exportOf = (called: string, local: string, line: number): void => {
    exports.push({ name: called, local, line });
  };

  /** What the file's top level declares, imports and exports. */
  const topLevel = (statement: ts.Statement): void => {
    const exported = hasModifier(statement, ts.SyntaxKind.ExportKeyword);
    const isDefault = hasModifier(statement, ts.SyntaxKind.DefaultKeyword);
    if (ts.isImportDeclaration(statement)) {
      const from = stringOf(statement.moduleSpecifier);
      const clause = statement.importClause;
      if (from === undefined || clause === undefined) {
        return;
      }
      if (clause.name !== undefined) {
        imports.push({
          local: clause.name.text,
          imported: "default",
          from,
          line: lineOf(clause.name),
        });
      }
      const named = clause.namedBindings;
      if (named === undefined) {
        return;
      }
      if (ts.isNamespaceImport(named)) {
        imports.push({
          local: named.name.text,
          imported: "*",
          from,
          line: lineOf(named),
        });
        return;
      }
      for (const element of named.elements) {
        imports.push({
          local: element.name.text,
          imported: (element.propertyName ?? element.name).text,
          from,
          line: lineOf(element),
        });
      }
      return;
    }
    if (ts.isImportEqualsDeclaration(statement)) {
      const from = ts.isExternalModuleReference(statement.moduleReference)
        ? stringOf(statement.moduleReference.expression)
        : undefined;
      if (from !== undefined) {
        imports.push({
          local: statement.name.text,
          imported: "*",
          from,
          line: lineOf(statement),
          required: true,
        });
      }
      return;
    }
    if (ts.isExportDeclaration(statement)) {
      const from = stringOf(statement.moduleSpecifier);
      const clause = statement.exportClause;
      if (clause === undefined) {
        if (from !== undefined) {
          exports.push({ name: "*", from, line: lineOf(statement) });
        }
      } else if (ts.isNamespaceExport(clause)) {
        if (from !== undefined) {
          exports.push({
            name: clause.name.text,
            from,
            imported: "*",
            line: lineOf(clause),
          });
        }
      } else {
        for (const element of clause.elements) {
          const local = (element.propertyName ?? element.name).text;
          exports.push({
            name: element.name.text,
            ...(from === undefined ? { local } : { from, imported: local }),
            line: lineOf(element),
          });
        }
      }
      return;
    }
    if (ts.isExportAssignment(statement)) {
      const { expression } = statement;
      if (ts.isIdentifier(expression)) {
        exportOf("default", expression.text, lineOf(statement));
      } else {
        exportOf("default", "default", lineOf(statement));
        declare(statement, "default", "top");
      }
      return;
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const names = new Set<string>();
        boundNames(declaration.name, names);
        for (const called of names) {
          declare(declaration, called, "top");
          if (exported) {
            exportOf(called, called, lineOf(declaration));
          }
        }
        calledFor(declaration, true);
      }
      return;
    }
    if (
      ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isEnumDeclaration(statement) ||
      ts.isModuleDeclaration(statement)
    ) {
      const called = nameText(statement.name) ?? (isDefault ? "default" : "");
      declare(statement, called, "top");
      if (exported && called !== "") {
        exportOf(isDefault ? "default" : called, called, lineOf(statement));
      }
    }
  };

  const predeclare = (
    statements: readonly ts.Statement[],
    into: Scope,
  ): void => {
    for (const statement of statements) {
      declaredBy(statement, into.names);
    }
  };

  const typeParameters = (node: ts.Node, into: Scope): void => {
    const given = (
      node as { typeParameters?: readonly ts.TypeParameterDeclaration[] }
    ).typeParameters;
    for (const { name: parameter } of given ?? []) {
      into.names.add(parameter.text);
    }
  };

  /** The scope `node` opens, holding what it declares; `scope` if none. */
  const enter = (node: ts.Node, scope: Scope): Scope => {
    if (ts.isFunctionLike(node)) {
      const own = new Scope(scope);
      typeParameters(node, own);
      for (const parameter of node.parameters) {
        if (!ts.isJSDocSignature(parameter)) {
          boundNames(parameter.name, own.names);
        }
      }
      if (ts.isFunctionExpression(node) && node.name !== undefined) {
        own.names.add(node.name.text);
      }
      const body = (node as { body?: ts.Node }).body;
      if (body !== undefined) {
        hoisted(body, own.names);
      }
      return own;
    }
    if (ts.isClassLike(node)) {
      const own = new Scope(scope);
      typeParameters(node, own);
      if (ts.isClassExpression(node) && node.name !== undefined) {
        own.names.add(node.name.text);
      }
      return own;
    }
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
      const own = new Scope(scope);
      typeParameters(node, own);
      return own;
    }
    if (ts.isMappedTypeNode(node)) {
      const own = new Scope(scope);
      own.names.add(node.typeParameter.name.text);
      return own;
    }
    if (ts.isConditionalTypeNode(node)) {
      const own = new Scope(scope);
      const inferred = (at: ts.Node): void => {
        if (ts.isInferTypeNode(at)) {
          own.names.add(at.typeParameter.name.text);
        }
        ts.forEachChild(at, inferred);
      };
      inferred(node.extendsType);
      return own;
    }
    if (ts.isBlock(node) || ts.isModuleBlock(node)) {
      const own = new Scope(scope);
      predeclare(node.statements, own);
      if (ts.isModuleBlock(node)) {
        hoisted(node, own.names);
      }
      return own;
    }
    if (ts.isCaseBlock(node)) {
      const own = new Scope(scope);
      for (const { statements } of node.clauses) {
        predeclare(statements, own);
      }
      return own;
    }
    if (ts.isCatchClause(node)) {
      const own = new Scope(scope);
      if (node.variableDeclaration !== undefined) {
        boundNames(node.variableDeclaration.name, own.names);
      }
      return own;
    }
    if (
      (ts.isForStatement(node) ||
        ts.isForInStatement(node) ||
        ts.isForOfStatement(node)) &&
      node.initializer !== undefined &&
      ts.isVariableDeclarationList(node.initializer)
    ) {
      const own = new Scope(scope);
      for (const { name: bound } of node.initializer.declarations) {
        boundNames(bound, own.names);
      }
      return own;
    }
    return scope;
  };

  const propertyUse = (node: ts.PropertyAccessExpression): void => {
    const line = lineOf(node.name);
    members.add(node.name.text, line);
  };

  /** Whether an identifier only names something: it uses nothing. */
  const namesOnly = (node: ts.Identifier): boolean => {
    const { parent } = node;
    if (
      (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
      (ts.isQualifiedName(parent) && parent.right === node) ||
      ts.isImportSpecifier(parent) ||
      ts.isImportClause(parent) ||
      ts.isNamespaceImport(parent) ||
      ts.isNamespaceExport(parent) ||
      ts.isLabeledStatement(parent) ||
      ts.isBreakOrContinueStatement(parent) ||
      ts.isMetaProperty(parent) ||
      ts.isJsxAttribute(parent) ||
      ts.isJsxNamespacedName(parent) ||
      ts.isTypePredicateNode(parent) ||
      ts.isNamedTupleMember(parent)
    ) {
      return true;
    }
    if (ts.isBindingElement(parent)) {
      return parent.propertyName === node || parent.name === node;
    }
    if (ts.isShorthandPropertyAssignment(parent)) {
      return false;
    }
    return (parent as { name?: ts.Node }).name === node;
  };

  const visit = (node: ts.Node, scope: Scope): void => {
    if (ts.isIdentifier(node)) {
      if (node.text !== "" && !namesOnly(node)) {
        use(node, scope);
      }
      return;
    }
    if (
      ts.isImportDeclaration(node) ||
      ts.isImportEqualsDeclaration(node) ||
      ts.isExportDeclaration(node)
    ) {
      // `export { a }` uses `a`; one from another module is in `exports`.
      if (
        ts.isExportDeclaration(node) &&
        node.moduleSpecifier === undefined &&
        node.exportClause !== undefined &&
        ts.isNamedExports(node.exportClause)
      ) {
        for (const element of node.exportClause.elements) {
          const local = element.propertyName ?? element.name;
          if (ts.isIdentifier(local)) {
            use(local, scope);
          }
        }
      }
      return;
    }
    if (ts.isPropertyAccessExpression(node)) {
      propertyUse(node);
      const from = moduleCalled(node.expression);
      if (from !== undefined && !ts.isVariableDeclaration(node.parent)) {
        // `(await import("x")).a`
        imports.push({
          local: "",
          imported: node.name.text,
          from,
          line: lineOf(node.name),
        });
      } else if (
        ts.isIdentifier(node.expression) &&
        scopeOf(node.expression.text, scope) === top
      ) {
        through.add(
          `${node.expression.text}.${node.name.text}`,
          lineOf(node.name),
        );
      }
    } else if (ts.isQualifiedName(node)) {
      members.add(node.right.text, lineOf(node.right));
      if (
        ts.isIdentifier(node.left) &&
        scopeOf(node.left.text, scope) === top
      ) {
        through.add(`${node.left.text}.${node.right.text}`, lineOf(node.right));
      }
    } else if (ts.isElementAccessExpression(node)) {
      const called = stringOf(node.argumentExpression);
      if (called !== undefined) {
        members.add(called, lineOf(node.argumentExpression));
      }
    } else if (ts.isImportTypeNode(node)) {
      const from = ts.isLiteralTypeNode(node.argument)
        ? stringOf(node.argument.literal)
        : undefined;
      let first = node.qualifier;
      while (first !== undefined && ts.isQualifiedName(first)) {
        first = first.left;
      }
      if (from !== undefined && first !== undefined) {
        imports.push({
          local: "",
          imported: first.text,
          from,
          line: lineOf(first),
        });
      }
    } else if (ts.isBindingElement(node)) {
      // `const { total } = basket` reads its member `total`.
      const read = nameText(
        node.propertyName ??
          (node.dotDotDotToken === undefined ? node.name : undefined),
      );
      if (read !== undefined && ts.isObjectBindingPattern(node.parent)) {
        members.add(read, lineOf(node));
        const given = node.parent.parent;
        if (
          ts.isVariableDeclaration(given) &&
          given.initializer !== undefined &&
          ts.isIdentifier(given.initializer) &&
          scopeOf(given.initializer.text, scope) === top
        ) {
          through.add(`${given.initializer.text}.${read}`, lineOf(node));
        }
      }
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      dialect === "js"
    ) {
      commonJsExport(node);
    } else if (
      ts.isVariableDeclaration(node) &&
      node.parent.parent.parent !== source
    ) {
      calledFor(node, false);
    } else if (ts.isClassElement(node) || ts.isTypeElement(node)) {
      declare(node, nameText(node.name), "member");
    } else if (ts.isModuleBlock(node)) {
      const names = new Set<string>();
      for (const statement of node.statements) {
        names.clear();
        declaredBy(statement, names);
        for (const called of names) {
          declare(statement, called, "member");
        }
      }
    }
    if (
      (ts.isJsxOpeningLikeElement(node) || ts.isJsxClosingElement(node)) &&
      ts.isIdentifier(node.tagName) &&
      /^[a-z]/.test(node.tagName.text)
    ) {
      // `<div>` is not a name in the file; its attributes may use some.
      if (!ts.isJsxClosingElement(node)) {
        node.typeArguments?.forEach((given) => {
          visit(given, scope);
        });
        visit(node.attributes, scope);
      }
      return;
    }
    const own = enter(node, scope);
    ts.forEachChild(node, (child) => {
      visit(child, own);
    });
  };

  predeclare(source.statements, top);
  hoisted(source, top.names);
  for (const statement of source.statements) {
    topLevel(statement);
  }
  for (const statement of source.statements) {
    visit(statement, top);
  }

  return {
    links: {
      module: ts.isExternalModule(source) || commonJs,
      declared,
      imports,
      exports,
    },
    uses: {
      top: topUses.written(),
      through: through.written(),
      members: members.written(),
      globals: globals.written(),
    },
  };
}

const record = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const strings = (value: unknown): string[] =>
  (Array.isArray(value) ? (value as unknown[]) : [value]).filter(
    (each) => typeof each === "string",
  );

/** JSON as TypeScript reads its own: comments and trailing commas too. */
function jsonOf(text: string): Readonly<Record<string, unknown>> {
  return record(ts.parseConfigFileTextToJson("file.json", text).config);
}

function tsconfigOf(text: string): TsconfigFacts {
  const config = jsonOf(text);
  const options = record(config["compilerOptions"]);
  const paths = Object.entries(record(options["paths"])).map(
    ([pattern, targets]) => [pattern, strings(targets)] as const,
  );
  return {
    extends: strings(config["extends"]),
    ...(typeof options["baseUrl"] === "string"
      ? { baseUrl: options["baseUrl"] }
      : {}),
    ...(options["paths"] === undefined
      ? {}
      : { paths: Object.fromEntries(paths) }),
  };
}

/** A target of `exports`: a path, or one for each condition, or several. */
function targetsOf(value: unknown): string[] {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(targetsOf);
  }
  return Object.values(record(value)).flatMap(targetsOf);
}

const subpaths = (value: unknown): Record<string, string[]> => {
  const entries = Object.entries(record(value));
  // `"exports": "./index.js"`, or conditions alone, are the package's own.
  return entries.length > 0 && entries.every(([key]) => /^[.#]/.test(key))
    ? Object.fromEntries(
        entries.map(([subpath, target]) => [subpath, targetsOf(target)]),
      )
    : { ".": targetsOf(value) };
};

function packageOf(text: string): PackageFacts {
  const manifest = jsonOf(text);
  return {
    ...(typeof manifest["name"] === "string" ? { name: manifest["name"] } : {}),
    entries: ["source", "types", "typings", "module", "main"].flatMap((key) =>
      strings(manifest[key]),
    ),
    ...(manifest["exports"] === undefined
      ? {}
      : { exports: subpaths(manifest["exports"]) }),
    ...(manifest["imports"] === undefined
      ? {}
      : { imports: subpaths(manifest["imports"]) }),
  };
}

/** The longest name the map holds. */
const maxName = 200;

/**
 * `value` as Postgres can keep it: a string from a file may hold a NUL or
 * half a character. A key too long for a name is left out.
 */
function kept(value: unknown): unknown {
  if (typeof value === "string") {
    return value.toWellFormed().replaceAll("\0", "\ufffd");
  }
  if (Array.isArray(value)) {
    return value.map(kept);
  }
  return typeof value === "object" && value !== null
    ? Object.fromEntries(
        Object.entries(value).flatMap(([key, each]) =>
          key.length > maxName * 2 ? [] : [[kept(key), kept(each)]],
        ),
      )
    : value;
}

const minifiedLength = 5_000;
const minifiedLine = 400;

/** Whether `text` is minified: its lines are far longer than anyone writes. */
export const isMinified = (text: string): boolean =>
  text.length > minifiedLength &&
  text.length / (text.split("\n").length || 1) > minifiedLine;

/** The facts of one file's text. Throws when it cannot be parsed. */
export function parseFile(text: string, dialect: Dialect): FileFacts {
  return kept(
    dialect === "tsconfig"
      ? { ...noFacts, tsconfig: tsconfigOf(text) }
      : dialect === "package"
        ? { ...noFacts, package: packageOf(text) }
        : isMinified(text)
          ? { ...noFacts, minified: true }
          : parseScript(text, dialect),
  ) as FileFacts;
}
