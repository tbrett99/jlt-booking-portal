// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";

const mock = vi.hoisted(() => ({
  access: {
    instructor: true,
    engagement: true,
    courseIds: [7],
    schemaAvailable: true,
  },
  error: null as { message: string } | null,
  desktop: false,
  listeners: [] as (() => void)[],
}));
vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: {
      id: 9,
      role: "agent",
      name: "Assigned Agent",
      portalStatus: "active",
      isActive: true,
      mustChangePassword: false,
    },
  }),
}));
vi.mock("@/lib/trpc", () => ({
  trpc: {
    staffAccess: {
      mine: {
        useQuery: () => ({
          data: mock.access,
          error: mock.error,
          isLoading: false,
          refetch: vi.fn(),
        }),
      },
    },
  },
}));
vi.mock("./StaffInstructor", () => ({
  default: () => React.createElement("h1", null, "Assigned instructor"),
}));
vi.mock("./StaffEngagement", () => ({
  default: () => React.createElement("h1", null, "Assigned engagement"),
}));
vi.mock("./StaffCalls", () => ({
  default: () => React.createElement("h1", null, "Assigned call diary"),
}));
vi.mock("./StaffHolidays", () => ({
  default: () => React.createElement("h1", null, "Assigned holidays"),
}));
import StaffWorkspace from "./StaffWorkspace";

const owned = [
  "admin/AdminStaffAccess.tsx",
  "business/AdminBusinessStaff.tsx",
  "business/BusinessStaffWorkspace.tsx",
  "staff/StaffWorkspace.tsx",
  "staff/StaffInstructor.tsx",
  "staff/StaffEngagement.tsx",
  "staff/StaffActions.tsx",
  "staff/StaffCheckIns.tsx",
  "staff/StaffMarking.tsx",
  "staff/StaffImageUpload.tsx",
];
const source = (file: string, original = false) =>
  readFileSync(
    resolve(
      original ? "/home/ubuntu/jlt-booking-portal" : process.cwd(),
      "client/src/pages",
      file
    ),
    "utf8"
  );
const parse = (file: string, original = false) =>
  ts.createSourceFile(
    file,
    source(file, original),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
const printer = ts.createPrinter({ removeComments: true });
const print = (node: ts.Node, file: ts.SourceFile) => {
  const printed = printer.printNode(ts.EmitHint.Unspecified, node, file);
  // The printer preserves some source line breaks; ignore only token trivia.
  // Literal values, operators, order, guards and payload fields remain exact.
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, printed);
  const tokens: [number, string][] = [];
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    tokens.push([token, scanner.getTokenText()]);
  }
  return JSON.stringify(tokens.filter(([token], index) =>
    !(token === ts.SyntaxKind.CommaToken &&
      (tokens[index + 1]?.[0] === ts.SyntaxKind.CloseBraceToken ||
       tokens[index + 1]?.[0] === ts.SyntaxKind.CloseParenToken))
  ));
};
function collect(file: ts.SourceFile, predicate: (node: ts.Node) => boolean) {
  const result: string[] = [];
  function visit(node: ts.Node) {
    if (predicate(node)) result.push(print(node, file));
    ts.forEachChild(node, visit);
  }
  visit(file);
  return result;
}
const protectedCall = (node: ts.Node) =>
  ts.isCallExpression(node) &&
  /(?:\.(?:useQuery|useMutation|useUtils|invalidate|mutate|mutateAsync)|^(?:fileBase64|safeEvidenceUrl|safeAssessmentDownload|privateSetupUrl|readBusinessStaffPermissions)|(?:window\.confirm|navigator\.clipboard\.writeText))$/.test(
    node.expression.getText()
  );
const protectedAttribute = (node: ts.Node) =>
  ts.isJsxAttribute(node) &&
  /^(?:value|checked|disabled|required|min|max|minLength|maxLength|accept|type|onSubmit|onClick|onChange|onCheckedChange|onFocus|onUploaded|onSaved|onRefresh|retry)$/.test(
    node.name.getText()
  );

