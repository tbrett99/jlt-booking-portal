import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BOOKING_TERMS_CANONICAL_URL,
  BOOKING_TERMS_SECTIONS,
} from "../shared/booking-terms";
import { registerPublicBookingTermsRoutes } from "./public-booking-terms";

const CANONICAL = "https://portal.thejltgroup.co.uk/bookingterms";
// Independently calculated from the original source-sections.json extraction,
// not generated from the imported production data or rendered page at test time.
// Ordered [{number,title,html}], UTF-8 JSON, whitespace collapsed within strings.
const ORIGINAL_NORMALIZED_SHA256 =
  "e9fe1600ebf153d4a67e254adf82e3972e22767f67951b52e69b31b332acbf81";
const ORIGINAL_TITLES = [
  "Introduction",
  "Our Role",
  "Booking, Payment, and Pricing Errors",
  "Service Charges",
  "Flights",
  "Changes and Cancellations by You",
  "Changes and Cancellations by Us or the Supplier",
  "Our Responsibility and Liability",
  "Financial Protection",
  "Package Holidays",
  "Unavoidable and Extraordinary Circumstances (Force Majeure)",
  "Insurance",
  "Passports, Visas, and Health Requirements",
  "Special Requests",
  "Accommodation, Ratings, and Local Charges",
  "Building Works and Third-Party Guests",
  "Behaviour and Indemnity",
  "Delivery of Documents",
  "Final Travel Checks",
  "Complaints",
  "Privacy",
  "Governing Law",
];
const normalize = (value: string) => value.replace(/\s+/g, " ").trim();
const fingerprint = (
  rows: readonly { number: number; title: string; html: string }[]
) =>
  createHash("sha256")
    .update(
      JSON.stringify(
        rows.map(row => ({
          number: row.number,
          title: normalize(row.title),
          html: normalize(row.html),
        }))
      )
    )
    .digest("hex");

let server: Server;
let port: number;
type Reply = {
  status: number | undefined;
  headers: import("node:http").IncomingHttpHeaders;
  body: string;
};

function get(
  path = "/bookingterms",
  method = "GET",
  headers: Record<string, string> = {}
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      { hostname: "127.0.0.1", port, path, method, headers, agent: false },
      res => {
        const chunks: Buffer[] = [];
        res.on("data", chunk => chunks.push(Buffer.from(chunk)));
        res.on("error", reject);
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          })
        );
      }
    );
    req.setTimeout(5000, () =>
      req.destroy(new Error("Loopback request timeout"))
    );
    req.on("error", reject);
    req.end();
  });
}

beforeAll(async () => {
  // Synthetic app ONLY: no _core/index import, DB, credentials or provider mocks.
  const app = express();
  app.set("trust proxy", true);
  registerPublicBookingTermsRoutes(app);
  app.use((_req, res) => {
    res.set("X-Downstream-Visited", "true");
    res.status(404).send("synthetic downstream");
  });
  server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve()))
    );
  }
});

describe("reviewed booking terms source", () => {
  it("matches the independent original fixture hash and all 22 exact titles", () => {
    expect(BOOKING_TERMS_SECTIONS).toHaveLength(22);
    expect(BOOKING_TERMS_SECTIONS.map(section => section.number)).toEqual(
      Array.from({ length: 22 }, (_, index) => index + 1)
    );
    expect(BOOKING_TERMS_SECTIONS.map(section => section.title)).toEqual(
      ORIGINAL_TITLES
    );
    expect(fingerprint(BOOKING_TERMS_SECTIONS)).toBe(
      ORIGINAL_NORMALIZED_SHA256
    );
  });

  it("contains only the reviewed source HTML elements and attributes", () => {
    const allowedTags = new Set([
      "a",
      "div",
      "p",
      "strong",
      "table",
      "tbody",
      "td",
      "th",
      "thead",
      "tr",
    ]);
    const allowedAttributes = new Set(["class", "href", "target", "rel"]);
    for (const section of BOOKING_TERMS_SECTIONS) {
      for (const tag of section.html.matchAll(/<\/?([a-z][\w-]*)([^>]*)>/gi)) {
        expect(allowedTags.has(tag[1])).toBe(true);
        const attributes = [...tag[2].matchAll(/([\w-]+)="([^"]*)"/g)];
        for (const attribute of attributes) {
          expect(allowedAttributes.has(attribute[1])).toBe(true);
          if (attribute[1] === "href") {
            expect(attribute[2]).toMatch(/^(?:https:\/\/|mailto:)/);
          }
        }
        expect(tag[2].replace(/([\w-]+)="([^"]*)"/g, "").trim()).toBe("");
      }
      expect(section.html).not.toMatch(/<!--[\s\S]*?-->|javascript:|<script/i);
    }
  });
});

