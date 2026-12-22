import { createHash } from "node:crypto";
import type { Express, RequestHandler } from "express";
import {
  BOOKING_TERMS_ATOL_NUMBER,
  BOOKING_TERMS_CANONICAL_URL,
  BOOKING_TERMS_COMPANY,
  BOOKING_TERMS_LAST_UPDATED,
  BOOKING_TERMS_PTS_NUMBER,
  BOOKING_TERMS_SECTIONS,
  BOOKING_TERMS_SOURCE_URL,
} from "../shared/booking-terms";

const TITLE = "Booking Terms & Conditions | The JLT Group";
const DESCRIPTION =
  "The JLT Group customer booking terms and conditions, March 2026. Read all 22 sections, including payments, cancellations, financial protection and travel requirements.";

// These are reviewed constants, not request values, remote assets or generated code.
const STYLE = `
:root{color-scheme:light;--ink:#292f30;--muted:#536364;--teal:#235f5b;--line:#d5e3df;--paper:#fffefa;--wash:#eaf5f1}
*{box-sizing:border-box}
html{scroll-padding-top:1.5rem}
body{margin:0;background:var(--wash);color:var(--ink);font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;font-size:1rem;line-height:1.75;-webkit-text-size-adjust:100%}
a{color:var(--teal);text-underline-offset:.2em;overflow-wrap:anywhere}
a:hover{text-decoration-thickness:2px}
a:focus-visible,button:focus-visible,summary:focus-visible{outline:3px solid #236d68;outline-offset:5px;border-radius:3px}
.skip-link{position:absolute;top:.75rem;left:1rem;transform:translateY(-180%);background:var(--paper);padding:.5rem 1rem;z-index:2}
.skip-link:focus{transform:none}
.shell{width:min(1160px,calc(100% - 3rem));margin-inline:auto}
.masthead{padding-block:1.7rem;border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;gap:1rem}
.wordmark{font-size:1.15rem;font-weight:750;letter-spacing:.09em;line-height:1.3}
.masthead-label,.eyebrow{font-size:.75rem;letter-spacing:.14em;text-transform:uppercase;font-weight:650;color:var(--teal)}
.hero{padding-block:3.5rem 2.5rem;max-width:820px}
.eyebrow{margin:0 0 .8rem}
h1{font-size:clamp(2.1rem,5.4vw,3.6rem);font-weight:650;letter-spacing:-.045em;line-height:1.1;margin:0 0 1.25rem;max-width:700px}
.hero-intro{font-size:1.06rem;color:var(--muted);max-width:640px;margin:0 0 1.5rem}
.metadata{display:flex;gap:.6rem;flex-wrap:wrap;list-style:none;padding:0;margin:0}
.metadata li{border:1px solid #c8dbd5;border-radius:99px;padding:.3rem .85rem;font-size:.8rem;background:#f5fbf8}
.tools{display:flex;align-items:center;flex-wrap:wrap;gap:.6rem;margin-bottom:.6rem}
.tools[hidden]{display:none}
button{font:inherit;font-size:.85rem;font-weight:600;color:var(--ink);background:var(--paper);border:1px solid #b6ceC6;border-radius:.5rem;padding:.65rem 1rem;min-height:44px;cursor:pointer}
button:hover{background:#dceee7;border-color:#729b91}
button.primary{color:white;background:var(--teal);border-color:var(--teal)}
button.primary:hover{background:#194b48}
.status{min-height:1.6rem;margin:0 0 1.2rem;color:var(--muted);font-size:.85rem;overflow-wrap:anywhere}
.layout{display:grid;grid-template-columns:285px minmax(0,1fr);gap:1.5rem;align-items:start;padding-bottom:3rem}
.contents{background:#f5fbf8;border:1px solid var(--line);border-radius:1rem;padding:1.5rem 1.25rem}
.contents h2{margin:0;font-size:1rem;letter-spacing:-.02em}
.contents-intro{margin:.15rem 0 .8rem;font-size:.8rem;color:var(--muted)}
.contents ol{list-style:none;padding:0;margin:0;counter-reset:none}
.contents li+li{border-top:1px solid #deE9e4}
.contents a{display:flex;gap:.65rem;align-items:baseline;font-size:.8rem;line-height:1.55;padding:.65rem .2rem;color:var(--ink);text-decoration:none;min-height:44px}
.contents a:hover{color:var(--teal);text-decoration:underline}
.nav-number{color:var(--teal);font-variant-numeric:tabular-nums;flex:0 0 1.25rem;font-size:.72rem}
.terms{min-width:0}
.terms-heading{font-size:.8rem;font-weight:500;color:var(--muted);margin:0 0 .8rem}
.term-section{background:var(--paper);border:1px solid var(--line);border-radius:1rem;margin:0 0 1rem;overflow:hidden;scroll-margin-top:1.5rem}
.term-section:target{border-color:#6c9e91;box-shadow:0 0 0 2px #c7ded5}
summary{display:flex;align-items:center;gap:.9rem;cursor:pointer;list-style:none;padding:1.4rem 1.65rem;min-height:76px}
summary::-webkit-details-marker{display:none}
.section-number{display:grid;place-items:center;flex:0 0 2rem;width:2rem;height:2rem;background:#e7f2ed;border-radius:.5rem;color:var(--teal);font-size:.75rem;font-weight:700;font-variant-numeric:tabular-nums}
summary h2{margin:0;flex:1;font-size:1.05rem;line-height:1.45;font-weight:650;letter-spacing:-.015em}
summary::after{content:"+";color:var(--teal);font-size:1.4rem;font-weight:400;flex:0 0 1rem;text-align:center}
details[open]>summary::after{content:"−"}
details[open]>summary{border-bottom:1px solid #e5ece8}
.term-content{padding:1.4rem 1.65rem 1.65rem;font-size:.94rem;overflow-wrap:anywhere}
.term-content p{margin:0 0 1rem}
.term-content>:last-child,.jlt-clause>:last-child{margin-bottom:0}
.jlt-clause{margin:1.2rem 0;padding-left:1rem;border-left:2px solid #cbdfd5}
.clause-title{font-weight:650;line-height:1.5;margin:0 0 .5rem}
.jlt-clause.warn{border-left-color:#b79b65;background:#faf7ef;padding:1rem;border-radius:0 .4rem .4rem 0}
.jlt-table-wrap{max-width:100%;overflow-x:auto;margin:1.2rem 0;border:1px solid var(--line);border-radius:.5rem}
table{width:100%;border-collapse:collapse;text-align:left;font-size:.85rem;line-height:1.6}
th,td{padding:.8rem .9rem;border-bottom:1px solid var(--line);vertical-align:top;min-width:7rem}
th{background:#edf5f0;font-weight:650}
tr:last-child td{border-bottom:0}
footer{border-top:1px solid #cbded5;padding-block:1.75rem 2.5rem;color:var(--muted);font-size:.8rem}
footer p{margin:0 0 .4rem}
.footer-links{display:flex;gap:1rem;flex-wrap:wrap;margin-top:.8rem}
@media(min-width:1000px){.contents{position:sticky;top:1.5rem;max-height:calc(100vh - 3rem);overflow-y:auto;scrollbar-width:thin}}
@media(max-width:760px){.shell{width:calc(100% - 2rem)}.masthead{padding-block:1.2rem}.masthead-label{font-size:.65rem}.hero{padding-block:2.5rem 1.75rem}.layout{grid-template-columns:minmax(0,1fr);gap:1.25rem}.contents{padding:1.25rem}.contents ol{columns:2;column-gap:1.5rem}.contents li{break-inside:avoid}.contents a{font-size:.77rem}.term-section{border-radius:.8rem}summary{padding:1.2rem;gap:.75rem}.term-content{padding:1.2rem;font-size:.93rem}}
@media(max-width:430px){.contents ol{columns:1}.masthead-label{max-width:7rem;text-align:right}summary h2{font-size:1rem}.metadata{gap:.4rem}.metadata li{font-size:.75rem;padding:.25rem .7rem}button{flex-grow:1}.tools{gap:.5rem}th,td{padding:.7rem;min-width:6rem}}
@media print{
@page{margin:16mm}
:root{--ink:#111;--muted:#333;--line:#ccc;--teal:#111}
html,body{background:white!important;font-size:10pt;line-height:1.5}
.shell{width:100%;max-width:none}
.skip-link,.tools,.status,.contents,.masthead-label,.footer-links,.terms-heading{display:none!important}
.masthead{padding:0 0 8pt}.wordmark{font-size:13pt}.hero{padding:16pt 0;max-width:none}
h1{font-size:25pt;max-width:none;margin-bottom:10pt}.hero-intro{font-size:10pt}.metadata li{background:none;border:0;padding:0;font-size:9pt}.metadata{gap:14pt}
.layout{display:block;padding:0}.term-section{border:0;border-radius:0;margin:0 0 15pt;overflow:visible;box-shadow:none!important;break-inside:auto}
/* Reveal closed native disclosures too; beforeprint also opens them for older engines. */
details::details-content{display:block!important;content-visibility:visible!important;height:auto!important}
details>:not(summary){display:block!important;content-visibility:visible!important}
summary,details[open]>summary{padding:8pt 0;border-bottom:1px solid #ccc;cursor:default;break-after:avoid}
summary::after{display:none}.section-number{background:none;padding:0;flex-basis:18pt;width:18pt;height:auto;font-size:10pt}summary h2{font-size:12pt}
.term-content{padding:10pt 0 0;font-size:10pt;overflow:visible}.jlt-clause{break-inside:auto}.jlt-clause.warn{background:none;padding:5pt 8pt;border-left-color:#888}.clause-title{break-after:avoid}
.jlt-table-wrap{overflow:visible;border-radius:0;max-width:none}table{font-size:9pt;table-layout:fixed;width:100%}thead{display:table-header-group}tr{break-inside:avoid}th,td{min-width:0;padding:6pt;overflow-wrap:anywhere}
a{color:inherit;text-decoration:underline}footer{margin-top:15pt;padding:10pt 0;font-size:8pt}
}
`;