function actionControlBinding(file: ts.SourceFile, label: string) {
  const matches: ts.JsxElement[] = [];
  function hasLabel(node: ts.Node): boolean {
    if (ts.isJsxText(node)) return node.text.trim() === label;
    if (ts.isStringLiteral(node)) return node.text === label;
    return ts.forEachChild(node, hasLabel) === true;
  }
  function hasAssignmentHeading(node: ts.Node): boolean {
    if (ts.isJsxText(node)) return node.text.trim() === "Assign this Action?";
    return ts.forEachChild(node, hasAssignmentHeading) === true;
  }
  function visit(node: ts.Node) {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText() === "Button" &&
        node.children.some(hasLabel)) {
      // Cancel occurs in other forms too; bind only to assignment confirmation.
      if (label !== "Cancel" || (() => {
        for (let parent = node.parent; parent; parent = parent.parent) {
          if (ts.isJsxElement(parent) && parent.openingElement.tagName.getText() === "section" &&
              parent.children.some(child => ts.isJsxElement(child) &&
                child.openingElement.tagName.getText() === "h3" &&
                hasAssignmentHeading(child))) return true;
        }
        return false;
      })()) matches.push(node);
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  expect(matches, `unique ${label} control`).toHaveLength(1);
  const control = matches[0];
  const guards: string[] = [];
  for (let parent: ts.Node | undefined = control.parent; parent; parent = parent.parent) {
    if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
        parent.right.pos <= control.pos && parent.right.end >= control.end) {
      // The new aside's sole layout-visibility guard does not replace a control guard.
      const condition = ts.isParenthesizedExpression(parent.left) ? parent.left.expression : parent.left;
      const content = ts.isParenthesizedExpression(parent.right) ? parent.right.expression : parent.right;
      const layoutGuard = ts.isBinaryExpression(condition) &&
        condition.operatorToken.kind === ts.SyntaxKind.BarBarToken &&
        condition.left.getText() === "editing !== undefined" &&
        condition.right.getText() === "publishTarget" &&
        ts.isJsxElement(content) && content.openingElement.tagName.getText() === "aside" &&
        content.openingElement.attributes.properties.some(attribute =>
          ts.isJsxAttribute(attribute) && attribute.name.getText() === "aria-label" &&
          attribute.initializer && ts.isStringLiteral(attribute.initializer) &&
          attribute.initializer.text === "Action draft and assignment"
        );
      if (!layoutGuard) guards.push(print(parent.left, file));
    }
  }
  return {
    attributes: control.openingElement.attributes.properties.filter(protectedAttribute)
      .map(attribute => print(attribute, file)).sort(),
    labels: control.children.filter(ts.isJsxExpression)
      .map(child => child.expression ? print(child.expression, file) : ""),
    guards,
  };
}

describe("workspaces presentation-only source reconstruction", () => {
  it.each(owned)(
    "preserves operational calls, validation and existing control callbacks in %s",
    file => {
      const before = parse(file, true);
      const after = parse(file);
      expect(collect(after, protectedCall)).toEqual(
        collect(before, protectedCall)
      );
      const originalAttributes = collect(before, protectedAttribute);
      const currentAttributes = collect(after, protectedAttribute);
      // Sorting preserves every canonical name/expression and duplicate count,
      // while allowing presentation-only document-order changes.
      expect(currentAttributes.sort()).toEqual(originalAttributes.sort());
      if (file === "staff/StaffActions.tsx") {
        for (const label of ["New Action", "Edit draft", "Assign Action", "View assignments", "Hide learners", "Confirm assignment", "Cancel"]) {
          expect(actionControlBinding(after, label)).toEqual(
            actionControlBinding(before, label)
          );
        }
      }
      expect((after as any).parseDiagnostics).toHaveLength(0);
      function visit(node: ts.Node) {
        if (ts.isJsxAttributes(node)) {
          const names = node.properties
            .filter(ts.isJsxAttribute)
            .map(attribute => attribute.name.getText());
          expect(new Set(names).size).toBe(names.length);
        }
        ts.forEachChild(node, visit);
      }
      visit(after);
    }
  );
  it("retains all restricted staff route declarations and omits recognition reads", () => {
    const route = (node: ts.Node) =>
      ts.isJsxSelfClosingElement(node) && node.tagName.getText() === "Route";
    expect(collect(parse("staff/StaffWorkspace.tsx"), route)).toEqual(
      collect(parse("staff/StaffWorkspace.tsx", true), route)
    );
    expect(source("staff/StaffWorkspace.tsx")).not.toMatch(
      /momentum\.mine|AgentMomentumIndicator|trailblazer/
    );
    expect(source("business/BusinessStaffWorkspace.tsx")).not.toMatch(
      /momentum\.mine|AgentMomentumIndicator|trailblazer/
    );
  });
  it("contains bounded tables/dialogs and retained explicit desktop layouts", () => {
    const business = source("business/AdminBusinessStaff.tsx");
    expect(business.match(/portal-table-scroll/g)).toHaveLength(2);
    expect(business.match(/max-h-\[calc\(100dvh-2rem\)\]/g)).toHaveLength(2);
    expect(business).toContain("lg:grid-cols-[minmax(0,1fr)_390px]");
    expect(source("staff/StaffInstructor.tsx")).toContain(
      "lg:grid-cols-[270px_minmax(0,1fr)]"
    );
    expect(source("staff/StaffCheckIns.tsx")).toContain(
      "lg:grid-cols-[310px_minmax(0,1fr)]"
    );
    expect(source("staff/StaffActions.tsx")).toContain(
      "portal-form-grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_200px]"
    );
    expect(source("staff/StaffMarking.tsx")).toContain("portal-filters");
    expect(source("staff/StaffImageUpload.tsx")).toContain("portal-panel");
  });
});

