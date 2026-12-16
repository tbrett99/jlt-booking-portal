import { describe, expect, it } from "vitest";
import { TRPCError } from "@trpc/server";
import { projectReadOnlyResponse } from "./read-only-response";

// Fixtures only. No router/bootstrap import, database, environment lookup or provider.
const timestamp = new Date("2026-01-02T03:04:05Z");
const secret = "fixture-only-credential-do-not-expose";
const notes =
  "Ordinary business note: discuss £125.50 commission and dietary needs.";
const html =
  '<p>Training: keep passwords secure; contact alex@example.test.</p><a href="https://documents.example.test/guide.pdf">Download guide</a>';

function project<T>(path: string, input: T): T {
  const before = structuredClone(input);
  const output = projectReadOnlyResponse(path, input);
  expect(structuredClone(input)).toEqual(before);
  if (input !== null && typeof input === "object")
    expect(output).not.toBe(input);
  return output;
}

function absent(output: unknown): void {
  expect(JSON.stringify(output)).not.toContain(secret);
}

function fixedFailure(work: () => unknown): void {
  try {
    work();
    throw new Error("Expected a projection failure");
  } catch (error) {
    expect(error).toBeInstanceOf(TRPCError);
    expect((error as TRPCError).code).toBe("INTERNAL_SERVER_ERROR");
    expect((error as Error).message).toBe(
      "Read-only response could not be safely projected."
    );
    expect((error as Error).cause).toBeUndefined();
  }
}

