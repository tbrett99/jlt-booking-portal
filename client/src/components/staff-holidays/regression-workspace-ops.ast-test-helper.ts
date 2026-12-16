import ts from "typescript";

const presentationAttributes = new Set(["className", "style", "height", "tabIndex"]);
const layoutConstants = new Set([
  "control", "panel", "bookingSurface", "bookingGrid", "holidayControl", "holidayPanel", "card",
]);
const isJsx = (node: ts.Node) =>
  ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node);

/** Source contracts, not a JSX-tree equality check: wrappers and section order may
 * change, but operations, conditions, callbacks, field properties and dynamic
 * output must survive with their original guard/form/fieldset context. */
export function supportOperationalContract(text: string, file: string) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const printer = ts.createPrinter({ removeComments: true });
  const normalized = (node: ts.Node): string => {
    const result = ts.transform(node, [context => root => {
      const visit: ts.Visitor = current => {
        if (isJsx(current)) return ts.factory.createIdentifier("PRESENTATION_JSX");
        if (ts.isVariableDeclaration(current) && layoutConstants.has(current.name.getText(source)) &&
            current.initializer && ts.isStringLiteral(current.initializer)) {
          return ts.factory.updateVariableDeclaration(current, current.name, current.exclamationToken,
            current.type, ts.factory.createStringLiteral("PRESENTATION"));
        }
        return ts.visitEachChild(current, visit, context);
      };
      return ts.visitNode(root, visit) as typeof root;
    }]);
    const printed = printer.printNode(ts.EmitHint.Unspecified, result.transformed[0], source);
    result.dispose();
    // TypeScript's printer canonicalizes syntax spacing without stripping
    // significant whitespace inside string or template literals.
    return printed;
  };
  const ignoredAttribute = (attribute: ts.JsxAttribute) => {
    const name = attribute.name.getText(source);
    if (presentationAttributes.has(name)) return true;
    return !!attribute.initializer && ts.isStringLiteral(attribute.initializer) && (
      (name === "role" && attribute.initializer.text === "region") ||
      (name === "aria-label" && attribute.initializer.text.startsWith("Scrollable"))
    );
  };
  const attributes = (node: ts.JsxOpeningElement | ts.JsxSelfClosingElement) =>
    node.attributes.properties.filter(attribute => !ts.isJsxAttribute(attribute) || (
      !ignoredAttribute(attribute) && !(node.tagName.getText(source) === "BookingStep" && attribute.name.getText(source) === "number")
    ))
      .map(attribute => normalized(attribute)).sort();
  const opening = (node: ts.Node): ts.JsxOpeningElement | ts.JsxSelfClosingElement | undefined =>
    ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : undefined;
  const owner = (node: ts.Node): string => {
    const tag = opening(node)?.tagName.getText(source) ?? "";
    // A heading or passive semantic container can be regrouped/relevelled.
    // Native controls, links and custom component identities are operational.
    return /^(input|textarea|select|option|button|form|fieldset|a)$/.test(tag) || /^[A-Z]/.test(tag)
      ? tag : "presentation";
  };
  const hasJsx = (node: ts.Node): boolean => {
    if (isJsx(node)) return true;
    let found = false;
    ts.forEachChild(node, child => { if (hasJsx(child)) found = true; });
    return found;
  };
  const pureGuard = (node: ts.Node): boolean => ts.isIdentifier(node) ||
    (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken && pureGuard(node.operand));
  const contextFor = (node: ts.Node) => {
    const guards: string[] = [];
    const containment: string[] = [];
    const seenPureGuards = new Set<string>();
    // A layout wrapper can repeat a pure !booking guard. Its idempotent boolean
    // meaning is unchanged; never simplify calls, property access or callbacks.
    if (ts.isJsxExpression(node) && node.expression && ts.isBinaryExpression(node.expression) &&
        node.expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && pureGuard(node.expression.left)) {
      seenPureGuards.add(`&&:${normalized(node.expression.left)}`);
    }
    for (let child = node, parent = child.parent; parent; child = parent, parent = parent.parent) {
      if (ts.isConditionalExpression(parent) && hasJsx(parent)) {
        if (child === parent.whenTrue) guards.push(`if:${normalized(parent.condition)}`);
        if (child === parent.whenFalse) guards.push(`unless:${normalized(parent.condition)}`);
      }
      if (ts.isBinaryExpression(parent) && child === parent.right && hasJsx(parent.right) &&
          [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken]
            .includes(parent.operatorToken.kind)) {
        const guard = `${parent.operatorToken.getText(source)}:${normalized(parent.left)}`;
        if (!pureGuard(parent.left) || !seenPureGuards.has(guard)) guards.push(guard);
        if (pureGuard(parent.left)) seenPureGuards.add(guard);
      }
      const element = opening(parent);
      if (element && ["form", "fieldset"].includes(element.tagName.getText(source))) {
        containment.push(`${element.tagName.getText(source)}:${JSON.stringify(attributes(element))}`);
      }
    }
    return JSON.stringify({ guards: guards.reverse(), containment: containment.reverse() });
  };
  const calls: string[] = [];
  const code: string[] = [];
  const guardedAttributes: string[] = [];
  const outputs: string[] = [];
  const mounts: string[] = [];
  const stepNumbers: string[] = [];
  const textContent: string[] = [];
  function visit(node: ts.Node, inJsx = false) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        /^(useQuery|useMutation|useInfiniteQuery|query|mutate|mutateAsync|invalidate|refetch)$/.test(node.expression.name.text)) {
      calls.push(normalized(node));
    }
    // Preserve non-JSX declarations, callbacks, validation, early returns and
    // hook order. The source-file skeleton also covers imports/types/constants.
    if (ts.isSourceFile(node)) code.push(normalized(node));
    if (ts.isBlock(node) && !inJsx) {
      for (const statement of node.statements) code.push(normalized(statement));
    }
    const element = opening(node);
    if (element) {
      const attrs = attributes(element);
      const kind = owner(node);
      if (attrs.length) guardedAttributes.push(JSON.stringify({ owner: kind, attrs, context: contextFor(node) }));
      if (kind !== "presentation") mounts.push(JSON.stringify({ owner: kind, context: contextFor(node) }));
      // Step numbering follows presentation order; preserve its exact multiset
      // and guards instead of coupling an ordinal to the relocated section title.
      if (element.tagName.getText(source) === "BookingStep") {
        for (const attribute of element.attributes.properties) {
          if (ts.isJsxAttribute(attribute) && attribute.name.getText(source) === "number") {
            stepNumbers.push(JSON.stringify({ attribute: normalized(attribute), context: contextFor(node) }));
          }
        }
      }
    }
    if (ts.isJsxExpression(node) && node.expression &&
        !(ts.isJsxAttribute(node.parent) && ignoredAttribute(node.parent))) {
      outputs.push(JSON.stringify({ expression: normalized(node.expression), context: contextFor(node) }));
    }
    if (ts.isJsxText(node) && node.text.trim()) {
      textContent.push(node.text.replace(/\s+/g, " ").trim());
    }
    ts.forEachChild(node, child => visit(child, inJsx || isJsx(node)));
  }
  visit(source);
  return {
    parseErrors: ((source as any).parseDiagnostics as ts.Diagnostic[])
      .map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")),
    calls, code,
    guardedAttributes: guardedAttributes.sort(),
    outputs: outputs.sort(),
    mounts: mounts.sort(),
    stepNumbers: stepNumbers.sort(),
    textContent: textContent.sort(),
  };
}

/** Multiset difference preserves original outputs and copy while allowing new
 * presentation labels. Ordered call/code and mount equality are separate. */
export function missingSupportContracts(original: readonly string[], candidate: readonly string[]) {
  const counts = new Map<string, number>();
  for (const value of candidate) counts.set(value, (counts.get(value) ?? 0) + 1);
  return original.filter(value => {
    const remaining = counts.get(value) ?? 0;
    if (!remaining) return true;
    counts.set(value, remaining - 1);
    return false;
  });
}