let container: HTMLDivElement;
let root: Root;
async function settle() {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 30));
  });
}
async function render() {
  await act(async () => {
    root.render(React.createElement(StaffWorkspace));
  });
  await settle();
}
function menuButton() {
  return container.querySelector<HTMLButtonElement>(
    'button[aria-label="Open staff menu"]'
  )!;
}
async function open() {
  await act(async () => {
    menuButton().click();
  });
  await settle();
}
async function escape() {
  await act(async () => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
  });
  await settle();
}
beforeEach(() => {
  (globalThis as any).React = React;
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  mock.access = {
    instructor: true,
    engagement: true,
    courseIds: [7],
    schemaAvailable: true,
  };
  mock.error = null;
  mock.desktop = false;
  mock.listeners = [];
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      get matches() {
        return mock.desktop;
      },
      media: "(min-width: 1024px)",
      addEventListener: (_: string, callback: () => void) =>
        mock.listeners.push(callback),
      removeEventListener: vi.fn(),
    }))
  );
  window.history.replaceState(null, "", "/staff");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("restricted staff phone drawer", () => {
  it("starts closed, opens a labelled full navigation, closes on Escape and restores focus", async () => {
    await render();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(menuButton().getAttribute("aria-expanded")).toBe("false");
    menuButton().focus();
    await open();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("Staff menu");
    expect(
      dialog.querySelector('a[href="/staff"][aria-current="page"]')
    ).not.toBeNull();
    expect(
      dialog.querySelector('a[href="/staff/instructor"]')?.textContent
    ).toContain("Instructor");
    expect(dialog.querySelector('a[href="/dashboard"]')?.textContent).toContain(
      "My Agent Portal"
    );
    await escape();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(menuButton().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(menuButton());
  });
  it("closes after existing route navigation without changing the agent identity or permissions", async () => {
    await render();
    await open();
    await act(async () => {
      document
        .querySelector<HTMLAnchorElement>(
          '[role="dialog"] a[href="/staff/instructor"]'
        )!
        .click();
    });
    await settle();
    expect(window.location.pathname).toBe("/staff/instructor");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(container.textContent).toContain("Assigned instructor");
    expect(mock.access.courseIds).toEqual([7]);
  });
  it("keeps failed access fail-closed in the drawer and closes on desktop boundary", async () => {
    mock.error = { message: "Permission check unavailable" };
    await render();
    expect(container.textContent).toContain(
      "Staff access could not be checked"
    );
    await open();
    expect(
      document.querySelector('[role="dialog"] a[href="/staff/instructor"]')
    ).toBeNull();
    expect(
      document.querySelector('[role="dialog"] a[href="/staff/engagement"]')
    ).toBeNull();
    expect(
      document.querySelector('[role="dialog"] a[href="/dashboard"]')
    ).not.toBeNull();
    await act(async () => {
      mock.desktop = true;
      mock.listeners.forEach(callback => callback());
    });
    await settle();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
});
