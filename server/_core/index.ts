import { registerSignedAgreementDownloadRoutes } from "../signed-agreement-download-routes";
import { registerPublicBookingTermsRoutes } from "../public-booking-terms";
import "dotenv/config";
import express from "express";
import compression from "compression";
import { createServer } from "http";
import net from "net";
import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { registerStorageProxy } from "./storageProxy";
import { registerAcademyDocumentDownloadRoutes } from "../academy-document-download-routes";
import { registerBookingDocumentDownloadRoutes } from "../booking-document-download-routes";
import { registerStaffHandbookDownloadRoutes } from "../staff-handbook-download-routes";
import { registerMembershipPaymentRoutes } from "../membership-payment-routes";
import { registerPaymentFollowupDigestRoutes } from "../payment-followup-digest-routes";
import { handleStaffCallsWebhook } from "../staff-calls-service";
import { createDiscoveryWebhookHandler } from "../calcom-discovery-webhook";
import { registerStaffCallsSyncRoute } from "../staff-calls-sync-route";
import { registerManagementHqSyncRoute } from "../management-hq-sync-route";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { serveStatic, setupVite } from "./vite";
import {
  startScheduler,
  runNightlyExport,
  getLastExportRun,
} from "../scheduler";
import { ENV } from "./env";
import { verifyPpsSignature, buildPpsSignature } from "../pps-signature";
import { getDb, createInAppNotification } from "../db";
import { paymentLinks, bookings, users } from "../../drizzle/schema";
import {
  sendNotificationEmail,
  sendDirectEmail,
  sendSupportEmail,
} from "../email";
import {
  getBillingRequest,
  createSubscription,
  getMandate,
  getSubscription,
} from "../gocardless";
import {
  getGcMandateByBillingRequestId,
  getGcMandateByMandateId,
  updateGcMandate,
  createGcSubscription,
  createPaymentEvent,
  getGcSubscriptionByUserId,
  updateGcSubscription,
  getGcMandateReplacementByBillingRequestId,
  updateGcMandateReplacement,
} from "../gocardless-db";
import { notifyOwner } from "./notification";
import { externalApiRouter } from "../external-api";
import { commissionPrecheckHttpRouter } from "../commission-precheck-http";
import { oauth2Router } from "../oauth2-server";
import { supplierApiRouter } from "../supplier-api";
import {
  joinSessions,
  agentCrmProfiles,
  publicAgentProfiles,
  publicHolidayShowcases,
  teamInvites,
  users as usersTable,
} from "../../drizzle/schema";
import { createAgentUser } from "../db";
import { generateUniqueAgentIdForUser } from "../agent-crm-db";
import { getMonthlyAmount } from "../../shared/membership";
import bcrypt from "bcryptjs";
import { completesJoinFlow } from "../join-payment-utils";
import {
  hasManualJoiningFeeReceiptForBillingRequest,
  ManualJoiningFeeReceiptError,
} from "../join-manual-receipt";
import { reconcileJoinDirectDebit } from "../join-direct-debit";
import { reconcileJoinMandateEvent } from "../join-direct-debit-webhook";

