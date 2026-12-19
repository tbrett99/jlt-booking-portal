import { readFileSync } from "node:fs";
import ts from "typescript";
import { TRPCError } from "@trpc/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBillingRequest, createBillingRequestFlow } from "./gocardless";

// Contract: POST /billing_requests is mandate-only; customer details belong to
// POST /billing_request_flows. See GoCardless's billing-request and
// billing-request-flow API references, not a mock of either helper.
const baseUrl = "https://api.gocardless.com";
const sandboxToken = "sandbox-synthetic-mandate-format-test-not-a-real-token";
const mandateOnly = { billing_requests: { mandate_request: { scheme: "bacs" } } };
const billingRequest = { id: "BRQ-TEST-REPLACEMENT", status: "pending", mandate_request: { scheme: "bacs" } };
const hostedFlow = { id: "BRF-TEST-REPLACEMENT", authorisation_url: "https://pay.gocardless.com/flow/TEST-ONLY" };
const redirectUri = "https://portal.thejltgroup.co.uk/dashboard?directDebitUpdated=1";
const exitUri = "https://portal.thejltgroup.co.uk/dashboard";

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function installFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const mock = vi.fn((url: string | URL | Request, init?: RequestInit) => {
    if (typeof url !== "string" || !init) throw new Error("Unexpected fetch signature");
    return handler(url, init);
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

function expectPost(url: string, init: RequestInit, path: string, body: unknown) {
  expect(url).toBe(`${baseUrl}${path}`);
  expect(init.method).toBe("POST");
  expect(init.headers).toEqual({
    Authorization: `Bearer ${sandboxToken}`,
    "GoCardless-Version": "2015-07-06",
    "Content-Type": "application/json",
    Accept: "application/json",
  });
  expect(init.signal).toBeInstanceOf(AbortSignal);
  expect(JSON.parse(String(init.body))).toEqual(body);
}

beforeEach(() => {
  // Never read a real provider credential, even if this test is run outside the
  // clean-environment/network-namespace runner. Only fetch is mocked for helpers.
  vi.stubEnv("GOCARDLESS_ACCESS_TOKEN", sandboxToken);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("actual GoCardless mandate-only Billing Request HTTP payload", () => {
  it.each([
    { label: "full names and email", opts: { givenName: "Ada", familyName: "Lovelace", email: "ada@example.invalid" } },
    { label: "given name only", opts: { givenName: "Ada" } },
    { label: "family name only", opts: { familyName: "Lovelace" } },
    { label: "email only", opts: { email: "ada@example.invalid" } },
    { label: "partial details with empty fields", opts: { givenName: "Ada", familyName: "", email: "" } },
    { label: "all empty strings", opts: { givenName: "", familyName: "", email: "" } },
    { label: "all undefined", opts: { givenName: undefined, familyName: undefined, email: undefined } },
    { label: "no customer details", opts: {} },
  ])("sends exactly mandate_request: bacs with $label, without a fee/payment/subscription", async ({ opts }) => {
    const fetch = installFetch((url, init) => {
      expectPost(url, init, "/billing_requests", mandateOnly);
      return response({ billing_requests: billingRequest });
    });

    expect(await createBillingRequest(opts)).toEqual(billingRequest);
    expect(fetch).toHaveBeenCalledTimes(1);
    // Exact envelope and one exact endpoint also exclude payment_request,
    // subscription_request, joining-fee charges, and extra creation calls.
  });
});

describe("actual GoCardless hosted Billing Request Flow HTTP payload", () => {
  it.each([
    {
      label: "full names and email",
      customer: { givenName: "Ada", familyName: "Lovelace Byron", email: "ada@example.invalid" },
      prefill: { given_name: "Ada", family_name: "Lovelace Byron", email: "ada@example.invalid" },
    },
    { label: "given name only", customer: { givenName: "Ada" }, prefill: { given_name: "Ada" } },
    { label: "family name only", customer: { familyName: "Lovelace" }, prefill: { family_name: "Lovelace" } },
    { label: "email only", customer: { email: "ada@example.invalid" }, prefill: { email: "ada@example.invalid" } },
    {
      label: "partial details omitting empty names",
      customer: { givenName: "", familyName: "", email: "ada@example.invalid" },
      prefill: { email: "ada@example.invalid" },
    },
    { label: "empty object", customer: {}, prefill: undefined },
    { label: "all empty strings", customer: { givenName: "", familyName: "", email: "" }, prefill: undefined },
    { label: "all undefined", customer: { givenName: undefined, familyName: undefined, email: undefined }, prefill: undefined },
    { label: "no customer object", customer: undefined, prefill: undefined },
  ])("preserves links/redirects with $label and omits empty prefills", async ({ customer, prefill }) => {
    const fetch = installFetch((url, init) => {
      expectPost(url, init, "/billing_request_flows", {
        billing_request_flows: {
          redirect_uri: redirectUri,
          exit_uri: exitUri,
          links: { billing_request: billingRequest.id },
          ...(prefill && { prefilled_customer: prefill }),
        },
      });
      return response({ billing_request_flows: hostedFlow });
    });

    expect(await createBillingRequestFlow({
      billingRequestId: billingRequest.id, redirectUri, exitUri, prefilledCustomer: customer,
    })).toEqual(hostedFlow);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("defaults exit_uri to redirect_uri without creating an empty prefilled_customer", async () => {
    const fetch = installFetch((url, init) => {
      expectPost(url, init, "/billing_request_flows", {
        billing_request_flows: {
          redirect_uri: redirectUri,
          exit_uri: redirectUri,
          links: { billing_request: billingRequest.id },
        },
      });
      return response({ billing_request_flows: hostedFlow });
    });
    await createBillingRequestFlow({ billingRequestId: billingRequest.id, redirectUri });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

// Read routers.ts as data, then execute its actual mutation arrow, not a copied
// handler or a source-string assertion. No router/backend/DB/email bootstrap is
// imported. Only external user/DB/email dependencies are supplied as doubles;
// both GoCardless helpers and their error handling remain real.
type Callback = (args: { input: Record<string, unknown>; ctx: { user: { id: number; name?: string; email?: string } } }) => Promise<unknown>;
function actualGoCardlessMutation(name: string, dependencies: Record<string, unknown>): Callback {
  const source = readFileSync(new URL("./routers.ts", import.meta.url), "utf8");
  const ast = ts.createSourceFile("routers.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const properties: ts.PropertyAssignment[] = [];
  function visit(node: ts.Node) {
    if (ts.isPropertyAssignment(node) && node.name.getText(ast) === "gocardless") properties.push(node);
    ts.forEachChild(node, visit);
  }
  visit(ast);
  if (properties.length !== 1) throw new Error("Expected one actual gocardless router");
  const routerCall = properties[0].initializer;
  if (!ts.isCallExpression(routerCall) || routerCall.expression.getText(ast) !== "router") throw new Error("Missing GoCardless router call");
  const routes = routerCall.arguments[0];
  if (!routes || !ts.isObjectLiteralExpression(routes)) throw new Error("Missing GoCardless route object");
  const route = routes.properties.find(property => ts.isPropertyAssignment(property) && property.name.getText(ast) === name);
  if (!route || !ts.isPropertyAssignment(route)) throw new Error(`Missing actual ${name} route`);
  const mutation = route.initializer;
  if (!ts.isCallExpression(mutation) || !ts.isPropertyAccessExpression(mutation.expression) || mutation.expression.name.text !== "mutation") {
    throw new Error(`Missing actual ${name} mutation`);
  }
  const callback = mutation.arguments[0];
  if (mutation.arguments.length !== 1 || !callback || !ts.isArrowFunction(callback)) throw new Error("Expected one actual mutation arrow");
  // Future runtime imports must not silently circumvent this isolated harness.
  function rejectImports(node: ts.Node) {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) throw new Error("Handler added a runtime import; explicitly isolate it before testing");
    ts.forEachChild(node, rejectImports);
  }
  rejectImports(callback);
  const javascript = ts.transpileModule(`const callback = ${callback.getText(ast)};`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  return new Function(...Object.keys(dependencies), `"use strict";\n${javascript}\nreturn callback;`)(...Object.values(dependencies));
}

function replacementHarness() {
  const agent = { id: 42, name: "  Ada   Lovelace Byron  ", email: "ada@example.invalid", bankAccountLastFour: "6789" };
  const current = {
    id: 73, userId: agent.id, mandateId: "MD-ORIGINAL", status: "active",
    billingRequestId: "BRQ-ORIGINAL", billingRequestFlowId: "BRF-ORIGINAL", preferredPaymentDay: 7,
    joiningFeePaidAt: new Date("2024-01-03T09:00:00.000Z"), createdAt: new Date("2024-01-01T09:00:00.000Z"),
  };
  const history = {
    replacements: [{ id: 90, userId: agent.id, previousMandateId: "MD-EARLIER", replacementMandateId: "MD-ORIGINAL", preferredPaymentDay: 7, status: "linked" }],
    subscriptions: [{ id: 91, userId: agent.id, mandateId: "MD-ORIGINAL", subscriptionId: "SB-ORIGINAL", amountPence: 2999, dayOfMonth: 7, startDate: "2024-02-07" }],
    receipts: [{ id: 92, userId: agent.id, paymentId: "PM-JOINING-FEE", amount: 5000, status: "paid_out", occurredAt: "2024-01-03T09:00:00.000Z" }],
  };
  const original = structuredClone({ agent, current, history });
  const events: string[] = [];
  let openReplacement: Record<string, unknown> | null = null;
  const dependencies = {
    createBillingRequest,
    createBillingRequestFlow,
    TRPCError,
    getUserById: vi.fn(async () => agent),
    getOpenGcMandateReplacementByUserId: vi.fn(async () => openReplacement),
    getGcMandateByUserId: vi.fn(async () => current),
    createGcMandateReplacement: vi.fn(async (row: Record<string, unknown>) => {
      events.push("write:replacement");
      openReplacement = structuredClone(row);
      return { insertId: 100 };
    }),
    updateGcMandate: vi.fn(async (_id: number, patch: Partial<typeof current>) => {
      events.push("write:current");
      Object.assign(current, patch);
    }),
    sendDirectEmail: vi.fn(async (_message: { toEmail: string; toName: string; subject: string; html: string; userId: number; triggerKey: string }) => {
      events.push("email"); return { success: true };
    }),
  };
  return {
    agent, current, history, original, events, dependencies,
    callback: actualGoCardlessMutation("adminRequestMandateReplacement", dependencies),
    args: { input: { userId: agent.id, preferredPaymentDay: 22 }, ctx: { user: { id: 501 } } },
    setOpenReplacement: (row: Record<string, unknown>) => { openReplacement = row; },
  };
}

function replacementFlowBody() {
  return {
    billing_request_flows: {
      redirect_uri: redirectUri, exit_uri: exitUri, links: { billing_request: billingRequest.id },
      prefilled_customer: { given_name: "Ada", family_name: "Lovelace Byron", email: "ada@example.invalid" },
    },
  };
}

function expectNoReplacementWritesOrEmail(harness: ReturnType<typeof replacementHarness>) {
  expect(harness.dependencies.createGcMandateReplacement).not.toHaveBeenCalled();
  expect(harness.dependencies.updateGcMandate).not.toHaveBeenCalled();
  expect(harness.dependencies.sendDirectEmail).not.toHaveBeenCalled();
  expect({ agent: harness.agent, current: harness.current, history: harness.history }).toEqual(harness.original);
}

describe("actual CRM replacement mutation with real GoCardless HTTP helpers", () => {
  it("awaits two valid sequential POSTs before audit/current writes and secure email; preserves original financial/history fields", async () => {
    const harness = replacementHarness();
    let resolveRequest!: (value: Response) => void;
    let resolveFlow!: (value: Response) => void;
    const requestResponse = new Promise<Response>(resolve => { resolveRequest = resolve; });
    const flowResponse = new Promise<Response>(resolve => { resolveFlow = resolve; });
    const fetch = installFetch((url, init) => {
      if (url === `${baseUrl}/billing_requests`) {
        expectPost(url, init, "/billing_requests", mandateOnly);
        harness.events.push("POST:/billing_requests");
        return requestResponse;
      }
      expectPost(url, init, "/billing_request_flows", replacementFlowBody());
      harness.events.push("POST:/billing_request_flows");
      return flowResponse;
    });

    const result = harness.callback(harness.args);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expectNoReplacementWritesOrEmail(harness);
    resolveRequest(response({ billing_requests: billingRequest }));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expectNoReplacementWritesOrEmail(harness);
    resolveFlow(response({ billing_request_flows: hostedFlow }));
    expect(await result).toEqual({ success: true, authorisationUrl: hostedFlow.authorisation_url });

    expect(harness.events).toEqual([
      "POST:/billing_requests", "POST:/billing_request_flows", "write:replacement", "write:current", "email",
    ]);
    expect(harness.dependencies.getUserById).toHaveBeenCalledWith(42);
    expect(harness.dependencies.getOpenGcMandateReplacementByUserId).toHaveBeenCalledWith(42);
    expect(harness.dependencies.getGcMandateByUserId).toHaveBeenCalledWith(42);
    expect(harness.dependencies.createGcMandateReplacement).toHaveBeenCalledTimes(1);
    expect(harness.dependencies.createGcMandateReplacement).toHaveBeenCalledWith({
      userId: 42, previousMandateId: "MD-ORIGINAL", billingRequestId: billingRequest.id,
      billingRequestFlowId: hostedFlow.id, initiationMethod: "hosted_flow", status: "pending",
      preferredPaymentDay: 22, initiatedById: 501,
    });
    expect(harness.dependencies.updateGcMandate).toHaveBeenCalledTimes(1);
    expect(harness.dependencies.updateGcMandate).toHaveBeenCalledWith(73, {
      billingRequestId: billingRequest.id, billingRequestFlowId: hostedFlow.id, status: "pending", preferredPaymentDay: 22,
    });
    expect(harness.current).toEqual({
      ...harness.original.current, billingRequestId: billingRequest.id, billingRequestFlowId: hostedFlow.id,
      status: "pending", preferredPaymentDay: 22,
    });
    expect(harness.current.joiningFeePaidAt).toEqual(harness.original.current.joiningFeePaidAt);
    expect(harness.current.mandateId).toBe("MD-ORIGINAL");
    expect(harness.agent).toEqual(harness.original.agent);
    expect(harness.history).toEqual(harness.original.history);
    expect(harness.dependencies.sendDirectEmail).toHaveBeenCalledTimes(1);
    const email = harness.dependencies.sendDirectEmail.mock.calls[0][0];
    expect(email).toEqual({
      toEmail: harness.agent.email, toName: harness.agent.name,
      subject: "Action required: update your Direct Debit details", html: expect.any(String),
      userId: 42, triggerKey: "direct_debit_mandate_replacement",
    });
    expect(email.html).toContain(`href="${hostedFlow.authorisation_url}"`);
    expect(email.html).toContain("It does not take a payment");
    expect(email.html).toContain("will not change your Portal login or commission/reimbursement bank details");

    // A second invocation sees the persisted pending audit row and must stop
    // before either provider POST, before further writes, and before emailing.
    const currentAfterFirst = structuredClone(harness.current);
    await expect(harness.callback(harness.args)).rejects.toMatchObject({ code: "CONFLICT", message: expect.stringContaining("already awaiting") });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(harness.dependencies.createGcMandateReplacement).toHaveBeenCalledTimes(1);
    expect(harness.dependencies.updateGcMandate).toHaveBeenCalledTimes(1);
    expect(harness.dependencies.sendDirectEmail).toHaveBeenCalledTimes(1);
    expect(harness.current).toEqual(currentAfterFirst);
    expect(harness.history).toEqual(harness.original.history);
  });

  it("blocks an already-pending request before any provider POST, row write, or email", async () => {
    const harness = replacementHarness();
    harness.setOpenReplacement({ id: 101, userId: 42, status: "pending" });
    const fetch = installFetch(() => { throw new Error("Provider must not be contacted"); });
    await expect(harness.callback(harness.args)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fetch).not.toHaveBeenCalled();
    expect(harness.dependencies.getGcMandateByUserId).not.toHaveBeenCalled();
    expectNoReplacementWritesOrEmail(harness);
  });

  it.each(["/billing_requests", "/billing_request_flows"])("propagates an actual HTTP 400 at %s without email or replacement/current writes", async failedPath => {
    const harness = replacementHarness();
    const fetch = installFetch((url, init) => {
      const path = url.slice(baseUrl.length);
      expectPost(url, init, path, path === "/billing_requests" ? mandateOnly : replacementFlowBody());
      if (path === failedPath) {
        return response({ error: {
          message: "Invalid document structure", type: "invalid_api_usage",
          errors: [{ reason: "invalid_structure", message: "prefilled_customer is not a permitted key", request_pointer: failedPath }],
        } }, 400);
      }
      if (path !== "/billing_requests") throw new Error("Unexpected provider endpoint");
      return response({ billing_requests: billingRequest });
    });
    await expect(harness.callback(harness.args)).rejects.toThrow(/GoCardless API error 400: Invalid document structure[\s\S]*prefilled_customer is not a permitted key/);
    expect(fetch).toHaveBeenCalledTimes(failedPath === "/billing_requests" ? 1 : 2);
    expect(harness.dependencies.getGcMandateByUserId).not.toHaveBeenCalled();
    expectNoReplacementWritesOrEmail(harness);
  });
});

describe("actual standard DD setup mutation uses the same mandate-only helper", () => {
  it("creates only the request and hosted flow, preserving the existing redirects and local setup behavior", async () => {
    const events: string[] = [];
    const createGcMandate = vi.fn(async (_row: Record<string, unknown>) => { events.push("write:setup"); return { insertId: 74 }; });
    const callback = actualGoCardlessMutation("initDdSetup", { createBillingRequest, createBillingRequestFlow, createGcMandate });
    const origin = "https://portal.example.invalid";
    const fetch = installFetch((url, init) => {
      if (url === `${baseUrl}/billing_requests`) {
        expectPost(url, init, "/billing_requests", mandateOnly);
        events.push("POST:/billing_requests");
        return response({ billing_requests: billingRequest });
      }
      expectPost(url, init, "/billing_request_flows", {
        billing_request_flows: {
          redirect_uri: `${origin}/dd-complete`, exit_uri: `${origin}/dd-setup`, links: { billing_request: billingRequest.id },
          prefilled_customer: { given_name: "Ada", family_name: "Lovelace", email: "ada@example.invalid" },
        },
      });
      events.push("POST:/billing_request_flows");
      return response({ billing_request_flows: hostedFlow });
    });
    expect(await callback({
      input: { preferredPaymentDay: 15, origin }, ctx: { user: { id: 42, name: "Ada Lovelace", email: "ada@example.invalid" } },
    })).toEqual({ authorisationUrl: hostedFlow.authorisation_url });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(events).toEqual(["POST:/billing_requests", "POST:/billing_request_flows", "write:setup"]);
    expect(createGcMandate).toHaveBeenCalledTimes(1);
    expect(createGcMandate).toHaveBeenCalledWith({
      userId: 42, billingRequestId: billingRequest.id, billingRequestFlowId: hostedFlow.id,
      preferredPaymentDay: 15, joiningFeePaidAt: expect.any(Date),
    });
  });
});