const SCRIPT = `(() => {
  "use strict";
  const canonical = "https://portal.thejltgroup.co.uk/bookingterms";
  const sections = Array.from(document.querySelectorAll(".term-section"));
  const tools = document.getElementById("terms-tools");
  const status = document.getElementById("terms-status");
  const validHash = /^#jlt-sec-(?:[1-9]|1[0-9]|2[0-2])$/;
  const openHash = hash => {
    if (!validHash.test(hash)) return;
    const section = document.getElementById(hash.slice(1));
    if (section && sections.includes(section)) section.open = true;
  };
  openHash(window.location.hash);
  window.addEventListener("hashchange", () => openHash(window.location.hash));
  document.getElementById("terms-contents").addEventListener("click", event => {
    const link = event.target.closest("a");
    if (link) openHash(link.getAttribute("href"));
  });
  document.getElementById("expand-all").addEventListener("click", () => {
    sections.forEach(section => { section.open = true; });
    status.textContent = "All 22 sections expanded.";
  });
  document.getElementById("collapse-all").addEventListener("click", () => {
    sections.forEach(section => { section.open = false; });
    status.textContent = "All sections collapsed. Select a heading to read it.";
  });
  document.getElementById("print-terms").addEventListener("click", () => window.print());
  document.getElementById("copy-link").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(canonical);
      status.textContent = "Booking terms link copied.";
    } catch {
      status.textContent = "Copy unavailable. Select and copy the Booking terms link in the footer: " + canonical;
    }
  });
  let printState = null;
  window.addEventListener("beforeprint", () => {
    if (printState === null) printState = sections.map(section => section.open);
    sections.forEach(section => { section.open = true; });
  });
  window.addEventListener("afterprint", () => {
    if (printState !== null) sections.forEach((section, index) => { section.open = printState[index]; });
    printState = null;
  });
  tools.hidden = false;
})();`;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });
}