describe("standalone public booking terms HTTP route", () => {
  it("serves complete SSR HTML anonymously, before any downstream handler", async () => {
    const reply = await get();
    expect(reply.status).toBe(200);
    expect(reply.headers["content-type"]).toMatch(
      /^text\/html; charset=utf-8$/
    );
    expect(reply.headers["x-downstream-visited"]).toBeUndefined();
    expect(reply.headers["set-cookie"]).toBeUndefined();
    expect(reply.body).toMatch(/^<!DOCTYPE html>/);
    expect(reply.body).toContain('<html lang="en-GB">');
    expect(reply.body).toContain("Janine Loves Ltd t/a The JLT Group");
    expect(reply.body).toContain("Last updated: March 2026");
    expect(reply.body).toContain("PTS No. 6090");
    expect(reply.body).toContain("ATOL No. 12564");
    expect(reply.body).toContain(
      'href="https://hub.thejltgroup.co.uk/bookingterms"'
    );
  });

  it("renders all 22 sections open with exact title/content matching the original hash", async () => {
    const { body } = await get();
    const rendered = [
      ...body.matchAll(
        /<details class="term-section" id="jlt-sec-(\d+)" open>\s*<summary>[\s\S]*?<span class="section-title">([\s\S]*?)<\/span>[\s\S]*?<\/summary>\s*<div class="term-content">([\s\S]*?)<\/div>\s*<\/details>/g
      ),
    ].map(match => ({
      number: Number(match[1]),
      title: match[2],
      html: match[3],
    }));
    expect(rendered).toHaveLength(22);
    expect(fingerprint(rendered)).toBe(ORIGINAL_NORMALIZED_SHA256);
    rendered.forEach((section, index) => {
      expect(section.title).toBe(ORIGINAL_TITLES[index]);
      expect(normalize(section.html)).toBe(
        normalize(BOOKING_TERMS_SECTIONS[index].html)
      );
    });
    expect([...body.matchAll(/<details\b/g)]).toHaveLength(22);
    expect([...body.matchAll(/<table>/g)]).toHaveLength(2);
    expect(body).toContain('href="mailto:support@thejltgroup.co.uk"');
    expect(body).toContain(
      'href="https://www.protectedtrustservices.com/consumer" target="_blank" rel="noopener"'
    );
    expect(body).toContain(
      'href="https://www.gov.uk/foreign-travel-advice" target="_blank" rel="noopener"'
    );
    expect(body).toContain("Supplier Cancellation Terms");
    expect(body).toContain("Ticketed Flights");
    expect(body).toContain("£25 per person per change");
    expect(body).toContain("£50–£100");
  });

  it("sets restrictive, exact-byte hash CSP and route-only noindex/cache headers", async () => {
    const { body, headers } = await get();
    const csp = String(headers["content-security-policy"]);
    expect(headers["cache-control"]).toBe("no-cache");
    expect(headers["x-robots-tag"]).toBe("noindex, follow");
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["x-frame-options"]).toBeUndefined();
    expect(headers["referrer-policy"]).toBe("no-referrer");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'none'");
    expect(csp).not.toContain("frame-ancestors");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|https?:|nonce-/);
    for (const [tag, directive] of [
      ["script", "script-src"],
      ["style", "style-src"],
    ]) {
      const blocks = [
        ...body.matchAll(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, "g")),
      ];
      expect(blocks).toHaveLength(1);
      const expectedHash = createHash("sha256")
        .update(blocks[0][1])
        .digest("base64");
      expect(csp.split("; ")).toContain(
        `${directive} 'sha256-${expectedHash}'`
      );
    }
    expect(body).not.toMatch(/\s(?:on\w+|style)\s*=|<script[^>]+src=/i);
  });

  it("has fixed route-specific search/social metadata, never request-derived URLs", async () => {
    expect(BOOKING_TERMS_CANONICAL_URL).toBe(CANONICAL);
    const clean = await get();
    const untrusted = await get(
      "/bookingterms?next=https%3A%2F%2Fevil.invalid&title=%3Cscript%3E",
      "GET",
      {
        Host: "evil.invalid",
        "X-Forwarded-Host": "evil.invalid",
        "X-Forwarded-Proto": "http",
        Cookie: "session=synthetic",
        Authorization: "Bearer synthetic",
      }
    );
    expect(untrusted.status).toBe(200);
    expect(untrusted.body).toBe(clean.body);
    expect(untrusted.body).not.toContain("evil.invalid");
    expect(untrusted.headers["set-cookie"]).toBeUndefined();
    expect(clean.body).toContain(
      "<title>Booking Terms &amp; Conditions | The JLT Group</title>"
    );
    expect(clean.body).toContain(
      '<meta name="description" content="The JLT Group customer booking terms'
    );
    expect(clean.body).toContain(
      '<meta name="robots" content="noindex,follow">'
    );
    expect(clean.body).toContain(`<link rel="canonical" href="${CANONICAL}">`);
    expect(clean.body).toContain(
      `<meta property="og:url" content="${CANONICAL}">`
    );
    expect(clean.body).toContain('<meta property="og:title"');
    expect(clean.body).toContain('<meta property="og:description"');
    expect(clean.body).toContain('<meta name="twitter:title"');
    expect(clean.body).toContain('<meta name="twitter:description"');
    expect(clean.body).not.toContain("og:image");
  });

  it("provides native keyboard disclosures and numbered labelled section navigation", async () => {
    const { body } = await get();
    expect(body).toContain('<a class="skip-link" href="#booking-terms">');
    expect(body).toContain('id="booking-terms" tabindex="-1"');
    expect(body).toContain(
      '<nav class="contents" id="terms-contents" aria-labelledby="contents-heading">'
    );
    const navigation = body.match(/<nav\b[\s\S]*?<\/nav>/)![0];
    const links = [...navigation.matchAll(/href="#jlt-sec-(\d+)"/g)];
    expect(links.map(match => Number(match[1]))).toEqual(
      Array.from({ length: 22 }, (_, i) => i + 1)
    );
    for (let number = 1; number <= 22; number++) {
      expect(body).toContain(`id="jlt-sec-${number}" open>`);
      expect(navigation).toContain(
        `<span class="nav-number">${number}.</span>`
      );
    }
    expect(body).toContain(
      'role="status" aria-live="polite" aria-atomic="true"'
    );
    expect(body).toContain('aria-label="Document actions" hidden');
    expect(body).toContain('id="expand-all">Expand all</button>');
    expect(body).toContain('id="collapse-all">Collapse all</button>');
    expect(body).toContain(
      'id="print-terms" class="primary">Print / Save PDF</button>'
    );
    expect(body).toContain('id="copy-link">Copy link</button>');
    expect(body).toContain('window.addEventListener("hashchange"');
    expect(body).toContain("openHash(window.location.hash)");
    expect(body).toContain("/^#jlt-sec-(?:[1-9]|1[0-9]|2[0-2])$/");
  });

  it("prints closed disclosures, complete tables, and excludes navigation/actions", async () => {
    const { body } = await get();
    expect(body).toContain("@media print");
    expect(body).toContain(
      "details::details-content{display:block!important;content-visibility:visible!important;"
    );
    expect(body).toContain("details>:not(summary){display:block!important;");
    expect(body).toContain(".skip-link,.tools,.status,.contents");
    expect(body).toContain("thead{display:table-header-group}");
    expect(body).toContain('window.addEventListener("beforeprint"');
    expect(body).toContain('window.addEventListener("afterprint"');
    expect(body).toContain(
      "printState = sections.map(section => section.open)"
    );
    expect(body).toContain("section.open = printState[index]");
  });

  it("does not include private UI, member pricing, forms or remotely loaded resources", async () => {
    const { body } = await get();
    expect(body).not.toMatch(
      /<form\b|<input\b|<iframe\b|<img\b|<object\b|<embed\b|<video\b|<audio\b/i
    );
    expect(body).not.toMatch(
      /LearnWorlds|cookie\s*(?:popup|banner)|enquiry\s*widget|fee\s*schedule|dashboard|sign\s*in|log\s*in|membership\s*plans/i
    );
    expect(body).not.toMatch(
      /£(?:49|59|99|199|249)(?:[\s<.,]|$)|per\s*month|\/month/
    );
    expect(body).not.toMatch(
      /localStorage|sessionStorage|document\.cookie|serviceWorker|fetch\(|XMLHttpRequest|eval\(|new Function|analytics|gtag\(/
    );
    expect(body).not.toMatch(
      /<link\b[^>]*rel="(?:stylesheet|preload|prefetch)"|@import|url\(/i
    );
    expect(body).toContain("navigator.clipboard.writeText(canonical)");
    expect(body).toContain('status.textContent = "Copy unavailable.');
  });

  it("serves HEAD with the GET security/content headers and no response body", async () => {
    const full = await get();
    const head = await get("/bookingterms", "HEAD");
    expect(head.status).toBe(200);
    expect(head.body).toBe("");
    for (const name of [
      "content-type",
      "content-length",
      "content-security-policy",
      "cache-control",
      "x-robots-tag",
    ]) {
      expect(head.headers[name]).toBe(full.headers[name]);
    }
    expect(head.headers["x-downstream-visited"]).toBeUndefined();
    expect(Number(head.headers["content-length"])).toBe(
      Buffer.byteLength(full.body)
    );
  });

  it("redirects alias GET and HEAD to the fixed canonical path without retaining query input", async () => {
    for (const method of ["GET", "HEAD"]) {
      const reply = await get(
        "/booking-terms?next=https://evil.invalid&redirect=//evil.invalid",
        method
      );
      expect(reply.status).toBe(308);
      expect(reply.headers.location).toBe("/bookingterms");
      expect(reply.headers["cache-control"]).toBe("no-cache");
      expect(reply.headers["x-robots-tag"]).toBe("noindex, follow");
      expect(reply.headers["set-cookie"]).toBeUndefined();
      expect(reply.headers["x-downstream-visited"]).toBeUndefined();
      expect(reply.body).not.toContain("evil.invalid");
      if (method === "HEAD") expect(reply.body).toBe("");
    }
  });

  it("leaves unknown paths, private endpoints, robots and non-read methods to downstream", async () => {
    for (const [path, method] of [
      ["/bookingterms/unknown", "GET"],
      ["/booking-terms/unknown", "GET"],
      ["/unrelated", "GET"],
      ["/api/private", "GET"],
      ["/robots.txt", "GET"],
      ["/bookingterms", "POST"],
      ["/bookingterms", "PUT"],
      ["/booking-terms", "POST"],
    ]) {
      const reply = await get(path, method);
      expect(reply.status).toBe(404);
      expect(reply.body).toBe("synthetic downstream");
      expect(reply.headers["x-downstream-visited"]).toBe("true");
      expect(reply.headers["content-security-policy"]).toBeUndefined();
      expect(reply.headers["x-robots-tag"]).toBeUndefined();
    }
  });

  it("keeps the standalone module independent and registers immediately after trust proxy", () => {
    const module = readFileSync(
      new URL("./public-booking-terms.ts", import.meta.url),
      "utf8"
    );
    const imports = [...module.matchAll(/from\s+["']([^"']+)["']/g)].map(
      match => match[1]
    );
    expect(imports).toEqual([
      "node:crypto",
      "express",
      "../shared/booking-terms",
    ]);
    expect(module).not.toMatch(
      /process\.env|import\(|getDb|authenticateRequest|createContext/
    );
    const index = readFileSync(
      new URL("./_core/index.ts", import.meta.url),
      "utf8"
    );
    expect(index).toContain(
      'import { registerPublicBookingTermsRoutes } from "../public-booking-terms";'
    );
    expect(index).toMatch(
      /app\.set\("trust proxy", true\);\s*registerPublicBookingTermsRoutes\(app\);/
    );
    expect(
      index.indexOf("registerPublicBookingTermsRoutes(app);")
    ).toBeLessThan(index.indexOf('app.get("/robots.txt"'));
  });
});