describe("projectReadOnlyResponse source-reviewed response projections", () => {
  it("apiKeys.list exposes only the specified root metadata", () => {
    const safe = {
      id: 1,
      name: "Agency key",
      agencyName: "Alex Travel",
      createdById: 12,
      lastUsedAt: timestamp,
      isActive: true,
      createdAt: timestamp,
    };
    const output = project("apiKeys.list", [
      {
        ...safe,
        keyHash: secret,
        keyPrefix: secret,
        rawKey: secret,
        notes: secret,
        unknown: secret,
      },
    ]);
    expect(output).toEqual([safe]);
    absent(output);
    expect(output[0].createdAt).toBeInstanceOf(Date);
    expect(output[0].createdAt).not.toBe(timestamp);
  });

  it("oauthClients.list retains public client ID but no credential or redirect configuration", () => {
    const safe = {
      id: 2,
      name: "CRM app",
      clientId: "public-client-id",
      isActive: true,
      createdById: 12,
      createdAt: timestamp,
    };
    const output = project("oauthClients.list", [
      {
        ...safe,
        clientSecretHash: secret,
        clientSecretPrefix: secret,
        redirectUri: secret,
        logoUrl: secret,
      },
    ]);
    expect(output).toEqual([safe]);
    absent(output);
  });

  const safeSupplier = {
    id: 4,
    name: "Travel Supplier",
    categories: "Tours",
    locations: "UK",
    travelTypes: "Family;Safari",
    imageUrl:
      "https://pub-fixture.r2.dev/supplier-logos/4-logo-1700000000000.webp",
    commission: "12.50%",
    accountManager: "Alex",
    phone: "01234 567890",
    email: "alex@example.test",
    outOfHoursContactName: "Morgan",
    outOfHoursPhone: "07700 900123",
    outOfHoursEmail: "help@example.test",
    credentialStage: 2,
    isActive: 1,
    sortOrder: 3,
    priceTier: "premium",
    aiEnrichedAt: timestamp,
    requiresLoginRequest: true,
    isPreferredPartner: true,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const supplier = {
    ...safeSupplier,
    loginUsername: secret,
    loginPassword: secret,
    adminPassword: secret,
    agencyId: secret,
    tradeWebsite: secret,
    publicWebsite: secret,
    additionalWebsite: secret,
    adminNotes: secret,
    loginRequestNotes: secret,
    aiSummary: secret,
    description: secret,
  };

  it("suppliers.list projects supplier rows and preserves the actual pagination envelope", () => {
    const envelope = {
      suppliers: [supplier],
      total: 40,
      page: 2,
      pageSize: 24,
      totalPages: 2,
      agentStage: 3,
      unknown: secret,
    };
    const output = project("suppliers.list", envelope);
    expect(output).toEqual({
      suppliers: [safeSupplier],
      total: 40,
      page: 2,
      pageSize: 24,
      totalPages: 2,
      agentStage: 3,
    });
    absent(output);
  });

  it("suppliers.get exposes positive supplier metadata including contact PII and commission", () => {
    const output = project("suppliers.get", supplier);
    expect(output).toEqual(safeSupplier);
    absent(output);
  });

  it("suppliers.preferredPartners projects root supplier rows", () => {
    const output = project("suppliers.preferredPartners", [supplier]);
    expect(output).toEqual([safeSupplier]);
    absent(output);
  });

  it.each([
    "https://trade.example.test/supplier-logos/4-logo-1700000000000.webp",
    "https://pub-fixture.r2.dev/trade/login",
    "https://pub-fixture.r2.dev/supplier-logos/4-logo-1700000000000.webp?token=secret",
    "https://user:pass@pub-fixture.r2.dev/supplier-logos/4-logo-1700000000000.webp",
    "http://pub-fixture.r2.dev/supplier-logos/4-logo-1700000000000.webp",
    "https://pub-fixture.r2.dev.evil.test/supplier-logos/4-logo-1700000000000.webp",
    "https://pub-fixture.r2.dev:444/supplier-logos/4-logo-1700000000000.webp",
    "javascript:alert(1)",
  ])(
    "supplier imageUrl does not smuggle arbitrary trade capabilities: %s",
    imageUrl => {
      expect(
        project("suppliers.get", { ...supplier, imageUrl }).imageUrl
      ).toBeNull();
    }
  );

  it("retains a source-shaped read-storage CloudFront logo and absent/null images", () => {
    const imageUrl =
      "https://d123fixture.cloudfront.net/supplier-logos/4-logo-1700000000000.webp";
    expect(project("suppliers.get", { ...supplier, imageUrl }).imageUrl).toBe(
      imageUrl
    );
    expect(
      project("suppliers.get", { id: 4, imageUrl: null }).imageUrl
    ).toBeNull();
    expect(project("suppliers.get", { id: 4 })).toEqual({ id: 4 });
  });

  const safeLogin = {
    id: 8,
    userId: 5,
    prospectId: 7,
    supplierName: "Travel Supplier",
    welcomeEmailSentAt: timestamp,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  const login = {
    ...safeLogin,
    username: secret,
    password: secret,
    loginUrl: secret,
    notes: secret,
    encrypted: secret,
  };

  it.each([
    "crm.prospects.get",
    "crm.agentCrm.get",
    "crm.offboarding.getChasing",
    "crm.agentCrm.list",
  ])("projects known nested supplierLogins on CRM rows: %s", path => {
    const input = {
      rows: [
        {
          email: "alex@example.test",
          phone: "01234 567890",
          notes,
          amount: "125.50",
          profile: { supplierLogins: [login] },
        },
      ],
      total: 1,
    };
    const output = project(path, input);
    expect(output.rows[0]).toEqual({
      ...input.rows[0],
      profile: { supplierLogins: [safeLogin] },
    });
    absent(output);
  });

  it("projects the source-confirmed direct CRM supplier-login list", () => {
    const output = project("crm.supplierLogins.list", [login]);
    expect(output).toEqual([safeLogin]);
    absent(output);
  });

  const email = {
    id: 9,
    userId: 5,
    subject: "Your account",
    toName: "Alex",
    toEmail: "alex@example.test",
    status: "sent",
    sentAt: timestamp,
    bodyHtml: `<p>${secret}</p>`,
    bodyText: secret,
  };
  const emailMetadata = {
    id: 9,
    userId: 5,
    subject: "Your account",
    toName: "Alex",
    toEmail: "alex@example.test",
    status: "sent",
    sentAt: timestamp,
    bodyWithheld: true,
  };

  it("crm.agentEmailLog.list removes credential-bearing bodies while retaining email metadata and wrapper", () => {
    const output = project("crm.agentEmailLog.list", {
      rows: [email],
      total: 1,
    });
    expect(output).toEqual({ rows: [emailMetadata], total: 1 });
    absent(output);
  });

  it("crm.agentEmailLog.getBody withholds plaintext temporary-password/resume content", () => {
    const output = project("crm.agentEmailLog.getBody", email);
    expect(output).toEqual(emailMetadata);
    absent(output);
    expect(project("crm.agentEmailLog.getBody", null)).toBeNull();
  });

  const cachedEmail = {
    uid: "uid-12",
    subject: "Booking paperwork",
    from: "supplier@example.test",
    fromAddress: "supplier@example.test",
    date: timestamp,
    note: notes,
    bodyHtml: secret,
    bodyText: secret,
    snippet: secret,
    attachments: [
      {
        filename: "voucher.pdf",
        url: "https://documents.example.test/voucher.pdf",
        contentType: "application/pdf",
        size: 1024,
      },
    ],
    matchReasons: ["reference"],
    score: 100,
  };
  const {
    bodyHtml: _html,
    bodyText: _text,
    snippet: _snippet,
    ...cachedMetadata
  } = cachedEmail;

  it.each([
    "inbox.getEmailBody",
    "inbox.getLinkedEmails",
    "inbox.search",
    "inbox.searchForBooking",
  ])(
    "withholds cached external-mail content, not attachment downloads or metadata: %s",
    path => {
      const input =
        path === "inbox.searchForBooking"
          ? { results: [cachedEmail], cachedCount: 5, bookingId: 101 }
          : path === "inbox.getEmailBody"
            ? cachedEmail
            : [cachedEmail];
      const output = project(path, input);
      const expectedEmail = { ...cachedMetadata, bodyWithheld: true };
      expect(output).toEqual(
        path === "inbox.searchForBooking"
          ? { results: [expectedEmail], cachedCount: 5, bookingId: 101 }
          : path === "inbox.getEmailBody"
            ? expectedEmail
            : [expectedEmail]
      );
      absent(output);
    }
  );

  it("adds email bodyWithheld even when a known email row has no stored body", () => {
    expect(
      project("crm.agentEmailLog.list", {
        rows: [{ id: 1, subject: "Receipt" }],
        total: 1,
      })
    ).toEqual({
      rows: [{ id: 1, subject: "Receipt", bodyWithheld: true }],
      total: 1,
    });
  });

  it("payments.listForBooking removes ONLY payment row bearer ID", () => {
    const input = [
      {
        id: secret,
        amountPence: 12550,
        orderRef: "BOOK-42",
        status: "paid",
        ppsTransactionId: "txn-public-ref",
        ppsResponseCode: "0",
        ppsResponseMessage: notes,
        paidAt: timestamp,
        expiresAt: timestamp,
        createdAt: timestamp,
        createdByName: "Alex",
        ordinaryNested: { id: 3, notes },
      },
    ];
    const output = project("payments.listForBooking", input);
    const { id: _id, ...safe } = input[0];
    expect(output).toEqual([safe]);
    absent(output);
    expect(output[0].ordinaryNested.id).toBe(3);
  });

  it("crm.paymentConfig.get nulls each concrete hosted URL and derives configured state, retaining audit metadata", () => {
    const input = {
      id: 1,
      stripeJoiningFeeUrl: secret,
      businessClassDay1Url: secret,
      businessClassDay15Url: null,
      businessClassDay28Url: "",
      firstClassDay1Url: secret,
      firstClassDay15Url: null,
      firstClassDay28Url: secret,
      updatedById: 12,
      createdAt: timestamp,
      updatedAt: timestamp,
      notes,
    };
    const output = project("crm.paymentConfig.get", input);
    expect(output).toEqual({
      ...input,
      stripeJoiningFeeUrl: null,
      stripeJoiningFeeConfigured: true,
      businessClassDay1Url: null,
      businessClassDay1Configured: true,
      businessClassDay15Url: null,
      businessClassDay15Configured: false,
      businessClassDay28Url: null,
      businessClassDay28Configured: false,
      firstClassDay1Url: null,
      firstClassDay1Configured: true,
      firstClassDay15Url: null,
      firstClassDay15Configured: false,
      firstClassDay28Url: null,
      firstClassDay28Configured: true,
    });
    absent(output);
    expect(project("crm.paymentConfig.get", null)).toBeNull();
  });

  const approvedFields = [
    "name",
    "email",
    "phone",
    "crmEmail",
    "address",
    "addressLine1",
    "addressLine2",
    "city",
    "postcode",
    "county",
    "country",
    "dateOfBirth",
    "membershipTier",
  ];
  it.each([
    "crm.agentCrm.getMyChangeRequests",
    "crm.agentCrm.listChangeRequests",
  ])(
    "retains reviewed profile change values and ordinary correspondence: %s",
    path => {
      const rows = approvedFields.map(fieldName => ({
        id: 10,
        fieldName,
        fieldLabel: fieldName,
        currentValue: "Alex",
        requestedValue: "alex@example.test",
        reason: notes,
        status: "pending",
        createdAt: timestamp,
      }));
      const input = path.endsWith("listChangeRequests")
        ? rows.map(request => ({
            request,
            agentName: "Alex",
            agentEmail: "alex@example.test",
          }))
        : rows;
      expect(project(path, input)).toEqual(input);
    }
  );

  it.each([
    "crm.agentCrm.getMyChangeRequests",
    "crm.agentCrm.listChangeRequests",
  ])(
    "withholds unknown field current/requested values in the actual request shape: %s",
    path => {
      const request = {
        id: 10,
        fieldName: "adminPassword",
        fieldLabel: "Unknown field",
        currentValue: secret,
        requestedValue: secret,
        reason: notes,
        adminNote: "Please review",
        status: "pending",
        createdAt: timestamp,
      };
      const {
        currentValue: _current,
        requestedValue: _requested,
        ...metadata
      } = request;
      const wrapped = path.endsWith("listChangeRequests");
      const output = project(
        path,
        wrapped
          ? [{ request, agentName: "Alex", agentEmail: "alex@example.test" }]
          : [request]
      );
      expect(output).toEqual(
        wrapped
          ? [
              {
                request: { ...metadata, valuesWithheld: true },
                agentName: "Alex",
                agentEmail: "alex@example.test",
              },
            ]
          : [{ ...metadata, valuesWithheld: true }]
      );
      absent(output);
    }
  );

  it("unknown/missing fieldName is not authorized by a friendly fieldLabel", () => {
    expect(
      project("crm.agentCrm.getMyChangeRequests", [
        { fieldLabel: "email", requestedValue: secret, reason: notes },
      ])
    ).toEqual([{ fieldLabel: "email", reason: notes, valuesWithheld: true }]);
  });

  it("consumerSite.admin.listShowcaseEditRequests removes only nested request.draft", () => {
    const input = [
      {
        request: {
          id: 20,
          draft: { html: secret },
          status: "pending",
          reason: notes,
          reviewNote: "Please adjust the price",
          createdAt: timestamp,
        },
        showcaseTitle: "Holiday",
        destination: "UK",
        agentName: "Alex",
        draft: { ordinary: "unrelated wrapper value" },
      },
    ];
    const output = project(
      "consumerSite.admin.listShowcaseEditRequests",
      input
    );
    expect(output).toEqual([
      {
        ...input[0],
        request: {
          id: 20,
          status: "pending",
          reason: notes,
          reviewNote: "Please adjust the price",
          createdAt: timestamp,
        },
      },
    ]);
    absent(output);
  });

  it("staffCalls.get drops snapshots but retains the action ledger, private notes and outcomes", () => {
    const input = {
      call: { id: 1, notes },
      participants: [
        {
          id: 2,
          name: "Alex",
          privateNotes: notes,
          outcome: "Attended",
          sharedSummary: "Good progress",
        },
      ],
      history: [
        {
          id: 3,
          action: "updated",
          actorId: 4,
          createdAt: timestamp,
          notes,
          beforeState: secret,
          afterState: { credentials: secret },
        },
      ],
      followUps: [{ planId: 5, participantId: 2 }],
    };
    const output = project("staffCalls.get", input);
    expect(output).toEqual({
      ...input,
      history: [
        { id: 3, action: "updated", actorId: 4, createdAt: timestamp, notes },
      ],
    });
    absent(output);
  });

  it.each([
    "membershipPayments.listIssues",
    "membershipPayments.overview",
    "membershipPayments.accountDetail",
    "crm.agentCrm.getOverview",
  ])("replaces only present raw debug strings recursively: %s", path => {
    const input = {
      items: [
        {
          id: 1,
          email: "alex@example.test",
          lastError: secret,
          notes,
          outstandingPence: 12550,
        },
      ],
      health: { syncError: secret, lastError: null },
      mail: [{ lastError: "", status: "sent", notes }],
      contact: { phone: "07700 900123" },
      ordinary: { syncError: undefined, message: notes },
    };
    const output = project(path, input);
    expect(output).toEqual({
      ...input,
      items: [{ ...input.items[0], lastError: "Review required" }],
      health: { syncError: "Review required", lastError: null },
    });
    absent(output);
    expect(project(path, { id: 1, notes })).toEqual({ id: 1, notes });
  });

  it.each([
    "gocardless.adminGetPaymentEvents",
    "gocardless.adminGetRecentFailedPayments",
  ])(
    "drops rawPayload only, retaining failure explanations and money: %s",
    path => {
      const input = [
        {
          id: 1,
          userId: 2,
          amount: "125.50",
          currency: "GBP",
          eventType: "payments_failed",
          failureReason: "insufficient_funds",
          failureDescription: notes,
          occurredAt: timestamp,
          rawPayload: secret,
        },
      ];
      const output = project(path, input);
      const { rawPayload: _payload, ...safe } = input[0];
      expect(output).toEqual([safe]);
      absent(output);
    }
  );

  it.each([
    "academy.courses.get",
    "community.posts.list",
    "crm.notes.list",
    "crm.emailTemplates.list",
    "crm.campaigns.get",
    "bookingDocs.list",
    "reports.download",
    "inbox.getAttachmentUrl",
    "inbox.unrelated",
    "payments.unrelated",
  ])(
    "retains business PII, money, notes, training/community HTML and read downloads on unrelated paths: %s",
    path => {
      const input = {
        id: 25,
        name: "Alex",
        email: "alex@example.test",
        phone: "07700 900123",
        address: "1 Test Street",
        dateOfBirth: "1980-01-01",
        amount: "125.50",
        notes,
        content: html,
        bodyHtml: html,
        bodyText: notes,
        snippet: "Ordinary snippet",
        currentValue: "Existing value",
        requestedValue: "Requested value",
        rawPayload: "Ordinary value",
        lastError: "Ordinary value",
        beforeState: { notes },
        draft: { html },
        url: "https://documents.example.test/report.pdf",
      };
      expect(project(path, input)).toEqual(input);
    }
  );

  it("root metadata projection does not accidentally filter business IDs nested in allowed fields", () => {
    expect(
      project("apiKeys.list", [{ id: 1, name: "Agency", createdAt: timestamp }])
    ).toEqual([{ id: 1, name: "Agency", createdAt: timestamp }]);
    expect(
      project("payments.listForBooking", [
        { id: secret, notes: { id: 99, text: notes } },
      ])
    ).toEqual([{ notes: { id: 99, text: notes } }]);
  });
});

describe("pure graph cloning and bounds", () => {
  it("preserves BigInt, Dates, Map/Set, typed arrays, DataView, ArrayBuffer and Buffer with new ownership", () => {
    const backing = new ArrayBuffer(16);
    const bytes = new Uint8Array(backing, 2, 4);
    bytes.set([1, 2, 3, 4]);
    const input = {
      big: 123n,
      date: timestamp,
      map: new Map([["client", { notes }]]),
      set: new Set([{ email: "alex@example.test" }]),
      backing,
      bytes,
      view: new DataView(backing, 2, 4),
      integers: new BigInt64Array([123n]),
      buffer: Buffer.from([4, 5, 6]),
      regex: /training/gi,
    };
    const output = project("reports.get", input);
    expect(output).toEqual(input);
    expect(output.map).toBeInstanceOf(Map);
    expect(output.map).not.toBe(input.map);
    expect(output.map.get("client")).not.toBe(input.map.get("client"));
    expect(output.set).not.toBe(input.set);
    expect(output.bytes).toBeInstanceOf(Uint8Array);
    expect(output.bytes).not.toBe(input.bytes);
    expect(output.bytes.buffer).toBe(output.backing);
    expect(output.view.buffer).toBe(output.backing);
    expect(output.integers).toBeInstanceOf(BigInt64Array);
    expect(Buffer.isBuffer(output.buffer)).toBe(true);
    output.bytes[0] = 99;
    expect(input.bytes[0]).toBe(1);
    output.buffer[0] = 99;
    expect(input.buffer[0]).toBe(4);
    output.date.setUTCFullYear(2030);
    expect(timestamp.getUTCFullYear()).toBe(2026);
  });

  it("preserves cycles and shared references without modifying the caller", () => {
    const row: { notes: string; self?: unknown } = { notes };
    row.self = row;
    const output = projectReadOnlyResponse("reports.get", {
      first: row,
      second: row,
    });
    expect(output.first).not.toBe(row);
    expect(output.first).toBe(output.second);
    expect(output.first.self).toBe(output.first);
    expect(row.self).toBe(row);
  });

  it("does not reuse an ordinary clone as a restricted supplier-login row", () => {
    const shared = { id: 1, supplierName: "Supplier", notes: secret };
    const output = project("crm.agentCrm.get", {
      ordinary: shared,
      supplierLogins: [shared],
    });
    expect(output.ordinary.notes).toBe(secret);
    expect(output.supplierLogins).toEqual([
      { id: 1, supplierName: "Supplier" },
    ]);
    expect(output.supplierLogins[0]).not.toBe(output.ordinary);
  });

  it("preserves null prototypes, undefined, sparse arrays and own __proto__ data safely", () => {
    const row = Object.create(null);
    Object.defineProperty(row, "__proto__", {
      value: { notes },
      enumerable: true,
    });
    row.optional = undefined;
    const sparse = new Array(3);
    sparse[2] = row;
    const output = projectReadOnlyResponse("reports.get", sparse);
    expect(0 in output).toBe(false);
    expect(output.length).toBe(3);
    expect(Object.getPrototypeOf(output[2])).toBeNull();
    expect(Object.hasOwn(output[2], "__proto__")).toBe(true);
    expect(output[2].__proto__).toEqual({ notes });
    expect(Object.hasOwn(output[2], "optional")).toBe(true);
  });

  it("allows depth 64 and rejects depth 65 with a fixed TRPC error", () => {
    let allowed: unknown = null;
    for (let i = 0; i < 64; i++) allowed = { child: allowed };
    expect(projectReadOnlyResponse("reports.get", allowed)).toEqual(allowed);
    fixedFailure(() =>
      projectReadOnlyResponse("reports.get", { child: allowed })
    );
  });

  it("allows at most 100000 visited object nodes and fails closed above the bound", () => {
    expect(
      projectReadOnlyResponse("reports.get", new Array(99_999).fill(null))
    ).toHaveLength(99_999);
    fixedFailure(() =>
      projectReadOnlyResponse(
        "reports.get",
        new Array(100_000).fill({ label: secret })
      )
    );
  });

  it("preserves large safe booking reports with more than 100000 scalar fields", () => {
    const row = Object.fromEntries(
      Array.from({ length: 40 }, (_, n) => ["businessField" + n, n])
    );
    const rows = Array.from({ length: 10_000 }, (_, id) => ({ id, ...row }));
    const projected = projectReadOnlyResponse("bookings.all", rows);
    expect(projected).toHaveLength(10_000);
    expect(projected[9999]).toEqual(rows[9999]);
    expect(projected[9999]).not.toBe(rows[9999]);
  });

  it("never calls getters or exposes their raw failures", () => {
    let called = false;
    const input = Object.defineProperty({}, "notes", {
      enumerable: true,
      get() {
        called = true;
        throw new Error(secret);
      },
    });
    fixedFailure(() => projectReadOnlyResponse("reports.get", input));
    expect(called).toBe(false);
  });
});