const sha256 = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("base64");

const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "object-src 'none'",
  `script-src 'sha256-${sha256(SCRIPT)}'`,
  "script-src-attr 'none'",
  `style-src 'sha256-${sha256(STYLE)}'`,
  "style-src-attr 'none'",
  "img-src 'none'",
  "font-src 'none'",
  "connect-src 'none'",
].join("; ");

const HTML = `<!DOCTYPE html>
<html lang="en-GB">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(TITLE)}</title>
  <meta name="description" content="${escapeHtml(DESCRIPTION)}">
  <meta name="robots" content="noindex,follow">
  <link rel="canonical" href="${BOOKING_TERMS_CANONICAL_URL}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="The JLT Group">
  <meta property="og:title" content="${escapeHtml(TITLE)}">
  <meta property="og:description" content="${escapeHtml(DESCRIPTION)}">
  <meta property="og:url" content="${BOOKING_TERMS_CANONICAL_URL}">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:title" content="${escapeHtml(TITLE)}">
  <meta name="twitter:description" content="${escapeHtml(DESCRIPTION)}">
  <style>${STYLE}</style>
</head>
<body>
  <a class="skip-link" href="#booking-terms">Skip to booking terms</a>
  <header class="masthead shell">
    <div class="wordmark">THE JLT GROUP</div>
    <span class="masthead-label">Customer booking terms</span>
  </header>
  <main class="shell" id="booking-terms" tabindex="-1">
    <div class="hero">
      <p class="eyebrow">Before you travel</p>
      <h1>Booking Terms<br>&amp; Conditions</h1>
      <p class="hero-intro">Your booking terms, in one place. Read all 22 sections below or use the contents to go straight to a section.</p>
      <ul class="metadata" aria-label="Document information">
        <li>Last updated: ${BOOKING_TERMS_LAST_UPDATED}</li>
        <li>PTS No. ${BOOKING_TERMS_PTS_NUMBER}</li>
        <li>ATOL No. ${BOOKING_TERMS_ATOL_NUMBER}</li>
      </ul>
    </div>
    <div class="tools" id="terms-tools" role="group" aria-label="Document actions" hidden>
      <button type="button" id="expand-all">Expand all</button>
      <button type="button" id="collapse-all">Collapse all</button>
      <button type="button" id="print-terms" class="primary">Print / Save PDF</button>
      <button type="button" id="copy-link">Copy link</button>
    </div>
    <p class="status" id="terms-status" role="status" aria-live="polite" aria-atomic="true"></p>
    <div class="layout">
      <nav class="contents" id="terms-contents" aria-labelledby="contents-heading">
        <h2 id="contents-heading">Contents</h2>
        <p class="contents-intro">22 sections · Select to jump</p>
        <ol>
${BOOKING_TERMS_SECTIONS.map(section => `          <li><a href="#jlt-sec-${section.number}"><span class="nav-number">${section.number}.</span><span>${escapeHtml(section.title)}</span></a></li>`).join("\n")}
        </ol>
      </nav>
      <div class="terms" aria-label="Booking terms sections">
        <p class="terms-heading">${escapeHtml(BOOKING_TERMS_COMPANY)} · ${BOOKING_TERMS_LAST_UPDATED}</p>
${BOOKING_TERMS_SECTIONS.map(
  section => `        <details class="term-section" id="jlt-sec-${section.number}" open>
          <summary><span class="section-number" aria-hidden="true">${section.number}</span><h2><span class="section-title">${escapeHtml(section.title)}</span></h2></summary>
          <div class="term-content">${section.html}</div>
        </details>`
).join("\n")}
      </div>
    </div>
  </main>
  <footer class="shell">
    <p>${escapeHtml(BOOKING_TERMS_COMPANY)}</p>
    <p>Last updated: ${BOOKING_TERMS_LAST_UPDATED} · PTS No. ${BOOKING_TERMS_PTS_NUMBER} · ATOL No. ${BOOKING_TERMS_ATOL_NUMBER}</p>
    <div class="footer-links">
      <a href="${BOOKING_TERMS_CANONICAL_URL}">Booking terms link</a>
      <a href="${BOOKING_TERMS_SOURCE_URL}">Source terms</a>
      <a href="mailto:support@thejltgroup.co.uk">Contact support</a>
    </div>
  </footer>
  <script>${SCRIPT}</script>
</body>
</html>`;

const setPublicTermsHeaders: RequestHandler = (_request, response, next) => {
  response.set({
    "Cache-Control": "no-cache",
    "X-Robots-Tag": "noindex, follow",
    "Content-Security-Policy": CONTENT_SECURITY_POLICY,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy":
      "camera=(), microphone=(), geolocation=(), payment=(), clipboard-write=(self)",
  });
  next();
};

/**
 * Public read-only routes: no auth, database, provider, cookie or request-derived HTML.
 * Express automatically provides HEAD for these GET routes. Register before auth/SPA.
 */
export function registerPublicBookingTermsRoutes(app: Express): void {
  app.get("/bookingterms", setPublicTermsHeaders, (_request, response) => {
    response.type("html").send(HTML);
  });
  app.get("/booking-terms", setPublicTermsHeaders, (_request, response) => {
    // A fixed local destination deliberately discards all alias query parameters.
    response.redirect(308, "/bookingterms");
  });
}
