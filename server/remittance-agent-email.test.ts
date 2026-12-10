// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderRemittanceAgentEmail } from "./remittance-agent-email";

const REMITTANCES_URL = "https://portal.thejltgroup.co.uk/commissions?tab=remittances&returnTo=%2Fcommissions%3Ftab%3Dremittances";
const REMINDER = "Please note: your remittance may not exactly match the figures shown in Orbit. Orbit is a guide; PTS is the source of truth for exact booking costs.";
const BOOKING_LIST = "• O'Connor & Sons (Orbit reference ORBIT-44) — £80.00\n• Second <client> (Orbit reference not recorded) — £40.00";
const INITIAL_CONTENT = `Your commission remittance for Synthetic week has been processed.\n\nTotal: £120.00\n\n${BOOKING_LIST}\n\nThis will be included in your next payment run.`;
const PAYMENT_CONTENT = `Your commission payment for Synthetic week has been processed and is on its way to your account.\n\nTotal: £120.00\n\n${BOOKING_LIST}\n\nOnce the money has arrived, please open My Commissions in the Portal and select “Confirm payment received” for each booking. Please contact memberships@thejltgroup.co.uk if you have any questions.`;
const variants = [
  { kind: "initial remittance", content: INITIAL_CONTENT },
  { kind: "payment run", content: PAYMENT_CONTENT },
];