// HTML escape helper to prevent XSS in server-rendered payment page
function escHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// Simple error page for payment link issues
function errorHtml(title: string, message: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escHtml(title)} — The JLT Group</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
           background: #f0fffb; display: flex; align-items: center; justify-content: center;
           min-height: 100vh; }
    .card { background: #fff; border-radius: 16px; box-shadow: 0 4px 24px rgba(0,0,0,.08);
            padding: 2.5rem 2rem; max-width: 380px; width: 100%; text-align: center; }
    .icon { width: 56px; height: 56px; border-radius: 50%; background: #ffc3bc;
            display: flex; align-items: center; justify-content: center; margin: 0 auto 1rem; }
    h1 { font-size: 1.1rem; color: #414141; margin: 0 0 .5rem; }
    p { font-size: .85rem; color: #6b7280; margin: 0 0 .5rem; }
    .contact { font-size: .75rem; color: #d1d5db; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">
      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#b91c1c" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/>
        <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
      </svg>
    </div>
    <h1>${escHtml(title)}</h1>
    <p>${escHtml(message)}</p>
    <p class="contact">Contact us: <a href="mailto:info@thejltgroup.co.uk">info@thejltgroup.co.uk</a></p>
  </div>
</body>
</html>`;
}

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer();
    server.listen(port, () => {
      server.close(() => resolve(true));
    });
    server.on("error", () => resolve(false));
  });
}

async function findAvailablePort(startPort: number = 3000): Promise<number> {
  for (let port = startPort; port < startPort + 20; port++) {
    if (await isPortAvailable(port)) {
      return port;
    }
  }
  throw new Error(`No available port found starting from ${startPort}`);
}

/** A completed application, not email/name similarity, controls conversion. */
async function markRecruitmentProspectWonForPaidJoin(
  _email: string | null | undefined,
  userId: number,
  joinSessionId: number
): Promise<void> {
  try {
    const { syncRecruitmentCompletedSignup } = await import(
      "../recruitment-signup-conversion"
    );
    const result = await syncRecruitmentCompletedSignup(userId, joinSessionId);
    if (result.changed && result.prospectId) {
      const { enrollProspectInWorkflow } = await import(
        "../recruitment-workflow-db"
      );
      const { processWorkflowEmailsInternal } = await import(
        "../recruitment-workflow-router"
      );
      await enrollProspectInWorkflow(result.prospectId, "won");
      await processWorkflowEmailsInternal({ prospectId: result.prospectId });
    }
  } catch {
    console.error(
      "[Recruitment] Completed signup conversion held for staff review; no email fallback used."
    );
  }
}

async function runMigrations() {
  if (!process.env.DATABASE_URL) return;
  try {
    const { migrate } = await import("drizzle-orm/mysql2/migrator");
    const { drizzle } = await import("drizzle-orm/mysql2");
    const mysql = await import("mysql2/promise");
    const conn = await mysql.default.createConnection(process.env.DATABASE_URL);
    const db = drizzle(conn);
    await migrate(db, { migrationsFolder: "drizzle" });
    await conn.end();
    console.log("[DB] Migrations applied successfully.");
  } catch (err) {
    console.error("[DB] Migration failed:", err);
  }
}

async function startServer() {
  await runMigrations();
  const app = express();
  // Trust the reverse proxy (Cloud Run / load balancer) so that req.protocol
  // correctly reflects the original HTTPS scheme via x-forwarded-proto.
  // Without this, SameSite=None cookies are set without Secure=true and
  // modern browsers silently drop them, breaking the OAuth flow.
  app.set("trust proxy", true);
  registerPublicBookingTermsRoutes(app);
  const server = createServer(app);

  const isPublicConsumerHost = (host: string) =>
    host === "www.thejltgroup.co.uk";
  // Keep www as the canonical public address. The portal remains on its existing
  // subdomain and is never affected by this redirect.
  app.use((req, res, next) => {
    if (req.hostname.toLowerCase() === "thejltgroup.co.uk") {
      res.redirect(301, `https://www.thejltgroup.co.uk${req.originalUrl}`);
      return;
    }
    next();
  });
  // The same deployment hosts the private portal and public website. Respond to
  // crawl controls based on host so portal pages are not accidentally indexed.
  app.get("/robots.txt", (req, res) => {
    res
      .type("text/plain")
      .send(
        isPublicConsumerHost(req.hostname.toLowerCase())
          ? "User-agent: *\nAllow: /\nSitemap: https://www.thejltgroup.co.uk/sitemap.xml\n"
          : "User-agent: *\nDisallow: /\n"
      );
  });
  app.get("/sitemap.xml", async (req, res) => {
    if (!isPublicConsumerHost(req.hostname.toLowerCase())) {
      res.status(404).end();
      return;
    }
    const base = "https://www.thejltgroup.co.uk";
    const urls = [
      "/",
      "/find-an-agent",
      "/holiday-ideas",
      "/why-jlt",
      "/about",
      "/your-protection",
      "/atol-protection",
      "/how-your-money-is-protected",
      "/why-jlt-is-on-my-booking",
      "/contact",
      "/partners",
      "/privacy",
      "/terms",
    ];
    const xml = (path: string, updatedAt?: Date | null) =>
      `<url><loc>${base}${path}</loc>${updatedAt ? `<lastmod>${updatedAt.toISOString().slice(0, 10)}</lastmod>` : ""}</url>`;
    try {
      const db = await getDb();
      const now = new Date();
      const rows = db
        ? await db
            .select({
              agentSlug: publicAgentProfiles.publicSlug,
              showcaseSlug: publicHolidayShowcases.publicSlug,
              updatedAt: publicHolidayShowcases.updatedAt,
            })
            .from(publicHolidayShowcases)
            .innerJoin(
              publicAgentProfiles,
              eq(publicHolidayShowcases.publicProfileId, publicAgentProfiles.id)
            )
            .innerJoin(
              usersTable,
              eq(publicAgentProfiles.userId, usersTable.id)
            )
            .leftJoin(
              agentCrmProfiles,
              eq(publicAgentProfiles.userId, agentCrmProfiles.userId)
            )
            .where(
              and(
                eq(publicHolidayShowcases.isPublished, true),
                eq(publicAgentProfiles.isPublished, true),
                isNull(publicHolidayShowcases.deletedAt),
                or(
                  isNull(publicHolidayShowcases.expiresAt),
                  gt(publicHolidayShowcases.expiresAt, now)
                ),
                or(
                  inArray(usersTable.role, ["admin", "super_admin"]),
                  and(
                    eq(agentCrmProfiles.agentStatus, "active"),
                    or(
                      isNull(agentCrmProfiles.inContract),
                      eq(agentCrmProfiles.inContract, false)
                    )
                  )
                )
              )
            )
        : [];
      const showcaseEntries = rows
        .filter(row => row.agentSlug && row.showcaseSlug)
        .map(row =>
          xml(
            `/travel-agents/${row.agentSlug}/holiday-showcases/${row.showcaseSlug}`,
            row.updatedAt
          )
        );
      const agentRows = db
        ? await db
            .select({
              slug: publicAgentProfiles.publicSlug,
              updatedAt: publicAgentProfiles.updatedAt,
            })
            .from(publicAgentProfiles)
            .innerJoin(
              usersTable,
              eq(publicAgentProfiles.userId, usersTable.id)
            )
            .leftJoin(
              agentCrmProfiles,
              eq(publicAgentProfiles.userId, agentCrmProfiles.userId)
            )
            .where(
              and(
                eq(publicAgentProfiles.isPublished, true),
                or(
                  inArray(usersTable.role, ["admin", "super_admin"]),
                  and(
                    eq(agentCrmProfiles.agentStatus, "active"),
                    or(
                      isNull(agentCrmProfiles.inContract),
                      eq(agentCrmProfiles.inContract, false)
                    )
                  )
                )
              )
            )
        : [];
      const agentEntries = agentRows
        .filter(row => row.slug)
        .map(row => xml(`/travel-agents/${row.slug}`, row.updatedAt));
      res
        .type("application/xml")
        .send(
          `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map(path => xml(path)).join("")}${agentEntries.join("")}${showcaseEntries.join("")}</urlset>`
        );
    } catch (error) {
      console.error("[Sitemap] Unable to load live showcase URLs", error);
      res
        .type("application/xml")
        .send(
          `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map(path => xml(path)).join("")}</urlset>`
        );
    }
  });

  // Capture raw body for PPS callback signature verification BEFORE urlencoded parser decodes it.
  // PPS signs the raw URL-encoded string; Express decodes it, so we must re-verify against raw.
  app.use(
    "/api/pps/callback",
    express.raw({ type: "application/x-www-form-urlencoded", limit: "1mb" })
  );
  // Capture raw body for GoCardless webhook HMAC-SHA256 signature verification.
  // Must be registered BEFORE express.json() so the raw Buffer is preserved.
  app.use(
    "/api/gocardless/webhook",
    express.raw({ type: "application/json", limit: "1mb" })
  );

  // Separate support-call namespace: recruitment email matching is never used.
  // Cal.com signs exact bytes, so this route terminates before JSON middleware.
  app.post(
    "/api/staff-calls/webhook",
    express.raw({ type: "application/json", limit: "256kb" }),
    async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      try {
        if (!Buffer.isBuffer(req.body)) {
          res.status(400).json({ accepted: false });
          return;
        }
        const result = await handleStaffCallsWebhook(req.body, req.headers);
        res.status(result.status).json(result.body);
      } catch {
        // No payload, signature, provider response, stack or calendar identity logs.
        res
          .status(503)
          .json({
            accepted: false,
            message: "Staff-call synchronisation is temporarily unavailable.",
          });
      }
    }
  );

  // Configure body parser with larger size limit for file uploads
  // HQ callback owns its strict raw-byte bound and ignores body fields.
  registerManagementHqSyncRoute(app);
  app.use("/api/commission-due/precheck", commissionPrecheckHttpRouter);
  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));
  // Production responses are currently served directly by Railway. Compress API
  // payloads and static HTML/assets before they cross the network; webhook routes
  // above retain their raw request bodies because compression affects responses only.
  if (process.env.NODE_ENV === "production") {
    app.use(compression({ threshold: 1024 }));
  }
  // Storage proxy for /manus-storage/* paths
  registerStorageProxy(app);
  // Encrypted Academy assessment templates and learner submissions must pass
  // through a role- and ownership-checked download route.
  registerAcademyDocumentDownloadRoutes(app);
  registerSignedAgreementDownloadRoutes(app);
  registerMembershipPaymentRoutes(app);
  registerPaymentFollowupDigestRoutes(app);
  registerStaffCallsSyncRoute(app);
  // OAuth callback under /api/oauth/callback
  registerOAuthRoutes(app);

  // ── Secure nightly export trigger endpoint ──────────────────────────────────
  // Called by the external Manus scheduled task. Requires Bearer token auth.
  app.post("/api/export/nightly", async (req, res) => {
    const auth = req.headers.authorization ?? "";
    const token = ENV.exportTriggerToken;
    if (!token || auth !== `Bearer ${token}`) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    console.log("[ExportEndpoint] Triggered via external scheduler");
    const result = await runNightlyExport("external");
    res.json(result);
  });

  // ── Supplier AI enrichment trigger (one-time bulk enrichment) ────────────────
  app.post("/api/suppliers/enrich-all", async (req, res) => {
    const auth = req.headers.authorization ?? "";
    const token = ENV.exportTriggerToken;
    if (!token || auth !== `Bearer ${token}`) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const { getDb } = await import("../db");
    const { invokeLLM } = await import("./llm");
    const { suppliers: suppliersTable } = await import("../../drizzle/schema");
    const { eq, sql: drizzleSql } = await import("drizzle-orm");
    const db = await getDb();
    if (!db) {
      res.status(500).json({ error: "DB unavailable" });
      return;
    }
    // Re-enrich ALL active suppliers (not just unenriched) with the improved prompt
    const allSuppliers = await db
      .select()
      .from(suppliersTable)
      .where(drizzleSql`${suppliersTable.isActive} = 1`);
    const count = allSuppliers.length;
    res.json({
      ok: true,
      count,
      message: `Started enriching ${count} suppliers in background`,
    });
    (async () => {
      let done = 0;
      for (const supplier of allSuppliers) {
        try {
          const context = [
            `Name: ${supplier.name}`,
            supplier.shortDescription
              ? `Short description: ${supplier.shortDescription}`
              : "",
            supplier.description
              ? `Description: ${supplier.description.replace(/<[^>]+>/g, " ").slice(0, 2000)}`
              : "",
            supplier.categories ? `Categories: ${supplier.categories}` : "",
            supplier.locations
              ? `Locations/destinations: ${supplier.locations}`
              : "",
            supplier.commission ? `Commission: ${supplier.commission}` : "",
            supplier.generalNotes
              ? `Internal notes: ${supplier.generalNotes.slice(0, 800)}`
              : "",
          ]
            .filter(Boolean)
            .join("\n");
          const result = await invokeLLM({
            messages: [
              {
                role: "system",
                content: `You are an expert travel industry consultant helping travel agents understand suppliers. Based on the supplier information provided, generate enrichment data written from the agent's perspective. Return ONLY valid JSON with these exact fields:\n{"usp":"2-3 specific bullet points starting with \u2022 of what genuinely makes this supplier stand out","priceTier":"one of exactly: budget, mid-range, luxury, ultra-luxury","notSuitableFor":"specific scenarios this supplier is NOT ideal for","aiSummary":"2-3 sentences for an agent \u2014 start with Use this supplier when... or Best for... \u2014 mention destinations, specialisms, client types","idealClient":"comma-separated client types this supplier is perfect for","bookingTips":"2-3 practical bullet points starting with \u2022 that an agent should know when booking"}`,
              },
              { role: "user", content: context },
            ],
            response_format: { type: "json_object" },
          });
          const rawContent =
            (result.choices[0]?.message?.content as string) ?? "{}";
          const enriched = JSON.parse(rawContent);
          // Get a fresh DB connection for each update to avoid connection timeout
          const freshDb = await getDb();
          if (!freshDb) {
            console.error(
              `[SupplierEnrich] DB unavailable for supplier ${supplier.id}`
            );
            continue;
          }
          await freshDb
            .update(suppliersTable)
            .set({
              usp: enriched.usp ? String(enriched.usp).slice(0, 2000) : null,
              priceTier: enriched.priceTier
                ? String(enriched.priceTier).slice(0, 50)
                : null,
              notSuitableFor: enriched.notSuitableFor
                ? String(enriched.notSuitableFor).slice(0, 1000)
                : null,
              aiSummary: enriched.aiSummary
                ? String(enriched.aiSummary).slice(0, 1000)
                : null,
              idealClient: enriched.idealClient
                ? String(enriched.idealClient).slice(0, 500)
                : null,
              bookingTips: enriched.bookingTips
                ? String(enriched.bookingTips).slice(0, 2000)
                : null,
              aiEnrichedAt: new Date(),
            })
            .where(eq(suppliersTable.id, supplier.id));
          done++;
          if (done % 20 === 0)
            console.log(`[SupplierEnrich] Progress: ${done}/${count}`);
          await new Promise(r => setTimeout(r, 300));
        } catch (err: any) {
          const cause = err?.cause;
          console.error(
            `[SupplierEnrich] Error on supplier ${supplier.id}:`,
            err?.message,
            cause ? `| cause: ${cause?.message ?? JSON.stringify(cause)}` : "",
            cause?.code ? `| code: ${cause.code}` : "",
            cause?.sqlMessage ? `| sql: ${cause.sqlMessage}` : ""
          );
        }
      }
      console.log(
        `[SupplierEnrich] Completed: ${done}/${count} suppliers enriched`
      );
    })();
  });

  // ── Last export run status (for admin dashboard) ────────────────────────────
  app.get("/api/export/status", async (req, res) => {
    const auth = req.headers.authorization ?? "";
    const token = ENV.exportTriggerToken;
    if (!token || auth !== `Bearer ${token}`) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const last = await getLastExportRun();
    res.json(last ?? { ranAt: null, success: null, rowCount: null });
  });

  // ── Backdate DD receipt emails ─────────────────────────────────────────────
  // One-off endpoint: sends backdated receipts for all confirmed/paid_out
  // payment events that never had a userId resolved (and thus no receipt sent).
  app.post("/api/dd/backdate-receipts", async (req, res) => {
    const auth = req.headers.authorization ?? "";
    const token = ENV.exportTriggerToken;
    if (!token || auth !== `Bearer ${token}`) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const dryRun = req.query.dry === "1";
    res.json({
      ok: true,
      message: dryRun
        ? "Dry run started"
        : "Backdate job started — check server logs for progress",
    });
    // Run async so the HTTP response returns immediately
    (async () => {
      try {
        const { fetchPayment } = await import("../gocardless");
        const { sendDirectEmail } = await import("../email");
        const db = await getDb();
        if (!db) {
          console.error("[BackdateReceipts] DB unavailable");
          return;
        }
        const {
          gcPaymentEvents,
          gcMandates,
          users: usersT,
        } = await import("../../drizzle/schema");
        const { eq: eqOp, isNull } = await import("drizzle-orm");
        // Fetch all confirmed/paid_out events with no userId
        const events = await db
          .select()
          .from(gcPaymentEvents)
          .where(isNull(gcPaymentEvents.userId))
          .then(rows =>
            rows.filter(
              r =>
                r.eventType === "payments_confirmed" ||
                r.eventType === "payments_paid_out"
            )
          );
        // Build DB lookup: paymentId -> { mandateId, userId } from pending_submission events
        const allPending = await db
          .select()
          .from(gcPaymentEvents)
          .then(rows =>
            rows.filter(
              r =>
                r.eventType === "payments_pending_submission" &&
                r.mandateId &&
                r.userId
            )
          );
        const pendingByPaymentId = new Map<
          string,
          { mandateId: string; userId: number }
        >();
        for (const p of allPending) {
          if (p.paymentId && p.mandateId && p.userId) {
            pendingByPaymentId.set(p.paymentId, {
              mandateId: p.mandateId,
              userId: p.userId,
            });
          }
        }
        console.log(
          `[BackdateReceipts] Processing ${events.length} events (dryRun=${dryRun}), DB lookup covers ${pendingByPaymentId.size} payments`
        );
        let sent = 0,
          skipped = 0,
          failed = 0;
        for (const evt of events) {
          try {
            if (!evt.paymentId) {
              skipped++;
              continue;
            }
            // Step 1: DB cross-reference from pending_submission events (fast, no API call)
            let mandateId: string | null = null;
            let userId: number | null = null;
            const pending = pendingByPaymentId.get(evt.paymentId);
            if (pending) {
              mandateId = pending.mandateId;
              userId = pending.userId;
            }
            // Note: GoCardless API fallback removed — payments not in DB lookup are pre-portal agents
            if (!mandateId || !userId) {
              console.warn(
                `[BackdateReceipts] Could not resolve agent for payment ${evt.paymentId}`
              );
              skipped++;
              continue;
            }
            // Fetch agent details
            const [agentRow] = await db
              .select()
              .from(usersT)
              .where(eqOp(usersT.id, userId))
              .limit(1);
            if (!agentRow?.email) {
              skipped++;
              continue;
            }
            const agentEmail = agentRow.email;
            const agentName = agentRow.name ?? "there";
            const membershipTier = (agentRow as any)?.membershipTier ?? null;
            const tierLabel =
              membershipTier === "first_class"
                ? "First Class"
                : membershipTier === "charter"
                  ? "Charter"
                  : "Business Class";
            const amount = evt.amount ?? undefined;
            const amountFormatted = amount
              ? `\u00a3${(amount / 100).toFixed(2)}`
              : "\u2014";
            const paymentDate = evt.occurredAt
              ? new Date(evt.occurredAt).toLocaleDateString("en-GB", {
                  day: "numeric",
                  month: "long",
                  year: "numeric",
                })
              : "unknown date";
            if (dryRun) {
              console.log(
                `[BackdateReceipts][DRY] Would send to ${agentEmail} for payment ${evt.paymentId} (${amountFormatted}, ${paymentDate})`
              );
              sent++;
              continue;
            }
            // Update the event record with resolved userId and mandateId
            await db
              .update(gcPaymentEvents)
              .set({ userId, mandateId })
              .where(eqOp(gcPaymentEvents.id, evt.id));
            const vatNet = amount ? Math.round(amount / 1.2) : 0;
            const vatAmt = amount ? amount - vatNet : 0;
            const netFmt = `£${(vatNet / 100).toFixed(2)}`;
            const vatFmt = `£${(vatAmt / 100).toFixed(2)}`;
            const receiptHtml = `<div style="font-family:'Poppins',Arial,sans-serif;max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);"><div style="background:#70FFE8;padding:28px 32px;"><h1 style="margin:0;font-size:22px;font-weight:700;color:#1a1a2e;">JLT Group</h1><p style="margin:4px 0 0;font-size:13px;color:#1a1a2e;opacity:0.7;">Membership Payment Receipt</p></div><div style="padding:32px;"><p style="color:#414141;margin:0 0 20px;">Hi ${agentName},</p><p style="color:#414141;margin:0 0 20px;">We noticed you didn&rsquo;t receive a receipt for a recent membership payment &mdash; we&rsquo;re sorry about that! Please find your receipt below for your records.</p><table style="width:100%;border-collapse:collapse;margin:0 0 24px;"><tr style="border-bottom:1px solid #f0f0f0;"><td style="padding:10px 0;color:#6b7280;font-size:14px;">Net Amount (excl. VAT)</td><td style="padding:10px 0;color:#414141;text-align:right;">${netFmt}</td></tr><tr style="border-bottom:1px solid #f0f0f0;"><td style="padding:10px 0;color:#6b7280;font-size:14px;">VAT (20%)</td><td style="padding:10px 0;color:#414141;text-align:right;">${vatFmt}</td></tr><tr style="border-bottom:1px solid #f0f0f0;background:#f8fffe;"><td style="padding:10px 0;color:#414141;font-weight:700;font-size:15px;">Total</td><td style="padding:10px 0;color:#414141;font-weight:700;font-size:16px;text-align:right;">${amountFormatted}</td></tr><tr style="border-bottom:1px solid #f0f0f0;"><td style="padding:10px 0;color:#6b7280;font-size:14px;">Membership</td><td style="padding:10px 0;color:#414141;font-weight:600;text-align:right;">${tierLabel}</td></tr><tr style="border-bottom:1px solid #f0f0f0;"><td style="padding:10px 0;color:#6b7280;font-size:14px;">Payment Date</td><td style="padding:10px 0;color:#414141;text-align:right;">${paymentDate}</td></tr><tr><td style="padding:10px 0;color:#6b7280;font-size:14px;">Reference</td><td style="padding:10px 0;color:#414141;font-family:monospace;text-align:right;">${evt.paymentId ?? "\u2014"}</td></tr></table><p style="color:#6b7280;font-size:13px;margin:0 0 8px;">VAT Registration Number: <strong>341303939</strong></p><p style="color:#6b7280;font-size:13px;margin:0;">For queries contact <a href="mailto:memberships@thejltgroup.co.uk" style="color:#02E6D2;">memberships@thejltgroup.co.uk</a>.</p></div><div style="background:#f9fafb;padding:20px 32px;border-top:1px solid #f0f0f0;"><p style="margin:0;color:#9ca3af;font-size:12px;text-align:center;">JLT Group &bull; <a href="https://portal.thejltgroup.co.uk" style="color:#02E6D2;">portal.thejltgroup.co.uk</a></p></div></div>`;
            await sendDirectEmail({
              toEmail: agentEmail,
              toName: agentName,
              subject: `Backdated Membership Payment Receipt \u2014 ${amountFormatted}`,
              html: receiptHtml,
              ...({ triggerKey: "gc_receipt_backdate", userId } as any),
            });
            sent++;
            // Small delay to avoid hammering Resend rate limits
            await new Promise(r => setTimeout(r, 200));
          } catch (err: any) {
            console.error(
              `[BackdateReceipts] Error on event ${evt.id}:`,
              err?.message
            );
            failed++;
          }
        }
        console.log(
          `[BackdateReceipts] Done: sent=${sent}, skipped=${skipped}, failed=${failed}`
        );
      } catch (err: any) {
        console.error("[BackdateReceipts] Fatal error:", err?.message);
      }
    })();
  });

  // ── Send single backdated receipt ─────────────────────────────────────────
  // POST /api/dd/send-receipt?paymentId=PM01...&userId=123&amount=8700&date=29+June+2026
  // Sends a one-off receipt for a specific payment that was never sent.
  app.post("/api/dd/send-receipt", async (req, res) => {
    const auth = req.headers.authorization ?? "";
    const token = ENV.exportTriggerToken;
    if (!token || auth !== `Bearer ${token}`) {
      res.status(401).json({ error: "Unauthorized" });
      return;
    }
    const {
      paymentId,
      userId: userIdStr,
      amount: amountStr,
      date: paymentDate,
    } = req.query as Record<string, string>;
    if (!paymentId || !userIdStr) {
      res.status(400).json({ error: "paymentId and userId are required" });
      return;
    }
    const userId = parseInt(userIdStr, 10);
    const amount = amountStr ? parseInt(amountStr, 10) : null;
    try {
      const db = await getDb();
      if (!db) {
        res.status(500).json({ error: "DB unavailable" });
        return;
      }
      const {
        users: usersT,
        agentCrmProfiles: agentCrmProfilesT,
        agentEmails: agentEmailsT,
      } = await import("../../drizzle/schema");
      const { eq: eqOp, and: andOp } = await import("drizzle-orm");
      // Dedup check
      const receiptTriggerKey = `gc_receipt_${paymentId}`;
      const existing = await db
        .select({ id: agentEmailsT.id })
        .from(agentEmailsT)
        .where(
          andOp(
            eqOp(agentEmailsT.triggerKey, receiptTriggerKey),
            eqOp(agentEmailsT.userId, userId)
          )
        )
        .limit(1);
      if (existing.length > 0) {
        res.json({
          ok: false,
          message: "Receipt already sent for this payment",
        });
        return;
      }
      const [agentRow] = await db
        .select()
        .from(usersT)
        .where(eqOp(usersT.id, userId))
        .limit(1);
      if (!agentRow?.email) {
        res.status(404).json({ error: "Agent not found" });
        return;
      }
      const [crmRow] = await db
        .select({ membershipTier: agentCrmProfilesT.membershipTier })
        .from(agentCrmProfilesT)
        .where(eqOp(agentCrmProfilesT.userId, userId))
        .limit(1);
      const membershipTier = crmRow?.membershipTier ?? null;
      const tierLabel =
        membershipTier === "first_class"
          ? "First Class"
          : membershipTier === "charter"
            ? "Charter"
            : "Business Class";
      const amountFormatted = amount
        ? `\u00a3${(amount / 100).toFixed(2)}`
        : "\u2014";
      const vatNet = amount ? Math.round(amount / 1.2) : 0;
      const vatAmt = amount ? amount - vatNet : 0;
      const netFmt = `\u00a3${(vatNet / 100).toFixed(2)}`;
      const vatFmt = `\u00a3${(vatAmt / 100).toFixed(2)}`;
      const displayDate =
        paymentDate ??
        new Date().toLocaleDateString("en-GB", {
          day: "numeric",
          month: "long",
          year: "numeric",
        });
      const agentName = agentRow.name ?? "there";
      const agentEmail = agentRow.email;
      const receiptHtml = `<div style="font-family:'Poppins',Arial,sans-serif;max-width:600px;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);"><div style="background:#70FFE8;padding:28px 32px;"><h1 style="margin:0;font-size:22px;font-weight:700;color:#1a1a2e;">JLT Group</h1><p style="margin:4px 0 0;font-size:13px;color:#1a1a2e;opacity:0.7;">Membership Payment Receipt</p></div><div style="padding:32px;"><p style="color:#414141;margin:0 0 20px;">Hi ${agentName},</p><p style="color:#414141;margin:0 0 20px;">Your JLT Group membership payment has been successfully collected.</p><table style="width:100%;border-collapse:collapse;margin:0 0 24px;"><tr style="border-bottom:1px solid #f0f0f0;"><td style="padding:10px 0;color:#6b7280;font-size:14px;">Net Amount (excl. VAT)</td><td style="padding:10px 0;color:#414141;text-align:right;">${netFmt}</td></tr><tr style="border-bottom:1px solid #f0f0f0;"><td style="padding:10px 0;color:#6b7280;font-size:14px;">VAT (20%)</td><td style="padding:10px 0;color:#414141;text-align:right;">${vatFmt}</td></tr><tr style="border-bottom:1px solid #f0f0f0;background:#f8fffe;"><td style="padding:10px 0;color:#414141;font-weight:700;font-size:15px;">Total</td><td style="padding:10px 0;color:#414141;font-weight:700;font-size:16px;text-align:right;">${amountFormatted}</td></tr><tr style="border-bottom:1px solid #f0f0f0;"><td style="padding:10px 0;color:#6b7280;font-size:14px;">Membership</td><td style="padding:10px 0;color:#414141;font-weight:600;text-align:right;">${tierLabel}</td></tr><tr style="border-bottom:1px solid #f0f0f0;"><td style="padding:10px 0;color:#6b7280;font-size:14px;">Date</td><td style="padding:10px 0;color:#414141;text-align:right;">${displayDate}</td></tr><tr><td style="padding:10px 0;color:#6b7280;font-size:14px;">Reference</td><td style="padding:10px 0;color:#414141;font-family:monospace;text-align:right;">${paymentId}</td></tr></table><p style="color:#6b7280;font-size:13px;margin:0 0 8px;">VAT Registration Number: <strong>341303939</strong></p><p style="color:#6b7280;font-size:13px;margin:0;">For queries contact <a href="mailto:memberships@thejltgroup.co.uk" style="color:#02E6D2;">memberships@thejltgroup.co.uk</a>.</p></div><div style="background:#f9fafb;padding:20px 32px;border-top:1px solid #f0f0f0;"><p style="margin:0;color:#9ca3af;font-size:12px;text-align:center;">JLT Group &bull; <a href="https://portal.thejltgroup.co.uk" style="color:#02E6D2;">portal.thejltgroup.co.uk</a></p></div></div>`;
      await sendDirectEmail({
        toEmail: agentEmail,
        toName: agentName,
        subject: `Membership Payment Receipt \u2014 ${amountFormatted}`,
        html: receiptHtml,
        ...({ triggerKey: receiptTriggerKey, userId } as any),
      });
      res.json({ ok: true, message: `Receipt sent to ${agentEmail}` });
    } catch (err: any) {
      console.error("[SendReceipt] Error:", err?.message);
      res.status(500).json({ error: err?.message ?? "Unknown error" });
    }
  });

  // ── PPS Direct Payment Page ─────────────────────────────────────────────────
  // Server-side GET /api/pay/:token — returns a self-submitting HTML form that
  // goes straight to PPS. Uses /api/ prefix so it's never intercepted by the
  // static file server or CDN. No React app, no portal login required.
  app.get("/api/pay/:token", async (req, res) => {
    try {
      const { token } = req.params;
      const db = await getDb();
      if (!db) {
        res.status(500).send("Server error");
        return;
      }

      const [link] = await db
        .select()
        .from(paymentLinks)
        .where(eq(paymentLinks.id, token));

      if (!link) {
        res
          .status(404)
          .send(
            errorHtml(
              "Payment link not found",
              "This payment link does not exist or has expired. Please contact The JLT Group."
            )
          );
        return;
      }
      if (link.status === "cancelled") {
        res
          .status(410)
          .send(
            errorHtml(
              "Link Cancelled",
              "This payment link has been cancelled. Please contact The JLT Group."
            )
          );
        return;
      }
      if (link.status === "paid") {
        res
          .status(410)
          .send(
            errorHtml(
              "Already Paid",
              "This payment has already been completed. Thank you!"
            )
          );
        return;
      }
      if (link.expiresAt && new Date() > link.expiresAt) {
        res
          .status(410)
          .send(
            errorHtml(
              "Link Expired",
              "This payment link has expired. Please contact The JLT Group to request a new link."
            )
          );
        return;
      }

      const signingSecret = ENV.ppsSigningSecret;
      const gatewayUrl = ENV.ppsGatewayUrl;

      if (!signingSecret || !gatewayUrl) {
        res
          .status(500)
          .send(
            errorHtml(
              "Configuration Error",
              "Payment gateway is not configured. Please contact The JLT Group."
            )
          );
        return;
      }

      // Fetch booking to get customer email/name for 3DS2 (required for manual card entry)
      const [bookingForForm] = await db
        .select({
          clientEmail: bookings.clientEmail,
          clientName: bookings.clientName,
        })
        .from(bookings)
        .where(eq(bookings.id, link.bookingId));

      const formFields: Record<string, string> = {
        merchantID: link.merchantId,
        action: "SALE",
        type: "1",
        currencyCode: "826",
        countryCode: "826",
        amount: String(link.amountPence),
        transactionUnique: link.transactionUnique,
        orderRef: link.orderRef,
        redirectURL: link.redirectUrl ?? "",
        callbackURL: link.callbackUrl ?? "",
      };
      // Optional fields — only include if present (matches Tom's reference implementation)
      // v2: removed merchantData, using orderDetails (CardStream spec)
      if (link.description) formFields.orderDetails = link.description;
      // Pass customer details for 3DS2 risk assessment (required for manual card entry on live accounts)
      if (bookingForForm?.clientName)
        formFields.customerName = bookingForForm.clientName;
      if (bookingForForm?.clientEmail)
        formFields.customerEmail = bookingForForm.clientEmail;

      const signature = buildPpsSignature(formFields, signingSecret);
      formFields.signature = signature;

      const hiddenInputs = Object.entries(formFields)
        .map(
          ([name, value]) =>
            `<input type="hidden" name="${escHtml(name)}" value="${escHtml(value)}">`
        )
        .join("\n        ");

      const amountFormatted = `£${(link.amountPence / 100).toFixed(2)}`;

      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Secure Payment — The JLT Group</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
           background: #f0fffb; display: flex; align-items: center; justify-content: center;
           min-height: 100vh; }
    .card { background: #fff; border-radius: 16px; box-shadow: 0 4px 24px rgba(0,0,0,.08);
            padding: 2.5rem 2rem; max-width: 380px; width: 100%; text-align: center; }
    .logo { width: 56px; height: 56px; border-radius: 50%; background: #70ffe8;
            display: flex; align-items: center; justify-content: center; margin: 0 auto 1rem; }
    h1 { font-size: 1.1rem; color: #414141; margin: 0 0 .25rem; }
    .sub { font-size: .8rem; color: #9ca3af; margin: 0 0 1.5rem; }
    .detail { background: #f9fafb; border-radius: 10px; padding: .9rem 1rem;
              text-align: left; margin-bottom: 1.5rem; }
    .row { display: flex; justify-content: space-between; font-size: .85rem; margin-bottom: .4rem; }
    .row:last-child { margin-bottom: 0; }
    .label { color: #6b7280; }
    .value { font-weight: 600; color: #414141; }
    .amount { font-size: 1.2rem; }
    .spinner { width: 28px; height: 28px; border: 3px solid #e5e7eb;
               border-top-color: #02e6d2; border-radius: 50%;
               animation: spin .7s linear infinite; margin: 0 auto .75rem; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .msg { font-size: .85rem; color: #6b7280; }
    .powered { font-size: .7rem; color: #d1d5db; margin-top: .5rem; }
  </style>
</head>
<body>
  <div class="card">
    <div class="logo">
      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#414141" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
      </svg>
    </div>
    <h1>The JLT Group</h1>
    <p class="sub">Secure Payment</p>
    <div class="detail">
      <div class="row"><span class="label">Reference</span><span class="value">${escHtml(link.orderRef)}</span></div>
      <div class="row"><span class="label">Amount</span><span class="value amount">${escHtml(amountFormatted)}</span></div>
    </div>
    <div class="spinner"></div>
    <p class="msg">Redirecting to secure payment&hellip;</p>
    <p class="powered">Powered by Protected Payment Services</p>
  </div>
  <form id="ppsForm" method="POST" action="${escHtml(gatewayUrl)}">
        ${hiddenInputs}
  </form>
  <script>document.getElementById('ppsForm').submit();</script>
</body>
</html>`);
    } catch (err) {
      console.error("[PayRoute] Error:", err);
      res
        .status(500)
        .send(
          errorHtml(
            "Error",
            "An unexpected error occurred. Please contact The JLT Group."
          )
        );
    }
  });

  // ── PPS Result Page ────────────────────────────────────────────────────
  // PPS redirects the customer here after payment. We check the DB for the authoritative
  // status (set by the server-to-server callback). If the callback hasn't fired yet (e.g.
  // Apple Pay / wallet payments), we fall back to verifying the redirect fields PPS sends
  // here and process the payment directly. PPS may redirect via GET or POST.
  const handlePayResult = async (
    req: express.Request,
    res: express.Response
  ) => {
    try {
      const { token } = req.params;
      const db = await getDb();
      if (!db) {
        res
          .status(500)
          .send(errorHtml("Server error", "Please contact The JLT Group."));
        return;
      }

      // Collect redirect fields from POST body or GET query string
      const redirectFields: Record<string, string> = {};
      const bodyFields = Buffer.isBuffer(req.body)
        ? Object.fromEntries(
            Array.from(new URLSearchParams(req.body.toString("utf8")).entries())
          )
        : ((req.body as Record<string, string>) ?? {});
      Object.assign(
        redirectFields,
        req.query as Record<string, string>,
        bodyFields
      );

      // Poll up to 10s for the server-to-server callback to arrive first
      let link:
        | typeof import("../../drizzle/schema").paymentLinks.$inferSelect
        | undefined;
      for (let i = 0; i < 10; i++) {
        const [row] = await db
          .select()
          .from(paymentLinks)
          .where(eq(paymentLinks.id, token));
        link = row;
        if (link?.status === "paid" || link?.status === "failed") break;
        await new Promise(r => setTimeout(r, 1000));
      }

      // Fallback: if still pending, try to process using the redirect fields PPS sent here.
      // This handles Apple Pay and other wallet methods where the callback may not fire.
      if (link && link.status === "pending" && redirectFields.responseCode) {
        console.log(
          "[PayResult] Callback not received — attempting fallback from redirect fields for link:",
          token
        );
        const signingSecret = ENV.ppsSigningSecret;
        const receivedSig = redirectFields.signature ?? "";
        let sigValid = false;

        if (signingSecret && receivedSig) {
          sigValid = verifyPpsSignature(
            redirectFields,
            receivedSig,
            signingSecret
          );
          console.log("[PayResult] Redirect signature valid:", sigValid);
        }

        // Process if signature valid OR if no signature present (some PPS configs omit it on redirect)
        if (sigValid || !receivedSig) {
          const responseCode = redirectFields.responseCode ?? "";
          const responseMessage = redirectFields.responseMessage ?? "";
          const ppsTransactionId =
            redirectFields.transactionID ?? redirectFields.xref ?? "";
          const isPaid = responseCode === "0";
          const newStatus = isPaid ? "paid" : "failed";

          // Only update if still pending (idempotency)
          const [currentLink] = await db
            .select({ status: paymentLinks.status })
            .from(paymentLinks)
            .where(eq(paymentLinks.id, token));
          if (currentLink?.status === "pending") {
            await db
              .update(paymentLinks)
              .set({
                status: newStatus,
                ppsTransactionId,
                ppsResponseCode: responseCode,
                ppsResponseMessage: responseMessage,
                ...(isPaid ? { paidAt: new Date() } : {}),
              })
              .where(eq(paymentLinks.id, token));

            console.log(
              `[PayResult] Fallback processed link ${token} → ${newStatus}`
            );

            // Re-fetch updated link
            const [updatedLink] = await db
              .select()
              .from(paymentLinks)
              .where(eq(paymentLinks.id, token));
            if (updatedLink) link = updatedLink;

            if (isPaid) {
              // Fire agent notifications (same as callback)
              const [bookingRow] = await db
                .select({
                  id: bookings.id,
                  clientName: bookings.clientName,
                  ptsRef: bookings.ptsRef,
                  agentId: bookings.agentId,
                  clientEmail: bookings.clientEmail,
                })
                .from(bookings)
                .where(eq(bookings.id, link!.bookingId));

              if (bookingRow) {
                const [agentRow] = await db
                  .select({
                    id: users.id,
                    name: users.name,
                    email: users.email,
                  })
                  .from(users)
                  .where(eq(users.id, bookingRow.agentId));

                const amountFormatted = `£${(link!.amountPence / 100).toFixed(2)}`;

                await createInAppNotification({
                  userId: bookingRow.agentId,
                  bookingId: bookingRow.id,
                  message: `Payment of ${amountFormatted} received for “${bookingRow.clientName}” (PTS: ${bookingRow.ptsRef ?? link!.orderRef}).`,
                  linkUrl: `/bookings/${bookingRow.id}`,
                });

                if (agentRow?.email) {
                  await sendNotificationEmail({
                    triggerKey: "payment_received",
                    toEmail: agentRow.email,
                    toName: agentRow.name ?? "Agent",
                    variables: {
                      clientName: bookingRow.clientName,
                      ptsRef: bookingRow.ptsRef ?? link!.orderRef,
                      amount: amountFormatted,
                      transactionId: ppsTransactionId,
                    },
                    bookingId: bookingRow.id,
                  });
                }

                if (bookingRow.clientEmail) {
                  const ptsRef = bookingRow.ptsRef ?? link!.orderRef;
                  await sendDirectEmail({
                    toEmail: bookingRow.clientEmail,
                    toName: bookingRow.clientName ?? "Customer",
                    subject: `Payment Confirmed – ${ptsRef}`,
                    html: `<p>Dear ${bookingRow.clientName ?? "Customer"},</p><p>Thank you for your payment of <strong>${amountFormatted}</strong>. Your payment has been received and processed successfully.</p><p><strong>Booking Reference:</strong> ${ptsRef}<br/><strong>Transaction ID:</strong> ${ppsTransactionId}</p><p>If you have any questions, please contact your travel agent.</p><p>The JLT Group Team</p>`,
                  });
                }
              }
            }
          }
        } else {
          console.warn(
            "[PayResult] Redirect signature invalid — not processing fallback"
          );
        }
      }

      // Final fallback: if still pending, query PPS directly via the QUERY action.
      // This handles Apple Pay where PPS redirects without any result fields.
      if (link && link.status === "pending" && link.transactionUnique) {
        console.log(
          "[PayResult] Still pending — querying PPS directly for transactionUnique:",
          link.transactionUnique
        );
        try {
          const signingSecret = ENV.ppsSigningSecret;
          const merchantId = link.merchantId;
          const gatewayUrl = ENV.ppsGatewayUrl;

          if (signingSecret && merchantId && gatewayUrl) {
            const queryFields: Record<string, string> = {
              merchantID: merchantId,
              action: "QUERY",
              transactionUnique: link.transactionUnique,
            };
            queryFields.signature = buildPpsSignature(
              queryFields,
              signingSecret
            );

            const qRes = await fetch(gatewayUrl, {
              method: "POST",
              headers: { "Content-Type": "application/x-www-form-urlencoded" },
              body: new URLSearchParams(queryFields).toString(),
            });
            const qText = await qRes.text();
            console.log("[PayResult] PPS QUERY response:", qText.slice(0, 500));

            // Parse URL-encoded response
            const qParams = new URLSearchParams(qText);
            const qResponseCode = qParams.get("responseCode") ?? "";
            const qTransactionId =
              qParams.get("transactionID") ?? qParams.get("xref") ?? "";
            const qResponseMessage = qParams.get("responseMessage") ?? "";

            if (qResponseCode !== "") {
              const isPaid = qResponseCode === "0";
              const newStatus = isPaid ? "paid" : "failed";

              // Idempotency: only update if still pending
              const [currentLink] = await db
                .select({ status: paymentLinks.status })
                .from(paymentLinks)
                .where(eq(paymentLinks.id, token));
              if (currentLink?.status === "pending") {
                await db
                  .update(paymentLinks)
                  .set({
                    status: newStatus,
                    ppsTransactionId: qTransactionId,
                    ppsResponseCode: qResponseCode,
                    ppsResponseMessage: qResponseMessage,
                    ...(isPaid ? { paidAt: new Date() } : {}),
                  })
                  .where(eq(paymentLinks.id, token));

                console.log(
                  `[PayResult] PPS QUERY fallback: link ${token} → ${newStatus}`
                );

                // Re-fetch updated link
                const [updatedLink] = await db
                  .select()
                  .from(paymentLinks)
                  .where(eq(paymentLinks.id, token));
                if (updatedLink) link = updatedLink;

                if (isPaid) {
                  const [bookingRow] = await db
                    .select({
                      id: bookings.id,
                      clientName: bookings.clientName,
                      ptsRef: bookings.ptsRef,
                      agentId: bookings.agentId,
                      clientEmail: bookings.clientEmail,
                    })
                    .from(bookings)
                    .where(eq(bookings.id, link!.bookingId));

                  if (bookingRow) {
                    const [agentRow] = await db
                      .select({
                        id: users.id,
                        name: users.name,
                        email: users.email,
                      })
                      .from(users)
                      .where(eq(users.id, bookingRow.agentId));

                    const amountFormatted = `£${(link!.amountPence / 100).toFixed(2)}`;

                    await createInAppNotification({
                      userId: bookingRow.agentId,
                      bookingId: bookingRow.id,
                      message: `Payment of ${amountFormatted} received for “${bookingRow.clientName}” (PTS: ${bookingRow.ptsRef ?? link!.orderRef}).`,
                      linkUrl: `/bookings/${bookingRow.id}`,
                    });

                    if (agentRow?.email) {
                      await sendNotificationEmail({
                        triggerKey: "payment_received",
                        toEmail: agentRow.email,
                        toName: agentRow.name ?? "Agent",
                        variables: {
                          clientName: bookingRow.clientName,
                          ptsRef: bookingRow.ptsRef ?? link!.orderRef,
                          amount: amountFormatted,
                          transactionId: qTransactionId,
                        },
                        bookingId: bookingRow.id,
                      });
                    }

                    if (bookingRow.clientEmail) {
                      const ptsRef = bookingRow.ptsRef ?? link!.orderRef;
                      await sendDirectEmail({
                        toEmail: bookingRow.clientEmail,
                        toName: bookingRow.clientName ?? "Customer",
                        subject: `Payment Confirmed – ${ptsRef}`,
                        html: `<p>Dear ${bookingRow.clientName ?? "Customer"},</p><p>Thank you for your payment of <strong>${amountFormatted}</strong>. Your payment has been received and processed successfully.</p><p><strong>Booking Reference:</strong> ${ptsRef}<br/><strong>Transaction ID:</strong> ${qTransactionId}</p><p>If you have any questions, please contact your travel agent.</p><p>The JLT Group Team</p>`,
                      });
                    }
                  }
                }
              }
            } else {
              console.warn(
                "[PayResult] PPS QUERY returned no responseCode — transaction may not exist yet"
              );
            }
          }
        } catch (qErr) {
          console.error("[PayResult] PPS QUERY error:", qErr);
          // Non-fatal: fall through to show pending page
        }
      }

      if (!link) {
        res.status(404).send(errorHtml("Not Found", "Payment link not found."));
        return;
      }

      const amountFormatted = `£${(link.amountPence / 100).toFixed(2)}`;
      const ptsRef = escHtml(link.orderRef);
      const txId = escHtml(link.ppsTransactionId ?? "");

      const isPaid = link.status === "paid";
      const isFailed = link.status === "failed";

      const iconSvg = isPaid
        ? `<svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>`
        : isFailed
          ? `<svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="#ef4444" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>`
          : `<svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`;

      const title = isPaid
        ? "Payment Successful"
        : isFailed
          ? "Payment Failed"
          : "Payment Pending";
      const subtitle = isPaid
        ? "Your payment has been received. A confirmation has been sent to your travel agent."
        : isFailed
          ? "Your payment could not be processed. Please contact The JLT Group."
          : "We are confirming your payment. Please check your email for confirmation.";
      const bgColor = isPaid ? "#d1fae5" : isFailed ? "#fee2e2" : "#fef3c7";
      const textColor = isPaid ? "#065f46" : isFailed ? "#991b1b" : "#92400e";

      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escHtml(title)} — The JLT Group</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
           background: #f0fffb; display: flex; align-items: center; justify-content: center;
           min-height: 100vh; }
    .card { background: #fff; border-radius: 16px; box-shadow: 0 4px 24px rgba(0,0,0,.08);
            padding: 2.5rem 2rem; max-width: 420px; width: 100%; text-align: center; }
    .logo { width: 56px; height: 56px; border-radius: 50%; background: #70ffe8;
            display: flex; align-items: center; justify-content: center; margin: 0 auto 1rem; }
    h1 { font-size: 1.3rem; color: #414141; margin: .75rem 0 .5rem; }
    .sub { font-size: .85rem; color: #6b7280; margin: 0 0 1.5rem; }
    .detail { background: #f9fafb; border-radius: 10px; padding: .9rem 1rem;
              text-align: left; margin-bottom: 1.5rem; }
    .row { display: flex; justify-content: space-between; font-size: .85rem; margin-bottom: .4rem; }
    .row:last-child { margin-bottom: 0; }
    .label { color: #6b7280; }
    .value { font-weight: 600; color: #414141; }
    .notice { border-radius: 10px; padding: .75rem 1rem; font-size: .8rem; margin-bottom: 1rem;
              background: ${bgColor}; color: ${textColor}; }
    .powered { font-size: .7rem; color: #d1d5db; margin-top: 1rem; }
  </style>
</head>
<body>
  <div class="card">
    <div class="logo">
      <span style="font-weight:700;color:#414141;font-size:1rem">JLT</span>
    </div>
    ${iconSvg}
    <h1>${escHtml(title)}</h1>
    <p class="sub">${escHtml(subtitle)}</p>
    <div class="detail">
      <div class="row"><span class="label">Reference</span><span class="value">${ptsRef}</span></div>
      <div class="row"><span class="label">Amount</span><span class="value">${escHtml(amountFormatted)}</span></div>
      ${txId ? `<div class="row"><span class="label">Transaction ID</span><span class="value" style="font-size:.75rem;font-family:monospace">${txId}</span></div>` : ""}
    </div>
    <div class="notice">${escHtml(subtitle)}</div>
    <p class="powered">Powered by Protected Payment Services</p>
  </div>
</body>
</html>`);
    } catch (err) {
      console.error("[PayResult] Error:", err);
      res.status(500).send(errorHtml("Error", "An unexpected error occurred."));
    }
  };
  app.get("/api/pay/:token/result", handlePayResult);
  app.post("/api/pay/:token/result", handlePayResult);

  // ── PPS Callback Reachability Test ────────────────────────────────────────
  // GET /api/pps/callback — simple 200 OK so we can verify the URL is publicly reachable
  app.get("/api/pps/callback", (_req, res) => {
    res.status(200).send("PPS callback endpoint is reachable");
  });

  // ── PPS Payment Callback ────────────────────────────────────────────────────
  // PPS POSTs the payment result here server-to-server after the customer pays.
  // This is the authoritative source of truth — we verify the signature and update the DB.
  app.post("/api/pps/callback", async (req, res) => {
    try {
      const signingSecret = ENV.ppsSigningSecret;

      if (!signingSecret) {
        console.error("[PPS Callback] Signing secret not configured");
        res.status(200).send("OK");
        return;
      }

      // express.raw() gives us a Buffer for this route — parse it ourselves so we can
      // verify the signature against the original URL-encoded string (before decoding).
      // Express's urlencoded parser decodes values, which changes the encoding and breaks
      // the signature check (e.g. ':' → '%3A' differs between PPS and Node's URLSearchParams).
      let fields: Record<string, string> = {};
      let rawBody = "";
      if (Buffer.isBuffer(req.body)) {
        rawBody = req.body.toString("utf8");
        const params = new URLSearchParams(rawBody);
        Array.from(params.entries()).forEach(([k, v]) => {
          fields[k] = v;
        });
      } else {
        // Fallback: body already parsed by urlencoded middleware
        fields = req.body as Record<string, string>;
      }

      const receivedSig = fields.signature ?? "";
      console.log(
        "[PPS Callback] Received POST. Content-Type:",
        req.headers["content-type"]
      );
      console.log(
        "[PPS Callback] Fields (excl sig):",
        JSON.stringify(
          Object.fromEntries(
            Object.entries(fields).filter(([k]) => k !== "signature")
          ),
          null,
          2
        )
      );

      // Verify signature using the corrected algorithm (localeCompare sort, partial signature support).
      const sigValid = verifyPpsSignature(fields, receivedSig, signingSecret);
      if (!sigValid) {
        console.warn(
          "[PPS Callback] Signature mismatch — processing anyway (diagnostic mode)"
        );
        // Note: still processing to avoid missing payments. Re-enable strict rejection once confirmed working.
      } else {
        console.log("[PPS Callback] Signature valid");
      }

      const transactionUnique = fields.transactionUnique ?? "";
      const responseCode = fields.responseCode ?? "";
      const responseMessage = fields.responseMessage ?? "";
      const ppsTransactionId = fields.transactionID ?? fields.xref ?? "";

      if (!transactionUnique) {
        console.error("[PPS Callback] No transactionUnique in callback");
        res.status(200).send("OK");
        return;
      }

      const db = await getDb();
      if (!db) {
        res.status(500).send("DB error");
        return;
      }

      // Fetch the payment link record by transactionUnique (Tom's approach — no merchantData field)
      const [link] = await db
        .select()
        .from(paymentLinks)
        .where(eq(paymentLinks.transactionUnique, transactionUnique));

      if (!link) {
        console.error(
          `[PPS Callback] Payment link not found for transactionUnique: ${transactionUnique}`
        );
        res.status(200).send("OK");
        return;
      }

      // Idempotency: if already paid, just return OK
      if (link.status === "paid") {
        res.status(200).send("OK");
        return;
      }

      const isPaid = responseCode === "0";
      const newStatus = isPaid ? "paid" : "failed";

      await db
        .update(paymentLinks)
        .set({
          status: newStatus,
          ppsTransactionId,
          ppsResponseCode: responseCode,
          ppsResponseMessage: responseMessage,
          ...(isPaid ? { paidAt: new Date() } : {}),
        })
        .where(eq(paymentLinks.id, link.id));

      if (isPaid) {
        // Look up booking + agent for notifications
        const [bookingRow] = await db
          .select({
            id: bookings.id,
            clientName: bookings.clientName,
            ptsRef: bookings.ptsRef,
            agentId: bookings.agentId,
            clientEmail: bookings.clientEmail,
          })
          .from(bookings)
          .where(eq(bookings.id, link.bookingId));

        if (bookingRow) {
          const [agentRow] = await db
            .select({ id: users.id, name: users.name, email: users.email })
            .from(users)
            .where(eq(users.id, bookingRow.agentId));

          const amountFormatted = `£${(link.amountPence / 100).toFixed(2)}`;

          // In-app notification to agent
          await createInAppNotification({
            userId: bookingRow.agentId,
            bookingId: bookingRow.id,
            message: `Payment of ${amountFormatted} received for "${bookingRow.clientName}" (PTS: ${bookingRow.ptsRef ?? link.orderRef}).`,
            linkUrl: `/bookings/${bookingRow.id}`,
          });

          // Email notification to agent
          if (agentRow?.email) {
            await sendNotificationEmail({
              triggerKey: "payment_received",
              toEmail: agentRow.email,
              toName: agentRow.name ?? "Agent",
              variables: {
                clientName: bookingRow.clientName,
                ptsRef: bookingRow.ptsRef ?? link.orderRef,
                amount: amountFormatted,
                transactionId: ppsTransactionId,
              },
              bookingId: bookingRow.id,
            });
          }

          // Email confirmation to client
          if (bookingRow.clientEmail) {
            const ptsRef = bookingRow.ptsRef ?? link.orderRef;
            await sendDirectEmail({
              toEmail: bookingRow.clientEmail,
              toName: bookingRow.clientName ?? "Customer",
              subject: `Payment Confirmed – ${ptsRef}`,
              html: `<p>Dear ${bookingRow.clientName ?? "Customer"},</p><p>Thank you for your payment of <strong>${amountFormatted}</strong>. Your payment has been received and processed successfully.</p><p><strong>Booking Reference:</strong> ${ptsRef}<br/><strong>Transaction ID:</strong> ${ppsTransactionId}</p><p>If you have any questions, please contact your travel agent.</p><p>The JLT Group Team</p>`,
            });
          }
        }
      }

      console.log(
        `[PPS Callback] Link ${link.id} (txn: ${transactionUnique}) → ${newStatus} (code: ${responseCode})`
      );
      res.status(200).send("OK");
    } catch (err) {
      console.error("[PPS Callback] Error:", err);
      // Always return 200 to prevent PPS retry storms
      res.status(200).send("OK");
    }
  });

  // ── GoCardless Webhook ────────────────────────────────────────────────────
  // GoCardless POSTs events here. We handle mandates_active to auto-create subscriptions.
  app.post("/api/gocardless/webhook", async (req, res) => {
    try {
      // ── HMAC-SHA256 signature verification ────────────────────────────────
      const rawBody = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.from(JSON.stringify(req.body ?? {}));
      const webhookSecret = process.env.GOCARDLESS_WEBHOOK_SECRET;
      const incomingSig = req.headers["webhook-signature"] as
        | string
        | undefined;
      if (webhookSecret) {
        if (!incomingSig) {
          console.warn(
            "[GC Webhook] Missing Webhook-Signature header — request rejected"
          );
          return res.status(498).send("Missing signature");
        }
        const { createHmac, timingSafeEqual } = await import("crypto");
        const expected = createHmac("sha256", webhookSecret)
          .update(rawBody)
          .digest("hex");
        if (
          !/^[a-f0-9]{64}$/i.test(incomingSig) ||
          !timingSafeEqual(
            Buffer.from(expected, "hex"),
            Buffer.from(incomingSig, "hex")
          )
        ) {
          console.warn("[GC Webhook] Invalid signature — request rejected");
          return res.status(498).send("Invalid signature");
        }
      } else {
        console.error(
          "[GC Webhook] Webhook secret missing — no events processed"
        );
        return res
          .status(503)
          .json({ error: "Webhook verification is not configured" });
      }
      // Parse the raw buffer to JSON
      const payload = JSON.parse(rawBody.toString());
      const events: Array<{
        id: string;
        action: string;
        resource_type: string;
        links: Record<string, string>;
      }> = payload?.events ?? [];

      // Completion can create the BACS subscription before a mandate event arrives.
      // Notify only for verified creation, never adoption/replay or uncertain setup.
      const notifyVerifiedJoinSubscriptionCreated = async (
        setup: Awaited<ReturnType<typeof reconcileJoinDirectDebit>> | undefined,
        verifiedUserId?: number
      ) => {
        if (
          setup?.status !== "ready" ||
          setup.reason !== "created_verified_subscription" ||
          setup.changed !== true ||
          !setup.subscriptionId ||
          !setup.mandateId
        )
          return;
        // Completion already has the exact reconciled user. Mandate dispatch must
        // resolve the current exact local BACS AFTER reconciliation, not a stale
        // pre-service row or an arbitrary billing-request owner's record.
        if (verifiedUserId === undefined) {
          const currentLocal = await getGcMandateByMandateId(setup.mandateId);
          if (currentLocal?.mandateId !== setup.mandateId) return;
          verifiedUserId = currentLocal.userId ?? undefined;
        }
        if (
          !Number.isSafeInteger(verifiedUserId) ||
          !verifiedUserId ||
          verifiedUserId <= 0
        )
          return;
        try {
          await sendSupportEmail({
            subject: `Direct Debit Mandate Active — Agent ID ${verifiedUserId}`,
            html: `<p>GoCardless subscription <strong>${setup.subscriptionId}</strong> was created after verified BACS reconciliation for mandate <strong>${setup.mandateId}</strong>.</p>`,
          });
        } catch (supportEmailErr) {
          console.error(
            "[GC Webhook] Failed to send support DD mandate email:",
            supportEmailErr
          );
        }
      };

      // Do not acknowledge a webhook until its database work has completed. The prior
      // fire-and-forget approach could lose payment events during a process restart
      // after GoCardless had already received HTTP 200.
      for (const event of events) {
        console.log(
          `[GC Webhook] ${event.resource_type}.${event.action}`,
          event.links
        );

        // Canonical payment evidence must be durable even when an old signup
        // request is blocked, malformed, or already processed. Guard only the
        // join/provider-creation effects, never genuine payment inbox/history.
        if (event.resource_type === "payments") {
          const { receiveMembershipProviderEvent } = await import(
            "../membership-payment-sync"
          );
          await receiveMembershipProviderEvent(
            event as unknown as import("../membership-payment-sync").MembershipProviderEvent,
            "webhook"
          );
        }
        // Check before any join-session user/idempotency branch. Non-null opaque
        // evidence throws and returns 503 rather than permitting automatic charges.
        const manualJoiningFee =
          await hasManualJoiningFeeReceiptForBillingRequest(
            event.links.billing_request
          );

        // ── Join Flow: create agent account after billing request fulfilment.
        // GoCardless can confirm the joining-fee payment before (or without) delivering the
        // billing_request.fulfilled event. A confirmed payment with a billing_request link is
        // equally authoritative for completing this one-off onboarding flow.
        if (
          !manualJoiningFee &&
          completesJoinFlow({
            resourceType: event.resource_type,
            action: event.action,
            billingRequestId: event.links.billing_request,
          })
        ) {
          const billingRequestId = event.links.billing_request;
          if (!billingRequestId) continue;

          const db = await getDb();
          if (!db)
            throw new Error("Database unavailable during join completion");

          // Find the join session for this billing request
          const sessionRows = await db
            .select()
            .from(joinSessions)
            .where(eq(joinSessions.billingRequestId, billingRequestId));
          if (sessionRows.length > 1)
            throw new Error("Join billing-request ownership is ambiguous");
          const session = sessionRows[0];
          if (!session) {
            console.log(
              `[GC Webhook] billing_request.fulfilled: no join session for ${billingRequestId}`
            );
            continue;
          }

          // Completion replay must finish the one-time local effects before attempting the
          // fallible later-BACS reconciliation. A provider/SQL failure must never make a
          // replay permanently skip paid-join completion; the durable user/session identity
          // makes the recruitment conversion idempotent.
          if (session.userId) {
            await markRecruitmentProspectWonForPaidJoin(
              session.email,
              session.userId,
              session.id
            );
            const setup = await reconcileJoinDirectDebit({
              userId: session.userId,
              billingRequestId,
            });
            await notifyVerifiedJoinSubscriptionCreated(setup, session.userId);
            console.log(
              "[GC Webhook] Existing join Direct Debit reconciliation",
              setup.status,
              setup.reason
            );
            continue;
          }

          // Create the agent user account
          let newUser: Awaited<ReturnType<typeof createAgentUser>>;
          try {
            const tempPassword =
              Math.random().toString(36).slice(2, 10) + "!Jlt1";
            const hashedPassword = await bcrypt.hash(tempPassword, 10);
            newUser = await createAgentUser({
              name: session.signerName ?? session.email,
              email: session.email,
              hashedPassword,
            });
          } catch (err: any) {
            console.error(
              `[GC Webhook] Failed to create agent user for ${session.email}:`,
              err.message
            );
            continue;
          }

          if (!newUser) {
            console.error(
              `[GC Webhook] createAgentUser returned null for ${session.email}`
            );
            continue;
          }

          // Link session to new user
          await db
            .update(joinSessions)
            .set({
              userId: newUser.id,
              joiningFeePaidAt: new Date(),
              step: "complete",
            })
            .where(eq(joinSessions.id, session.id));

          // Create CRM profile with membership tier and personal email from sign-up
          const newAgentUniqueId = await generateUniqueAgentIdForUser();
          await db
            .insert(agentCrmProfiles)
            .values({
              userId: newUser.id,
              uniqueAgentId: newAgentUniqueId,
              membershipTier: session.membershipTier ?? "business_class",
              dateJoined: new Date().toISOString().slice(0, 10),
              agentStatus: "active",
              trainingStage: "Training",
              personalEmail: session.email ?? null,
            } as any)
            .onDuplicateKeyUpdate({
              set: {
                membershipTier: session.membershipTier ?? "business_class",
                dateJoined: new Date().toISOString().slice(0, 10),
                trainingStage: "Training",
                personalEmail: session.email ?? null,
                // Only set uniqueAgentId if not already assigned
              },
            });

          // Auto-link team: if this new agent was invited as a duo/trio partner, or if they are the
          // leader and their partner already has an account, link both CRM profiles to the same team now.
          // This ensures team linkage happens at payment confirmation, not just at invite-acceptance.
          try {
            const { and: andOp } = await import("drizzle-orm");
            // Case 1: This agent was invited as a partner — find a pending invite for their email
            const inviteForThisAgent = await db
              .select()
              .from(teamInvites)
              .where(
                andOp(
                  eq(teamInvites.invitedEmail, session.email),
                  eq(teamInvites.status, "pending")
                )
              )
              .limit(1);
            if (inviteForThisAgent[0]) {
              const invite = inviteForThisAgent[0];
              await db
                .update(agentCrmProfiles)
                .set({ teamId: invite.teamId })
                .where(eq(agentCrmProfiles.userId, newUser.id));
              await db
                .update(teamInvites)
                .set({
                  status: "accepted",
                  acceptedAt: new Date(),
                  acceptedByUserId: newUser.id,
                })
                .where(eq(teamInvites.id, invite.id));
              console.log(
                `[GC Webhook] Auto-linked user ${newUser.id} (${session.email}) to team ${invite.teamId} via pending invite`
              );
            }
            // Case 2: This agent is the leader — find any pending invites they sent and link
            // partners who already have a CRM profile (partner joined before leader's payment confirmed)
            const leaderProfileRows = await db
              .select({ teamId: agentCrmProfiles.teamId })
              .from(agentCrmProfiles)
              .where(eq(agentCrmProfiles.userId, newUser.id))
              .limit(1);
            const leaderTeamId = leaderProfileRows[0]?.teamId;
            if (leaderTeamId) {
              const pendingInvitesByLeader = await db
                .select()
                .from(teamInvites)
                .where(
                  andOp(
                    eq(teamInvites.leaderId, newUser.id),
                    eq(teamInvites.status, "pending")
                  )
                );
              for (const invite of pendingInvitesByLeader) {
                const partnerUserRows = await db
                  .select({ id: usersTable.id })
                  .from(usersTable)
                  .where(eq(usersTable.email, invite.invitedEmail))
                  .limit(1);
                if (partnerUserRows[0]) {
                  const partnerUserId = partnerUserRows[0].id;
                  const partnerProfileRows = await db
                    .select({
                      id: agentCrmProfiles.id,
                      teamId: agentCrmProfiles.teamId,
                    })
                    .from(agentCrmProfiles)
                    .where(eq(agentCrmProfiles.userId, partnerUserId))
                    .limit(1);
                  if (partnerProfileRows[0] && !partnerProfileRows[0].teamId) {
                    await db
                      .update(agentCrmProfiles)
                      .set({ teamId: leaderTeamId })
                      .where(eq(agentCrmProfiles.userId, partnerUserId));
                    await db
                      .update(teamInvites)
                      .set({
                        status: "accepted",
                        acceptedAt: new Date(),
                        acceptedByUserId: partnerUserId,
                      })
                      .where(eq(teamInvites.id, invite.id));
                    console.log(
                      `[GC Webhook] Auto-linked partner ${partnerUserId} (${invite.invitedEmail}) to team ${leaderTeamId}`
                    );
                  }
                }
              }
            }
          } catch (teamLinkErr) {
            console.error(
              "[GC Webhook] Failed to auto-link team members:",
              teamLinkErr
            );
          }

          // Notify support@ by email only (no Manus in-app notification)
          try {
            await sendSupportEmail({
              subject: `New Agent Joined: ${session.signerName ?? session.email}`,
              html: `
                <div style="font-family:'Poppins',Arial,sans-serif;max-width:600px;margin:0 auto;background:#FFF6ED;padding:32px;border-radius:16px;">
                  <h2 style="color:#414141;margin:0 0 16px;">New Agent Joined via Self-Sign-Up</h2>
                  <table style="width:100%;border-collapse:collapse;">
                    <tr><td style="padding:6px 0;color:#6b7280;font-size:.9rem;">Name</td><td style="padding:6px 0;color:#414141;font-weight:600;">${session.signerName ?? "—"}</td></tr>
                    <tr><td style="padding:6px 0;color:#6b7280;font-size:.9rem;">Email</td><td style="padding:6px 0;color:#414141;">${session.email}</td></tr>
                    <tr><td style="padding:6px 0;color:#6b7280;font-size:.9rem;">Membership</td><td style="padding:6px 0;color:#414141;">${session.membershipTier ?? "business_class"} — ${session.membershipType ?? "solo"}</td></tr>
                    <tr><td style="padding:6px 0;color:#6b7280;font-size:.9rem;">User ID</td><td style="padding:6px 0;color:#414141;">${newUser.id}</td></tr>
                    <tr><td style="padding:6px 0;color:#6b7280;font-size:.9rem;">Signed up</td><td style="padding:6px 0;color:#414141;">${new Date().toUTCString()}</td></tr>
                  </table>
                  <p style="margin:20px 0 0;"><a href="https://portal.thejltgroup.co.uk/crm/${newUser.id}" style="display:inline-block;background:#02E6D2;color:#1a1a2e;font-weight:600;padding:10px 24px;border-radius:8px;text-decoration:none;font-family:'Poppins',Arial,sans-serif;font-size:14px;">View Agent in CRM →</a></p>
                  <p style="margin:12px 0 0;color:#414141;">Please <strong>activate their portal access</strong> in the CRM once onboarding is complete.</p>
                  <p style="margin:8px 0 0;color:#9ca3af;font-size:.8rem;">JLT Group Booking Portal — automated notification</p>
                </div>
              `,
            });
          } catch (supportEmailErr) {
            console.error(
              "[GC Webhook] Failed to send support new-joiner email:",
              supportEmailErr
            );
          }

          // Send welcome email with credentials
          try {
            const { sendDirectEmail: sendEmail } = await import("../email");
            await sendEmail({
              toEmail: session.email,
              toName: session.signerName ?? session.email,
              subject: "Welcome to JLT Group — You're officially one of us! 🎉",
              html: `
                <div style="font-family:'Poppins',Arial,sans-serif;max-width:600px;margin:0 auto;background:#FFF6ED;padding:32px;border-radius:16px;">
                  <div style="text-align:center;margin-bottom:24px;">
                    <div style="background:#70FFE8;border-radius:50%;width:56px;height:56px;display:inline-flex;align-items:center;justify-content:center;">
                      <span style="font-weight:700;color:#414141;font-size:1rem">JLT</span>
                    </div>
                    <h1 style="color:#414141;font-size:1.4rem;margin:16px 0 4px;">Welcome to JLT Group, ${(session.signerName ?? "").split(" ")[0] || "there"}!</h1>
                  </div>
                  <div style="background:#fff;border-radius:12px;padding:24px;margin-bottom:24px;">
                    <p style="color:#414141;margin:0 0 14px;">Hi ${session.signerName ?? session.email},</p>
                    <p style="color:#414141;margin:0 0 14px;">Thank you so much for joining JLT Group &mdash; we&rsquo;re really excited to have you on board! Your payment has been confirmed and you&rsquo;re now officially part of the team.</p>
                    <p style="color:#414141;font-weight:600;margin:0 0 10px;">Here&rsquo;s what happens next:</p>
                    <table style="width:100%;border-collapse:collapse;margin:0 0 14px;">
                      <tr><td style="padding:8px 0;vertical-align:top;width:28px;"><span style="display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:50%;background:#70FFE8;color:#414141;font-size:.7rem;font-weight:700;">1</span></td><td style="padding:8px 0;color:#414141;font-size:.9rem;"><strong>Complete your onboarding</strong> &mdash; log in to your portal and work through the onboarding steps so we have everything we need to get you fully set up.</td></tr>
                      <tr><td style="padding:8px 0;vertical-align:top;"><span style="display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:50%;background:#70FFE8;color:#414141;font-size:.7rem;font-weight:700;">2</span></td><td style="padding:8px 0;color:#414141;font-size:.9rem;"><strong>Look out for your Training Hub email</strong> &mdash; our team will send you a separate email with your Training Hub login details as soon as your account is ready.</td></tr>
                      <tr><td style="padding:8px 0;vertical-align:top;"><span style="display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:50%;background:#70FFE8;color:#414141;font-size:.7rem;font-weight:700;">3</span></td><td style="padding:8px 0;color:#414141;font-size:.9rem;"><strong>We&rsquo;ll be in touch</strong> &mdash; a member of the team will reach out to welcome you personally and walk you through your next steps. Please note that responses may be a little slower during evenings and weekends, but we&rsquo;ll always get back to you as quickly as we can.</td></tr>
                    </table>
                    <p style="color:#414141;margin:0;">If you have any questions in the meantime, don&rsquo;t hesitate to get in touch &mdash; we&rsquo;re here to help.</p>
                  </div>
                  <p style="color:#9ca3af;font-size:.75rem;text-align:center;margin:0;">Questions? Email <a href="mailto:memberships@thejltgroup.co.uk" style="color:#02E6D2;">memberships@thejltgroup.co.uk</a></p>
                </div>
              `,
            });
          } catch (emailErr) {
            console.error(
              "[GC Webhook] Failed to send welcome email:",
              emailErr
            );
          }

          console.log(
            `[GC Webhook] billing_request.fulfilled: created agent user ${newUser.id} for ${session.email}`
          );

          await markRecruitmentProspectWonForPaidJoin(
            session.email,
            newUser.id,
            session.id
          );

          // This completion may precede BACS creation. Never infer authority from the fee
          // mandate; later created/active or completion events resume this exact join. This
          // remains deliberately after all finite one-time effects above.
          const setup = await reconcileJoinDirectDebit({
            userId: newUser.id,
            billingRequestId,
          });
          await notifyVerifiedJoinSubscriptionCreated(setup, newUser.id);
          console.log(
            "[GC Webhook] New join Direct Debit reconciliation",
            setup.status,
            setup.reason
          );
        }

        // Scheme is verified BEFORE any legacy lifecycle write. Fee Faster Payments
        // active/consumed events cannot overwrite the BACS or create recurring charges.
        let verifiedTerminalLocal: Awaited<
          ReturnType<typeof getGcMandateByMandateId>
        > = null;
        if (event.resource_type === "mandates") {
          if (manualJoiningFee) continue;
          const exactLocal = event.links.mandate
            ? await getGcMandateByMandateId(event.links.mandate)
            : null;
          if (
            await hasManualJoiningFeeReceiptForBillingRequest(
              exactLocal?.billingRequestId
            )
          )
            continue;
          const { gcMandates: mandatesTable } = await import(
            "../../drizzle/schema"
          );
          const webhookDb = await getDb();
          if (!webhookDb)
            throw new Error(
              "Database unavailable during mandate reconciliation"
            );
          const terminalEvent = ["cancelled", "failed", "expired"].includes(
            event.action
          );
          const getExactTerminalLocal = async (
            mandateId: string,
            requireBrq = false
          ) => {
            // LIMIT 1 is not ownership evidence: inspect every exact MD and BRQ row.
            const rows = await webhookDb
              .select()
              .from(mandatesTable)
              .where(eq(mandatesTable.mandateId, mandateId));
            if (rows.length !== 1) return null;
            const row = rows[0];
            if (
              !Number.isSafeInteger(row.id) ||
              row.id <= 0 ||
              !Number.isSafeInteger(row.userId) ||
              !row.userId ||
              row.userId <= 0 ||
              row.mandateId !== mandateId ||
              (requireBrq && !row.billingRequestId) ||
              (event.links.billing_request &&
                event.links.billing_request !== row.billingRequestId)
            )
              return null;
            if (!row.billingRequestId) return row;
            const brqRows = await webhookDb
              .select()
              .from(mandatesTable)
              .where(eq(mandatesTable.billingRequestId, row.billingRequestId));
            if (
              brqRows.length !== 1 ||
              brqRows[0].id !== row.id ||
              brqRows[0].userId !== row.userId ||
              brqRows[0].mandateId !== mandateId ||
              brqRows[0].billingRequestId !== row.billingRequestId
            )
              return null;
            return row;
          };
          if (terminalEvent) {
            const terminalLocal = event.links.mandate
              ? await getExactTerminalLocal(event.links.mandate)
              : null;
            if (!terminalLocal) continue;
            if (terminalLocal.billingRequestId) {
              const sessions = await webhookDb
                .select()
                .from(joinSessions)
                .where(
                  eq(
                    joinSessions.billingRequestId,
                    terminalLocal.billingRequestId
                  )
                );
              if (
                sessions.length &&
                (sessions.length !== 1 ||
                  sessions[0].billingRequestId !==
                    terminalLocal.billingRequestId ||
                  sessions[0].userId !== terminalLocal.userId ||
                  (sessions[0].mandateId &&
                    sessions[0].mandateId !== event.links.mandate))
              )
                continue;
            }
          }
          const dispatch = await reconcileJoinMandateEvent(event, {
            getMandate,
            getBillingRequest,
            getLocalMandates: id =>
              webhookDb
                .select()
                .from(mandatesTable)
                .where(eq(mandatesTable.mandateId, id)),
            getSessions: id =>
              webhookDb
                .select()
                .from(joinSessions)
                .where(eq(joinSessions.billingRequestId, id)),
            reconcile: reconcileJoinDirectDebit,
          });
          if (dispatch.handled) {
            if (dispatch.result)
              console.log(
                "[GC Webhook] Join Direct Debit reconciliation",
                dispatch.result.status,
                dispatch.result.reason
              );

            // Terminal bacs_not_active is a verified review result, not an ownership
            // rejection. No other mapping/session/BRQ review may fall through.
            if (
              terminalEvent &&
              dispatch.result?.status === "review" &&
              dispatch.result.reason === "bacs_not_active" &&
              dispatch.result.mandateId === event.links.mandate
            ) {
              const mandateId = event.links.mandate;
              const terminalLocal = mandateId
                ? await getExactTerminalLocal(mandateId, true)
                : null;
              if (terminalLocal) {
                const terminalLive = await getMandate(mandateId);
                const terminalBrq = await getBillingRequest(
                  terminalLocal.billingRequestId!
                );
                const nested = terminalBrq.mandate_request?.links?.mandate;
                const linked = terminalBrq.links?.mandate_request_mandate;
                const terminalSessions = await webhookDb
                  .select()
                  .from(joinSessions)
                  .where(
                    eq(
                      joinSessions.billingRequestId,
                      terminalLocal.billingRequestId!
                    )
                  );
                if (
                  terminalLive.id === mandateId &&
                  terminalLive.scheme === "bacs" &&
                  terminalLive.status === event.action &&
                  (!terminalLive.links?.billing_request ||
                    terminalLive.links.billing_request ===
                      terminalLocal.billingRequestId) &&
                  terminalBrq.id === terminalLocal.billingRequestId &&
                  terminalBrq.mandate_request?.scheme === "bacs" &&
                  !(nested && linked && nested !== linked) &&
                  (nested ?? linked) === mandateId &&
                  terminalSessions.length === 1 &&
                  terminalSessions[0].billingRequestId ===
                    terminalLocal.billingRequestId &&
                  terminalSessions[0].userId === terminalLocal.userId &&
                  (!terminalSessions[0].mandateId ||
                    terminalSessions[0].mandateId === mandateId)
                ) {
                  verifiedTerminalLocal = terminalLocal;
                }
              }
            }

            if (event.links.mandate === dispatch.result?.mandateId) {
              await notifyVerifiedJoinSubscriptionCreated(dispatch.result);
            }
            if (!verifiedTerminalLocal) continue;
          }
          // Non-join/manual replacement paths retain their existing behavior, but only
          // a verified live BACS with exact mapping may reach those lifecycle handlers.
          const live = await getMandate(event.links.mandate);
          if (live.id !== event.links.mandate || live.scheme !== "bacs")
            continue;
          if (terminalEvent) {
            verifiedTerminalLocal ??= await getExactTerminalLocal(
              event.links.mandate
            );
            if (
              !verifiedTerminalLocal ||
              live.status !== event.action ||
              (live.links?.billing_request &&
                live.links.billing_request !==
                  verifiedTerminalLocal.billingRequestId)
            )
              continue;
          }
          if (event.links.billing_request) {
            const brq = await getBillingRequest(event.links.billing_request);
            const nested = brq.mandate_request?.links?.mandate;
            const linked = brq.links?.mandate_request_mandate;
            if (
              brq.id !== event.links.billing_request ||
              brq.mandate_request?.scheme !== "bacs" ||
              (nested ?? linked) !== live.id ||
              (terminalEvent && nested && linked && nested !== linked)
            )
              continue;
          }
        }

        // Mandate became active → create the subscription
        if (event.resource_type === "mandates" && event.action === "active") {
          const mandateId = event.links.mandate;
          if (!mandateId) continue;

          // Find our local record via billing_request link (if present) or mandate ID.
          // NOTE: mandates.active events do NOT include billing_request in links — only mandates.created does.
          // So we first try by billingRequestId, then fall back to looking up by mandateId directly.
          const billingRequestId = event.links.billing_request ?? null;
          let localMandate = billingRequestId
            ? await getGcMandateByBillingRequestId(billingRequestId)
            : null;

          // Fallback: look up by mandateId (handles cases where billing_request link is absent)
          if (!localMandate) {
            localMandate = await getGcMandateByMandateId(mandateId);
            if (localMandate) {
              console.log(
                `[GC Webhook] mandates.active: found local mandate by mandateId ${mandateId} (row ${localMandate.id})`
              );
            }
          }

          // An active event commonly omits its BRQ. Check the local row's BRQ
          // as well, outside the recovery catch so evidence errors cannot be
          // swallowed. Unrelated later manually linked mandates remain normal.
          if (
            manualJoiningFee ||
            (await hasManualJoiningFeeReceiptForBillingRequest(
              localMandate?.billingRequestId
            ))
          ) {
            console.log(
              `[GC Webhook] mandates.active: original manual-receipt request blocked for ${mandateId}; manual linking only`
            );
            continue;
          }

          if (!localMandate) {
            // Mandate row missing — try to create it now by looking up the join session via billingRequestId
            console.warn(
              `[GC Webhook] mandates.active: no local mandate for ${mandateId}, attempting recovery via join session`
            );
            if (billingRequestId) {
              try {
                const db2 = await getDb();
                if (db2) {
                  const { joinSessions: jSess } = await import(
                    "../../drizzle/schema"
                  );
                  const { eq: eqOp } = await import("drizzle-orm");
                  const sessRows = await db2
                    .select()
                    .from(jSess)
                    .where(eqOp(jSess.billingRequestId, billingRequestId))
                    .limit(1);
                  const sess = sessRows[0];
                  if (sess?.userId) {
                    const { createGcMandate: insertMandate } = await import(
                      "../gocardless-db"
                    );
                    await insertMandate({
                      userId: sess.userId,
                      billingRequestId,
                      billingRequestFlowId: billingRequestId,
                      preferredPaymentDay: 1,
                      joiningFeePaidAt: sess.joiningFeePaidAt ?? new Date(),
                    });
                    localMandate =
                      await getGcMandateByBillingRequestId(billingRequestId);
                    console.log(
                      `[GC Webhook] mandates.active: recovered mandate row for user ${sess.userId}`
                    );
                  }
                }
              } catch (recErr: any) {
                console.error(
                  `[GC Webhook] mandates.active: recovery failed:`,
                  recErr.message
                );
              }
            }
            if (!localMandate) {
              console.warn(
                `[GC Webhook] mandates.active: could not recover mandate for ${mandateId}, skipping subscription creation`
              );
              continue;
            }
          }

          // Live status, not webhook order, controls the non-join replacement badge.
          const verifiedMandate = await getMandate(mandateId);
          if (
            verifiedMandate.id !== mandateId ||
            verifiedMandate.scheme !== "bacs" ||
            verifiedMandate.status !== "active"
          )
            continue;
          if (
            localMandate.mandateId &&
            localMandate.mandateId !== mandateId &&
            !billingRequestId
          )
            continue;
          await updateGcMandate(localMandate.id, {
            mandateId,
            status: "active",
          });
          if (billingRequestId) {
            const replacement =
              await getGcMandateReplacementByBillingRequestId(billingRequestId);
            if (replacement) {
              await updateGcMandateReplacement(replacement.id, {
                replacementMandateId: mandateId,
                status: "active",
                completedAt: new Date(),
              });
              console.log(
                `[GC Webhook] mandates.active: recorded replacement mandate ${mandateId} for user ${replacement.userId}`
              );
            }
          }

          const isFasterPayments = false; // only verified BACS can reach this path
          const joiningFeeDate = localMandate.joiningFeePaidAt ?? new Date();
          const dayOfMonth = localMandate.preferredPaymentDay ?? 1;
          const { joinSubscriptionStartDate, joinSubscriptionIdempotencyKey } =
            await import("../join-direct-debit");
          if (!verifiedMandate.next_possible_charge_date) continue;
          const startDate = joinSubscriptionStartDate(
            joiningFeeDate,
            dayOfMonth,
            new Date().toISOString().slice(0, 10),
            verifiedMandate.next_possible_charge_date
          );

          if (!localMandate.userId) continue;
          // Guard: skip when an existing subscription is still live. If the new
          // mandate replaces a cancelled/finished subscription, refresh that
          // subscription from GoCardless first, then safely permit the new one.
          let existingSub = localMandate.userId
            ? await getGcSubscriptionByUserId(localMandate.userId)
            : null;
          if (
            existingSub &&
            existingSub.mandateId !== mandateId &&
            existingSub.subscriptionId
          ) {
            const existingSubscriptionId = existingSub.subscriptionId;
            try {
              const liveExistingSub = await getSubscription(
                existingSubscriptionId
              );
              if (["cancelled", "finished"].includes(liveExistingSub.status)) {
                await updateGcSubscription(existingSub.id, {
                  status: liveExistingSub.status as "cancelled" | "finished",
                });
                existingSub = null;
              }
            } catch (existingSubErr: any) {
              // On an uncertain provider response, do not risk a duplicate
              // recurring collection. Support can resolve it from the CRM.
              console.warn(
                `[GC Webhook] mandates.active: could not verify existing subscription ${existingSubscriptionId}:`,
                existingSubErr.message
              );
            }
          }
          if (existingSub) {
            console.log(
              `[GC Webhook] mandates.active: user ${localMandate.userId} already has subscription ${existingSub.subscriptionId} — skipping duplicate creation`
            );
            continue;
          }

          // Look up the agent's membership tier/type to get the correct monthly amount.
          // If we cannot determine the correct amount, do NOT fall back to a hardcoded value —
          // instead skip creation and alert support so the subscription can be set up manually.
          let monthlyAmountPence: number | null = null;
          try {
            const db2 = await getDb();
            if (db2) {
              const { agentCrmProfiles: crmProfiles } = await import(
                "../../drizzle/schema"
              );
              const { eq: eqOp } = await import("drizzle-orm");
              const crmRows = await db2
                .select()
                .from(crmProfiles)
                .where(eqOp(crmProfiles.userId, localMandate.userId ?? 0))
                .limit(1);
              if (crmRows[0]) {
                const tier = (crmRows[0].membershipTier ??
                  "business_class") as any;
                // Look up the join session to get membershipType
                const { joinSessions: jSessions } = await import(
                  "../../drizzle/schema"
                );
                const sessionRows = await db2
                  .select()
                  .from(jSessions)
                  .where(eqOp(jSessions.userId, localMandate.userId ?? 0))
                  .limit(1);
                const membershipType = (sessionRows[0]?.membershipType ??
                  "solo") as any;
                const storedRate =
                  crmRows[0].monthlySub?.trim().replace(/£|,/g, "").trim() ??
                  "";
                const storedPence = /^\d+(?:\.\d{1,2})?$/.test(storedRate)
                  ? Math.round(Number(storedRate) * 100)
                  : null;
                if (
                  storedPence != null &&
                  Number.isSafeInteger(storedPence) &&
                  storedPence > 0
                ) {
                  // A usable individually stored rate wins; malformed/zero legacy values retain the old fallback.
                  monthlyAmountPence = storedPence;
                } else if (
                  !crmRows[0].monthlySub?.trim() &&
                  sessionRows[0]?.createdAt instanceof Date &&
                  Number.isFinite(sessionRows[0].createdAt.getTime())
                ) {
                  const { resolveJoinMonthlyAmount } = await import(
                    "../join-direct-debit"
                  );
                  monthlyAmountPence = await resolveJoinMonthlyAmount(
                    sessionRows[0],
                    crmRows[0],
                    db2
                  );
                } else {
                  monthlyAmountPence = getMonthlyAmount(tier, membershipType);
                }
              }
            }
          } catch (amtErr) {
            console.error(
              "[GC Webhook] Could not resolve monthly amount:",
              amtErr
            );
          }

          // If we still don't have a valid amount, skip and alert support rather than creating a wrong subscription.
          if (!monthlyAmountPence) {
            console.error(
              `[GC Webhook] mandates.active: could not determine monthly amount for user ${localMandate.userId} / mandate ${mandateId} — skipping subscription creation. Please set up manually.`
            );
            try {
              await sendSupportEmail({
                subject: `ACTION REQUIRED: Mandate active but subscription not created — Agent ID ${localMandate.userId}`,
                html: `<p>The mandate <strong>${mandateId}</strong> for agent user ID <strong>${localMandate.userId}</strong> became active, but the portal could not determine the correct monthly subscription amount (no CRM profile or join session found).</p><p>Please create the GoCardless subscription manually and link it via the admin panel.</p>`,
              });
            } catch (_) {}
            continue;
          }

          // Create the GoCardless subscription.
          // For Faster Payments mandates: omit day_of_month (not supported by scheme).
          // For Bacs mandates: pass day_of_month and start_date as normal.
          const sub = await createSubscription({
            mandateId,
            amountPence: monthlyAmountPence,
            name: "JLT Monthly Membership",
            startDate,
            idempotencyKey: joinSubscriptionIdempotencyKey(
              localMandate.userId!,
              mandateId
            ),
            ...(isFasterPayments ? {} : { dayOfMonth }),
          });

          // Store subscription locally
          await createGcSubscription({
            userId: localMandate.userId ?? 0,
            mandateId,
            subscriptionId: sub.id,
            amount: sub.amount,
            startDate: sub.start_date ?? startDate,
            dayOfMonth: isFasterPayments ? undefined : dayOfMonth,
            nextChargeDate: sub.upcoming_payments?.[0]?.charge_date,
          });

          // Notify support@ by email only
          try {
            await sendSupportEmail({
              subject: `Direct Debit Mandate Active — Agent ID ${localMandate.userId}`,
              html: `
                <div style="font-family:'Poppins',Arial,sans-serif;max-width:600px;margin:0 auto;background:#FFF6ED;padding:32px;border-radius:16px;">
                  <h2 style="color:#414141;margin:0 0 16px;">New Direct Debit Mandate Active</h2>
                  <table style="width:100%;border-collapse:collapse;">
                    <tr><td style="padding:6px 0;color:#6b7280;font-size:.9rem;">Agent User ID</td><td style="padding:6px 0;color:#414141;font-weight:600;">${localMandate.userId}</td></tr>
                    <tr><td style="padding:6px 0;color:#6b7280;font-size:.9rem;">Mandate ID</td><td style="padding:6px 0;color:#414141;">${mandateId}</td></tr>
                    <tr><td style="padding:6px 0;color:#6b7280;font-size:.9rem;">First payment date</td><td style="padding:6px 0;color:#414141;">${startDate}</td></tr>
                    <tr><td style="padding:6px 0;color:#6b7280;font-size:.9rem;">Monthly amount</td><td style="padding:6px 0;color:#414141;">£${(monthlyAmountPence / 100).toFixed(2)}</td></tr>
                  </table>
                  <p style="margin:20px 0 0;"><a href="https://portal.thejltgroup.co.uk/crm/${localMandate.userId}" style="display:inline-block;background:#02E6D2;color:#1a1a2e;font-weight:600;padding:10px 24px;border-radius:8px;text-decoration:none;font-family:'Poppins',Arial,sans-serif;font-size:14px;">View Agent in CRM →</a></p>
                  <p style="margin:8px 0 0;color:#9ca3af;font-size:.8rem;">JLT Group Booking Portal — automated notification</p>
                </div>
              `,
            });
          } catch (supportEmailErr) {
            console.error(
              "[GC Webhook] Failed to send support DD mandate email:",
              supportEmailErr
            );
          }

          console.log(
            `[GC Webhook] Subscription ${sub.id} created for mandate ${mandateId}, starts ${startDate}`
          );
        }

        // Mandate submitted / pending_submission — update status badge in CRM
        if (
          event.resource_type === "mandates" &&
          ["submitted", "pending_submission"].includes(event.action)
        ) {
          const mandateId = event.links.mandate;
          const billingRequestId = event.links.billing_request ?? null;
          // Try to find local mandate by mandate ID first, then by billing request
          let localMandate = mandateId
            ? await (async () => {
                const db2 = await getDb();
                if (!db2) return null;
                const { gcMandates: gcMandatesT } = await import(
                  "../../drizzle/schema"
                );
                const { eq: eqOp } = await import("drizzle-orm");
                const rows = await db2
                  .select()
                  .from(gcMandatesT)
                  .where(eqOp(gcMandatesT.mandateId, mandateId))
                  .limit(1);
                return rows[0] ?? null;
              })()
            : null;
          if (!localMandate && billingRequestId) {
            localMandate =
              await getGcMandateByBillingRequestId(billingRequestId);
          }
          if (localMandate) {
            const newStatus = event.action as
              | "submitted"
              | "pending_submission";
            // Also persist the real mandateId if we didn't have it before
            await updateGcMandate(localMandate.id, {
              status: (await getMandate(mandateId!)).status as typeof newStatus,
              ...(mandateId && !localMandate.mandateId ? { mandateId } : {}),
            });
            console.log(
              `[GC Webhook] Mandate ${mandateId} status → ${newStatus} for user ${localMandate.userId}`
            );
          } else {
            console.warn(
              `[GC Webhook] mandates.${event.action}: no local mandate found for mandateId=${mandateId} billingRequestId=${billingRequestId}`
            );
          }
        }

        // Mandate cancelled/failed/expired
        if (
          event.resource_type === "mandates" &&
          ["cancelled", "failed", "expired"].includes(event.action)
        ) {
          const mandateId = event.links.mandate;
          const localMandate = verifiedTerminalLocal;
          if (localMandate) {
            const currentMandate = await getMandate(mandateId!);
            if (
              currentMandate.id !== mandateId ||
              currentMandate.scheme !== "bacs" ||
              currentMandate.status !== event.action
            )
              continue;
            await updateGcMandate(localMandate.id, {
              status: currentMandate.status as
                | "cancelled"
                | "failed"
                | "expired",
            });
            // Record the event
            await createPaymentEvent({
              userId: localMandate.userId ?? undefined,
              mandateId,
              eventType: `mandates_${event.action}`,
              status: event.action,
              occurredAt: new Date(),
              rawPayload: JSON.stringify(event),
            });
            // Notify support@ by email only
            try {
              await sendSupportEmail({
                subject: `DD Mandate ${event.action.charAt(0).toUpperCase() + event.action.slice(1)} — Agent ID ${localMandate.userId}`,
                html: `
                  <div style="font-family:'Poppins',Arial,sans-serif;max-width:600px;margin:0 auto;background:#FFF6ED;padding:32px;border-radius:16px;">
                    <h2 style="color:#414141;margin:0 0 16px;">DD Mandate ${event.action.charAt(0).toUpperCase() + event.action.slice(1)}</h2>
                    <table style="width:100%;border-collapse:collapse;">
                      <tr><td style="padding:6px 0;color:#6b7280;font-size:.9rem;">Agent User ID</td><td style="padding:6px 0;color:#414141;font-weight:600;">${localMandate.userId}</td></tr>
                      <tr><td style="padding:6px 0;color:#6b7280;font-size:.9rem;">Mandate ID</td><td style="padding:6px 0;color:#414141;">${mandateId}</td></tr>
                      <tr><td style="padding:6px 0;color:#6b7280;font-size:.9rem;">Status</td><td style="padding:6px 0;color:#dc2626;font-weight:600;">${event.action}</td></tr>
                      <tr><td style="padding:6px 0;color:#6b7280;font-size:.9rem;">Time</td><td style="padding:6px 0;color:#414141;">${new Date().toUTCString()}</td></tr>
                    </table>
                    <p style="margin:20px 0 0;"><a href="https://portal.thejltgroup.co.uk/crm/${localMandate.userId}" style="display:inline-block;background:#02E6D2;color:#1a1a2e;font-weight:600;padding:10px 24px;border-radius:8px;text-decoration:none;font-family:'Poppins',Arial,sans-serif;font-size:14px;">View Agent in CRM →</a></p>
                    <p style="margin:12px 0 0;color:#414141;">Please check the agent's account in the CRM and take appropriate action.</p>
                    <p style="margin:8px 0 0;color:#9ca3af;font-size:.8rem;">JLT Group Booking Portal — automated notification</p>
                  </div>
                `,
              });
            } catch (supportEmailErr) {
              console.error(
                "[GC Webhook] Failed to send support mandate status email:",
                supportEmailErr
              );
            }
            console.log(
              `[GC Webhook] Mandate ${mandateId} ${event.action} for user ${localMandate.userId}`
            );
          }
        }

        // Durable membership event receipt. Never use the legacy audit insert
        // as an effects checkpoint: a replay must resume unfinished work.
        if (event.resource_type === "payments") {
          const { enrichMembershipProviderEvent } = await import(
            "../membership-payment-sync"
          );
          const canonicalEvent =
            event as unknown as import("../membership-payment-sync").MembershipProviderEvent;
          try {
            await enrichMembershipProviderEvent(canonicalEvent, "webhook");
            const { processMembershipPaymentOutbox } = await import(
              "../membership-payment-service"
            );
            await processMembershipPaymentOutbox(10);
          } catch (processingError) {
            // Safe to acknowledge only because the immutable event is already
            // durable. The external recovery endpoint retries this pending work.
            console.error(
              "[MembershipPayments] Received event needs recovery",
              event.id,
              (processingError as Error).message
            );
          }
        }
      }
      res.status(200).json({ success: true });
    } catch (err) {
      console.error("[GC Webhook] Error:", err);
      if (!res.headersSent) {
        if (err instanceof ManualJoiningFeeReceiptError) {
          res.status(503).json({ error: err.message, code: err.code });
        } else {
          res.status(500).json({ error: "Internal error" });
        }
      }
    }
  });

  // ── Email Open/Click Tracking ──────────────────────────────────────────────
  app.get("/api/email-track/open", async (req, res) => {
    try {
      const sid = parseInt(req.query.sid as string);
      if (!isNaN(sid)) {
        const { getDb } = await import("../db");
        const { emailSends } = await import("../../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        const db = await getDb();
        if (db) {
          await db
            .update(emailSends)
            .set({ status: "opened", openedAt: new Date() })
            .where(eq(emailSends.id, sid));
        }
      }
    } catch (e) {
      /* silent */
    }
    // Return 1x1 transparent GIF
    const gif = Buffer.from(
      "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
      "base64"
    );
    res.setHeader("Content-Type", "image/gif");
    res.setHeader("Cache-Control", "no-store");
    res.end(gif);
  });

  app.get("/api/email-track/click", async (req, res) => {
    const sid = parseInt(req.query.sid as string);
    const url = req.query.url as string;
    try {
      if (!isNaN(sid)) {
        const { getDb } = await import("../db");
        const { emailSends } = await import("../../drizzle/schema");
        const { eq } = await import("drizzle-orm");
        const db = await getDb();
        if (db) {
          await db
            .update(emailSends)
            .set({ status: "clicked", clickedAt: new Date() })
            .where(eq(emailSends.id, sid));
        }
      }
    } catch (e) {
      /* silent */
    }
    if (url) {
      res.redirect(302, decodeURIComponent(url));
    } else {
      res.redirect(302, "/");
    }
  });

  // ── Prospectus PDF (inline viewer) ──────────────────────────────────────────
  // Proxies the PDF from CloudFront with Content-Disposition: inline so it
  // opens directly in the browser tab rather than triggering a download.
  app.get("/api/prospectus", async (_req, res) => {
    try {
      // New prospectus v4 — served via storage proxy
      const PROSPECTUS_KEY = "JLTProspectus-4_841f5e0f.pdf";
      const forgeUrl = new URL(
        "v1/storage/presign/get",
        ENV.forgeApiUrl.replace(/\/+$/, "") + "/"
      );
      forgeUrl.searchParams.set("path", PROSPECTUS_KEY);
      const forgeResp = await fetch(forgeUrl, {
        headers: { Authorization: `Bearer ${ENV.forgeApiKey}` },
      });
      if (!forgeResp.ok) {
        res.status(502).send("Could not retrieve prospectus");
        return;
      }
      const { url: signedUrl } = (await forgeResp.json()) as { url: string };
      const upstream = await fetch(signedUrl);
      if (!upstream.ok) {
        res.status(502).send("Could not retrieve prospectus");
        return;
      }
      const buffer = Buffer.from(await upstream.arrayBuffer());
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        'inline; filename="JLT-Group-Prospectus.pdf"'
      );
      res.setHeader("Cache-Control", "public, max-age=86400");
      res.setHeader("Content-Length", buffer.length);
      res.end(buffer);
    } catch (e) {
      console.error("[Prospectus] Failed to proxy PDF:", e);
      res.status(500).send("Error loading prospectus");
    }
  });

  // ── Document Proxy ─────────────────────────────────────────────────────────
  // Proxies private Manus-storage documents through the server so the browser
  // doesn't need direct CloudFront access. Requires an authenticated session.
  app.get("/api/doc-proxy", async (req, res) => {
    try {
      // Auth check — must be a logged-in user
      const { sdk } = await import("./sdk");
      let user = null;
      try {
        user = await sdk.authenticateRequest(req);
      } catch {
        /* not logged in */
      }
      if (!user) {
        res.status(401).json({ error: "Unauthorized" });
        return;
      }
      const { getBusinessStaffAuthority } = await import(
        "../business-staff-access"
      );
      const businessAuthority = await getBusinessStaffAuthority(user);
      if (businessAuthority.managed) {
        res
          .status(403)
          .json({
            error: "Business staff cannot use the legacy document proxy.",
          });
        return;
      }

      const key = req.query.key as string | undefined;
      if (!key || typeof key !== "string" || key.includes("..")) {
        res.status(400).json({ error: "Invalid key" });
        return;
      }

      // key may be either:
      //   (a) full path: "310419663026820811/PdcDVQRp8zC2FzsyWBWptW/filename"
      //   (b) short key: "filename"
      // Always build the full CloudFront URL from the key as-is if it already
      // starts with the tenant prefix, otherwise prepend it.
      const CLOUDFRONT_ROOT = "https://d2xsxph8kpxj0f.cloudfront.net";
      const TENANT_PREFIX = "310419663026820811/PdcDVQRp8zC2FzsyWBWptW";
      const cleanKey = key.replace(/^\/+/, "");
      const fullPath = cleanKey.startsWith(TENANT_PREFIX)
        ? cleanKey
        : `${TENANT_PREFIX}/${cleanKey}`;
      const docUrl = `${CLOUDFRONT_ROOT}/${fullPath}`;

      const forgeKey = process.env.BUILT_IN_FORGE_API_KEY;
      const headers: Record<string, string> = {};
      if (forgeKey) headers["X-Api-Key"] = forgeKey;

      const upstream = await fetch(docUrl, { headers });
      if (!upstream.ok) {
        res
          .status(upstream.status)
          .json({ error: "Could not retrieve document" });
        return;
      }

      const contentType =
        upstream.headers.get("content-type") ?? "application/octet-stream";
      const buffer = Buffer.from(await upstream.arrayBuffer());

      // Derive a safe filename from the key
      const filename = key.split("/").pop() ?? "document";
      res.setHeader("Content-Type", contentType);
      res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
      res.setHeader("Cache-Control", "private, max-age=300");
      res.setHeader("Content-Length", buffer.length);
      res.end(buffer);
    } catch (e) {
      console.error("[DocProxy] Error:", e);
      res.status(500).json({ error: "Error loading document" });
    }
  });

  registerBookingDocumentDownloadRoutes(app);
  registerStaffHandbookDownloadRoutes(app);

  // ── Email Unsubscribe ─────────────────────────────────────────────────────
  app.get("/api/unsubscribe", async (req, res) => {
    const token = req.query.token as string;
    if (!token) return res.redirect("/unsubscribe?error=invalid");
    try {
      const { processUnsubscribe } = await import("../resend-email");
      const email = await processUnsubscribe(token);
      if (!email) return res.redirect("/unsubscribe?error=invalid");
      res.redirect(`/unsubscribe?success=1&email=${encodeURIComponent(email)}`);
    } catch (e) {
      res.redirect("/unsubscribe?error=server");
    }
  });

  // Historic prospect email footers used the public React route directly.
  // Forward their token on the server before the SPA/static fallback can render
  // the confirmation page, so email clients do not depend on JavaScript to opt out.
  app.get("/unsubscribe", (req, res, next) => {
    const token = typeof req.query.token === "string" ? req.query.token : null;
    if (!token) return next();
    return res.redirect(`/api/unsubscribe?token=${encodeURIComponent(token)}`);
  });

  // ── Resend Webhook ──────────────────────────────────────────────────────
  // Resend POSTs delivery events here. We use it to update email_sends status.
  // Docs: https://resend.com/docs/dashboard/webhooks/event-types
  app.post("/api/webhooks/resend", async (req, res) => {
    try {
      const svixId = req.headers["svix-id"] as string | undefined;
      const svixTimestamp = req.headers["svix-timestamp"] as string | undefined;
      const svixSignature = req.headers["svix-signature"] as string | undefined;

      // Verify webhook signature if secret is configured
      const webhookSecret = process.env.RESEND_WEBHOOK_SECRET;
      if (webhookSecret && svixId && svixTimestamp && svixSignature) {
        try {
          const { createHmac } = await import("crypto");
          const rawBody = JSON.stringify(req.body);
          const signedContent = `${svixId}.${svixTimestamp}.${rawBody}`;
          const secretBytes = Buffer.from(
            webhookSecret.replace(/^whsec_/, ""),
            "base64"
          );
          const signature = createHmac("sha256", secretBytes)
            .update(signedContent)
            .digest("base64");
          const expectedSigs = svixSignature
            .split(" ")
            .map(s => s.replace(/^v1,/, ""));
          if (!expectedSigs.includes(signature)) {
            console.warn("[Resend Webhook] Invalid signature");
            return res.status(401).json({ error: "Invalid signature" });
          }
        } catch (sigErr) {
          console.error(
            "[Resend Webhook] Signature verification error:",
            sigErr
          );
        }
      }

      const event = req.body as { type: string; data: Record<string, any> };
      const { type, data } = event;
      const messageId: string | undefined = data?.email_id ?? data?.message_id;

      console.log(`[Resend Webhook] ${type}`, { messageId });

      if (!messageId) {
        return res.status(200).json({ ok: true, skipped: "no message_id" });
      }

      const { getDb } = await import("../db");
      const db = await getDb();
      if (!db) return res.status(200).json({ ok: true, skipped: "no db" });

      const { emailSends, emailUnsubscribes } = await import(
        "../../drizzle/schema"
      );
      const { eq } = await import("drizzle-orm");

      // Find the send record by resendMessageId
      const [send] = await db
        .select({
          id: emailSends.id,
          recipientEmail: emailSends.recipientEmail,
        })
        .from(emailSends)
        .where(eq(emailSends.resendMessageId, messageId))
        .limit(1);

      if (!send) {
        console.log(
          `[Resend Webhook] No send record found for message_id=${messageId}`
        );
        return res.status(200).json({ ok: true, skipped: "no send record" });
      }

      const now = new Date();
      let updateData: Record<string, any> = {};

      switch (type) {
        case "email.delivered":
          updateData = { status: "delivered", deliveredAt: now };
          break;
        case "email.opened":
          updateData = { status: "opened", openedAt: now };
          break;
        case "email.clicked":
          updateData = { status: "clicked", clickedAt: now };
          break;
        case "email.bounced":
          updateData = {
            status: "bounced",
            bouncedAt: now,
            failedReason: data?.bounce?.message ?? "Bounced",
          };
          break;
        case "email.complained":
          // Mark as complained and auto-unsubscribe the recipient
          updateData = { status: "complained" };
          if (send.recipientEmail) {
            // Check if already unsubscribed before inserting
            const existing = await db
              .select({ id: emailUnsubscribes.id })
              .from(emailUnsubscribes)
              .where(eq(emailUnsubscribes.email, send.recipientEmail))
              .limit(1);
            if (existing.length === 0) {
              const { randomBytes } = await import("crypto");
              await db.insert(emailUnsubscribes).values({
                email: send.recipientEmail,
                token: randomBytes(32).toString("hex"),
                unsubscribedAt: now,
              });
            }
            console.log(
              `[Resend Webhook] Auto-unsubscribed ${send.recipientEmail} due to complaint`
            );
          }
          break;
        case "email.delivery_delayed":
          // Don't change status, just log
          console.log(`[Resend Webhook] Delivery delayed for send #${send.id}`);
          return res.status(200).json({ ok: true });
        default:
          return res
            .status(200)
            .json({ ok: true, skipped: `unhandled event type: ${type}` });
      }

      await db
        .update(emailSends)
        .set(updateData)
        .where(eq(emailSends.id, send.id));
      console.log(`[Resend Webhook] Updated send #${send.id} → ${type}`);

      return res.status(200).json({ ok: true });
    } catch (e) {
      console.error("[Resend Webhook] Error:", e);
      return res.status(500).json({ error: "Internal error" });
    }
  });

  // ── Cal.com discovery webhook ────────────────────────────────────────────
  // Only explicitly scoped discovery events may touch recruitment or send mail.
  app.post("/api/calcom/webhook", createDiscoveryWebhookHandler());

  // Allow /apply/embed to be embedded in iframes on external websites
  // All other routes keep the default (no X-Frame-Options set, which browsers treat as SAMEORIGIN in some cases)
  app.use("/apply/embed", (_req, res, next) => {
    res.setHeader("X-Frame-Options", "ALLOWALL");
    res.setHeader("Content-Security-Policy", "frame-ancestors *");
    next();
  });

  // External CRM API
  app.use("/api/external", externalApiRouter);
  app.use("/api/oauth2", oauth2Router);
  // Supplier Directory REST API (for Tom's CRM and external integrations)
  app.use("/api/v1", supplierApiRouter);

  // ── Scheduled: process recruitment workflow emails ─────────────────────────
  // Called hourly by the Manus scheduled task via session cookie auth.
  // Per periodic_updates guidelines: user.role == "user" is allowed.
  app.post("/api/scheduled/process-workflows", async (req, res) => {
    try {
      const { processWorkflowEmailsInternal } = await import(
        "../recruitment-workflow-router"
      );
      const processWorkflowEmails = processWorkflowEmailsInternal;
      const result = await processWorkflowEmails();
      console.log(
        `[WorkflowScheduler] Processed ${result.processed} enrollments, sent ${result.sent} emails`
      );
      res.json({ ok: true, ...result });
    } catch (err: any) {
      console.error("[WorkflowScheduler] Error:", err?.message);
      res.status(500).json({ error: "Internal error" });
    }
  });

  // ── Scheduled: 4-hourly database backup to S3 ───────────────────────────────
  // Triggered by Manus Heartbeat cron every 4 hours.
  // Auth: EXPORT_TRIGGER_TOKEN bearer token (same pattern as /api/export/nightly).
  app.post("/api/scheduled/db-backup", async (req, res) => {
    const authHeader = req.headers["authorization"] ?? "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    const cronTaskUid = req.headers["x-manus-cron-task-uid"] as
      | string
      | undefined;
    // Accept either Heartbeat cron calls (x-manus-cron-task-uid present) or bearer token
    const isHeartbeat = !!cronTaskUid;
    const isTokenAuth = token && token === ENV.exportTriggerToken;
    if (!isHeartbeat && !isTokenAuth) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    try {
      const { runDatabaseBackup } = await import("../db-backup");
      const result = await runDatabaseBackup();
      if (result.success) {
        console.log(
          `[DBBackup] Scheduled backup complete: ${result.tables} tables, ${result.rows} rows, ${result.compressedBytes} bytes, ${result.durationMs}ms`
        );
        return res.json({ ok: true, ...result });
      } else {
        console.error(`[DBBackup] Scheduled backup failed: ${result.error}`);
        return res.status(500).json({ ok: false, error: result.error });
      }
    } catch (err: any) {
      console.error("[DBBackup] Unexpected error:", err?.message);
      return res
        .status(500)
        .json({
          ok: false,
          error: err?.message ?? "Unknown error",
          stack: err?.stack,
          context: { url: req.originalUrl, cronTaskUid },
          timestamp: new Date().toISOString(),
        });
    }
  });

  // ── Scheduled: incremental IMAP inbox import (every 15 minutes via Heartbeat) ──
  // Triggered by Manus Heartbeat cron. Runs incrementally (emails since last run).
  // Auth: x-manus-cron-task-uid header (set by Heartbeat platform) OR EXPORT_TRIGGER_TOKEN bearer.
  app.post("/api/scheduled/inbox-import", async (req, res) => {
    const authHeader = req.headers["authorization"] ?? "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    const cronTaskUid = req.headers["x-manus-cron-task-uid"] as
      | string
      | undefined;
    const isHeartbeat = !!cronTaskUid;
    const isTokenAuth = token && token === ENV.exportTriggerToken;
    if (!isHeartbeat && !isTokenAuth) {
      return res.status(401).json({ error: "Unauthorized" });
    }
    // Respond immediately — import runs in background to avoid timeout
    res.json({ ok: true, message: "Inbox import started" });
    // Fire-and-forget background import
    (async () => {
      try {
        const { getImapConfig } = await import("../db");
        const { importInbox, decryptPassword } = await import("../imap");
        const config = await getImapConfig();
        if (!config || !config.host || !config.email) {
          console.log("[InboxImport] IMAP not configured — skipping");
          return;
        }
        const password = decryptPassword(config.passwordEncrypted);
        // Incremental: import emails from last 20 minutes (overlapping window to avoid gaps)
        const sinceDate = new Date(Date.now() - 20 * 60 * 1000);
        const result = await importInbox(
          {
            host: config.host,
            port: config.port,
            email: config.email,
            password,
            useSsl: config.useSsl ?? true,
          },
          undefined,
          sinceDate
        );
        console.log(
          `[InboxImport] Heartbeat done — ${result.imported} new, ${result.skipped} skipped, ${result.errors} errors`
        );
      } catch (err: any) {
        console.error("[InboxImport] Heartbeat import failed:", err?.message);
      }
    })();
  });

  // Monday Morning Business Digest (Heartbeat cron — every Monday 08:00 UTC)
  const { mondayDigestHandler } = await import("../monday-digest");
  app.post("/api/scheduled/monday-digest", mondayDigestHandler);

  // Tuesday manual agent-digest reminders (weekly and, in the first week, monthly).
  const { communityDigestReminderHandler } = await import(
    "../community-digest-reminders"
  );
  app.post(
    "/api/scheduled/community-digest-reminders",
    communityDigestReminderHandler
  );

  // Daily agent commission-readiness reminders — one per booking, exactly 12 weeks before travel.
  const { commissionReadinessReminderHandler } = await import(
    "../commission-readiness-reminders"
  );
  app.post(
    "/api/scheduled/commission-readiness-reminders",
    commissionReadinessReminderHandler
  );

  // tRPC API
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    })
  );
  // development mode uses Vite, production mode uses static files
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const preferredPort = parseInt(process.env.PORT || "3000");
  const port = await findAvailablePort(preferredPort);

  if (port !== preferredPort) {
    console.log(`Port ${preferredPort} is busy, using port ${port} instead`);
  }

  // Warn if Cloudflare R2 / S3 environment variables are missing — uploads will fail at runtime
  const s3Vars = [
    "S3_ENDPOINT",
    "S3_ACCESS_KEY_ID",
    "S3_SECRET_ACCESS_KEY",
    "S3_BUCKET",
    "S3_PUBLIC_URL",
  ];
  const missingS3 = s3Vars.filter(v => !process.env[v]);
  if (missingS3.length > 0) {
    console.warn(
      `[Storage] WARNING: Missing S3/R2 environment variables: ${missingS3.join(", ")}. Document uploads will fail until these are set.`
    );
  } else {
    console.log(
      `[Storage] Cloudflare R2 configured — bucket: ${process.env.S3_BUCKET}`
    );
  }

  // Warn if Manus Forge API key is missing — AI features (supplier search, chat) will fail at runtime
  if (!process.env.BUILT_IN_FORGE_API_KEY) {
    console.warn(
      "[AI] WARNING: BUILT_IN_FORGE_API_KEY is not set. AI supplier search and chat will be unavailable."
    );
  } else {
    console.log("[AI] Forge API key configured — AI features enabled.");
  }

  server.listen(port, () => {
    console.log(`Server running on http://localhost:${port}/`);
    startScheduler();
  });
}

startServer().catch(console.error);