function parseEmail(html: string) {
  const container = document.createElement("div");
  container.innerHTML = html;
  return container;
}
function expectedBody(content: string) {
  return content.replace(/memberships@thejltgroup\.co\.uk/gi, "commissions@thejltgroup.co.uk")
    .replace(/^Total: (?=£)/m, "Your total: ");
}
function bodyWithNewlines(container: HTMLElement) {
  const body = container.querySelectorAll("p")[1].cloneNode(true) as HTMLElement;
  body.querySelectorAll("br").forEach(br => br.replaceWith("\n"));
  return body.textContent;
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Network prohibited"); }));
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe.each(variants)("approved $kind email presentation", ({ content }) => {
  it("renders a genuine accessible remittances anchor in an inline-styled presentation table", () => {
    const html = renderRemittanceAgentEmail("Existing Agent", content);
    expect(html).toContain('href="https://portal.thejltgroup.co.uk/commissions?tab=remittances&amp;returnTo=%2Fcommissions%3Ftab%3Dremittances"');
    const container = parseEmail(html);
    const button = container.querySelector<HTMLAnchorElement>(`a[href="${REMITTANCES_URL}"]`)!;
    expect(button).not.toBeNull();
    expect(button.tagName).toBe("A");
    expect(button.textContent).toBe("View my remittances");
    expect(button.getAttribute("href")).toBe(REMITTANCES_URL);
    expect(button.getAttribute("aria-hidden")).toBeNull();
    expect(button.style.display).toBe("inline-block");
    expect(button.style.padding).toBe("12px 20px");
    expect(button.style.textDecoration).toBe("none");
    const table = button.closest("table")!;
    expect(table.getAttribute("role")).toBe("presentation");
    expect(table.getAttribute("cellpadding")).toBe("0");
    expect(table.getAttribute("cellspacing")).toBe("0");
    expect(button.closest("td")!.getAttribute("bgcolor")).toBe("#02E6D2");
    expect(container.querySelector("style, link, script, form")).toBeNull();
    expect(container.textContent).not.toContain("<a");
  });

  it("uses only the fixed public remittances URL with no credentials or recipient identifiers", () => {
    const name = "Agent agentId=47 email=private@example.invalid token=secret";
    const container = parseEmail(renderRemittanceAgentEmail(name, content));
    const anchors = [...container.querySelectorAll<HTMLAnchorElement>("a")];
    expect(anchors.map(anchor => anchor.getAttribute("href"))).toEqual([
      REMITTANCES_URL, "mailto:commissions@thejltgroup.co.uk",
    ]);
    const url = new URL(anchors[0].getAttribute("href")!);
    expect(url.protocol).toBe("https:");
    expect(url.hostname).toBe("portal.thejltgroup.co.uk");
    expect(url.pathname).toBe("/commissions");
    expect([...url.searchParams.entries()]).toEqual([
      ["tab", "remittances"], ["returnTo", "/commissions?tab=remittances"],
    ]);
    expect(url.username).toBe("");
    expect(url.password).toBe("");
    expect(url.hash).toBe("");
  });

  it("includes the exact approved Orbit/PTS reminder, commissions contact and JLT signoff", () => {
    const container = parseEmail(renderRemittanceAgentEmail("Existing Agent", content));
    const paragraphs = [...container.querySelectorAll("p")].map(p => p.textContent);
    expect(paragraphs[0]).toBe("Hi Existing Agent,");
    expect(paragraphs).toContain(REMINDER);
    expect(paragraphs).toContain("If you have any questions, please contact commissions@thejltgroup.co.uk.");
    expect(paragraphs.at(-1)).toBe("The JLT Group Team");
    expect(container.querySelector('a[href="mailto:commissions@thejltgroup.co.uk"]')!.textContent)
      .toBe("commissions@thejltgroup.co.uk");
    expect(container.innerHTML).not.toMatch(/memberships@thejltgroup\.co\.uk/i);
    const directChildren = [...container.firstElementChild!.children];
    expect(directChildren.map(child => child.tagName)).toEqual(["P", "P", "TABLE", "P", "P", "P"]);
    expect(directChildren[3].textContent).toBe(REMINDER);
  });

  it("preserves the complete booking breakdown and totals without recalculation", () => {
    const container = parseEmail(renderRemittanceAgentEmail("Existing Agent", content));
    const renderedBody = bodyWithNewlines(container)!;
    expect(renderedBody).toBe(expectedBody(content));
    expect(renderedBody).toContain(BOOKING_LIST);
    expect(renderedBody).toContain("Your total: £120.00");
    expect(renderedBody.match(/£\d+\.\d{2}/g)).toEqual(["£120.00", "£80.00", "£40.00"]);
    expect(container.querySelector("client")).toBeNull();
  });
});

describe("remittance email dynamic text safety and payment semantics", () => {
  it("escapes a malicious agent name including HTML and attribute quote delimiters", () => {
    const name = `Eve <img src=x onerror="alert('name')"> & "quoted" 'name' <a href="https://evil.invalid">fake</a>`;
    const html = renderRemittanceAgentEmail(name, INITIAL_CONTENT);
    const container = parseEmail(html);
    expect(container.querySelector("p")!.textContent).toBe(`Hi ${name},`);
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(&#039;name&#039;)&quot;&gt;");
    expect(html).toContain("&amp; &quot;quoted&quot; &#039;name&#039;");
    expect(container.querySelector("img, script, iframe")).toBeNull();
    expect(container.querySelectorAll("a")).toHaveLength(2);
    expect(container.querySelector("[onerror], [onclick]")).toBeNull();
  });

  it("escapes malicious batch, booking, reference and contact content as text", () => {
    const content = `Your commission remittance for <script>alert("batch")</script> has been processed.\n\nTotal: £1.23\n\n• <img src=x onerror='alert(1)'> & Client (Orbit reference \" onclick=\"alert(2)) — £1.23\n\nContact <a href="javascript:alert('contact')">memberships@thejltgroup.co.uk</a>.`;
    const html = renderRemittanceAgentEmail("Safe name", content);
    const container = parseEmail(html);
    expect(bodyWithNewlines(container)).toBe(expectedBody(content));
    expect(container.querySelector("script, img, iframe, [onclick], [onerror]")).toBeNull();
    expect(container.querySelectorAll("a")).toHaveLength(2);
    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(html).toContain("&lt;script&gt;alert(&quot;batch&quot;)&lt;/script&gt;");
    expect(html).toContain("&lt;a href=&quot;javascript:alert(&#039;contact&#039;)&quot;&gt;commissions@thejltgroup.co.uk&lt;/a&gt;");
    expect(html).not.toMatch(/memberships@thejltgroup\.co\.uk/i);
  });

  it("replaces every legacy membership contact only in email content, including mixed case", () => {
    const content = "Please contact memberships@thejltgroup.co.uk or MEMBERSHIPS@THEJLTGROUP.CO.UK.\nOnce the money has arrived, confirm receipt.";
    const original = content;
    const container = parseEmail(renderRemittanceAgentEmail("Existing Agent", content));
    expect(bodyWithNewlines(container)).toBe("Please contact commissions@thejltgroup.co.uk or commissions@thejltgroup.co.uk.\nOnce the money has arrived, confirm receipt.");
    expect(container.innerHTML).not.toMatch(/memberships@thejltgroup\.co\.uk/i);
    expect(content).toBe(original);
  });

  it("retains initial processed and next-payment-run statements without claiming payment was sent or received", () => {
    const container = parseEmail(renderRemittanceAgentEmail("Existing Agent", INITIAL_CONTENT));
    expect(bodyWithNewlines(container)).toBe(expectedBody(INITIAL_CONTENT));
    expect(container.textContent).toContain("Your commission remittance for Synthetic week has been processed.");
    expect(container.textContent).toContain("This will be included in your next payment run.");
    expect(container.textContent).not.toMatch(/on its way|has been paid|payment (?:has been )?(?:sent|received)|confirm payment received/i);
  });

  it("retains the payment-run processed/on-its-way and confirm-receipt message without asserting money has arrived", () => {
    const container = parseEmail(renderRemittanceAgentEmail("Existing Agent", PAYMENT_CONTENT));
    expect(bodyWithNewlines(container)).toBe(expectedBody(PAYMENT_CONTENT));
    expect(container.textContent).toContain("has been processed and is on its way to your account.");
    expect(container.textContent).toContain("Once the money has arrived, please open My Commissions in the Portal and select “Confirm payment received” for each booking.");
    expect(container.textContent).toContain("Please contact commissions@thejltgroup.co.uk if you have any questions.");
    expect(container.textContent).not.toMatch(/your payment has arrived|payment has been received|payment is confirmed|This will be included in your next payment run/i);
  });

  it("renders deterministically from the existing name and content without adding financial data", () => {
    const content = "Already approved content without a total or booking list.";
    const first = renderRemittanceAgentEmail("Agent", content);
    expect(renderRemittanceAgentEmail("Agent", content)).toBe(first);
    const container = parseEmail(first);
    expect(bodyWithNewlines(container)).toBe(content);
    expect(container.textContent).not.toContain("£");
    expect(container.textContent).not.toMatch(/has been processed|next payment run|on its way|Confirm payment received/);
  });
});
