// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  campaigns: [] as any[], templates: [] as any[], workflows: [] as any[], workflow: undefined as any,
  branding: undefined as any, calls: [] as { name: string; input: any }[], callbacks: {} as Record<string, any>,
  refetch: vi.fn(), network: vi.fn(() => { throw new Error("Network is forbidden in HTML UI tests"); }),
}));
// Only the external RPC boundary is mocked: all dialogs, editors (including
// TipTap), tabs, preview iframe and branding shell are the real components.
vi.mock("@/lib/trpc", () => {
  const query = (data: () => any) => ({ useQuery: () => ({ data: data(), refetch: state.refetch, isLoading: false }) });
  const mutation = (name: string) => ({ useMutation: (options: any) => {
    state.callbacks[name] = options;
    return { mutate: (input: any) => state.calls.push({ name, input }),
      mutateAsync: (input: any) => { state.calls.push({ name, input }); throw new Error("No uploads in HTML UI tests"); }, isPending: false };
  } });
  return { trpc: {
    useUtils: () => ({ crm: { campaigns: { recipients: { invalidate: state.refetch }, stats: { invalidate: state.refetch } } } }),
    crm: {
      campaigns: {
        list: query(() => state.campaigns), recipients: query(() => []), stats: query(() => undefined),
        create: mutation("campaignCreate"), update: mutation("campaignUpdate"), send: mutation("send"),
        resendOne: mutation("resendOne"), resendUnopenedAll: mutation("resendUnopenedAll"),
      },
      emailTemplates: { list: query(() => state.templates), create: mutation("templateCreate"), update: mutation("templateUpdate"), delete: mutation("templateDelete") },
      dripWorkflows: { list: query(() => state.workflows), get: query(() => state.workflow),
        create: mutation("workflowCreate"), delete: mutation("workflowDelete"), saveSteps: mutation("saveSteps"), toggle: mutation("workflowToggle") },
      agentCrm: { listTags: query(() => []) },
      emailBranding: { get: query(() => state.branding), save: mutation("brandingSave"), update: mutation("brandingUpdate"), uploadImage: mutation("uploadImage") },
    },
  } };
});

import EmailMarketing from "./EmailMarketing";
import { MarketingEmailBodyEditor, MarketingEmailPreviewFrame } from "@/components/MarketingEmailBodyEditor";

const html = '<table role="presentation" cellpadding="0" style="width:100%;background:#abc"><tr><td style="padding:18px">Hello {{first_name}} &amp; {{email}}</td></tr></table>\n<!-- keep source -->';
let root: Root, container: HTMLDivElement;
const change = vi.fn();
const save = vi.fn();
function Harness({ initial = "" }: { initial?: string }) {
  const [bodyHtml, setBodyHtml] = React.useState(initial);
  return React.createElement(React.Fragment, null,
    React.createElement(MarketingEmailBodyEditor, {
      value: bodyHtml,
      onChange: (value: string) => { change(value); setBodyHtml(value); },
      renderPreview: (value: string) => React.createElement(MarketingEmailPreviewFrame, { bodyHtml: value }),
      showProspectLinks: true,
    }),
    React.createElement("button", { onClick: () => save(bodyHtml) }, "Save"));
}
async function mount(node = React.createElement(EmailMarketing)) {
  await act(async () => { root.render(node); await new Promise(resolve => setTimeout(resolve, 20)); });
}
function button(label: string, within: ParentNode = document.body) {
  const found = Array.from(within.querySelectorAll<HTMLButtonElement>("button")).find(node => node.textContent?.trim() === label);
  expect(found, `button ${label}`).toBeTruthy();
  return found!;
}
async function press(node: HTMLElement) {
  await act(async () => { node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 })); node.click(); });
}
async function click(label: string, within?: ParentNode) { await press(button(label, within)); }
const modes = () => document.querySelector('[role="group"][aria-label="Email body mode"]')!;
async function mode(label: string) { await click(label, modes()); }
function rawInput() { return document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Email body HTML"]'); }
async function input(node: HTMLTextAreaElement | HTMLInputElement, value: string) {
  await act(async () => {
    const prototype = node.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
function draft(bodyHtml = html) { return { id: 7, name: "Raw campaign", subject: "HTML news", bodyHtml, audienceType: "prospect", status: "draft", segmentFilters: null }; }
async function editCampaign() { await press(container.querySelector<HTMLButtonElement>('[aria-label="Campaign Raw campaign"] button[title="Edit"]')!); }
async function templateCardEdit() {
  const card = Array.from(container.querySelectorAll('[data-slot="card"]')).find(node => node.textContent?.includes("Raw template"));
  expect(card).toBeTruthy();
  await click("Edit", card!);
}
async function selectOption(index: number, text: string) {
  await press(dialog().querySelectorAll<HTMLButtonElement>('[role="combobox"]')[index]);
  const option = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(node => node.textContent === text);
  expect(option).toBeTruthy();
  await act(async () => { option!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
}
function frame() { return document.querySelector<HTMLIFrameElement>('iframe[title="Email body preview"]')!; }
function parsedFrame() { return new DOMParser().parseFromString(frame().getAttribute("srcdoc")!, "text/html"); }

beforeEach(() => {
  vi.clearAllMocks();
  state.campaigns = []; state.templates = []; state.workflows = []; state.workflow = undefined; state.branding = undefined;
  state.calls = []; state.callbacks = {};
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", state.network);
  vi.stubGlobal("XMLHttpRequest", class { constructor() { state.network(); } });
  vi.stubGlobal("WebSocket", class { constructor() { state.network(); } });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ measureText: () => ({ width: 0 }) } as any);
  vi.spyOn(window, "confirm").mockReturnValue(false);
  container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); container.remove();
  expect(state.network).not.toHaveBeenCalled();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

describe("raw email body modes (real mounted TipTap)", () => {
  it("keeps the original visual editor default and prospect tools", async () => {
    await mount(React.createElement(Harness, { initial: "<p>Hello</p>" }));
    expect(button("Edit", modes()).getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector(".ProseMirror")?.textContent).toBe("Hello");
    expect(container.querySelector('[aria-label="Bold"]')).toBeTruthy();
    expect(rawInput()).toBeNull();
    await mode("Preview"); expect(frame()).toBeTruthy();
    await mode("Edit"); expect(container.querySelector(".ProseMirror")?.textContent).toBe("Hello");
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    await click("Save"); expect(save).toHaveBeenCalledWith("<p>Hello</p>");
    expect(change).not.toHaveBeenCalled(); expect(state.calls).toEqual([]);
  });

  it("reopens a real generated CTA in the original visual editor without conversion", async () => {
    await mount(React.createElement(Harness, { initial: "<p>Hello</p>" }));
    const tiptap = (container.querySelector(".ProseMirror") as any).editor;
    await act(async () => { tiptap.commands.insertContent({ type: "buttonBlock", attrs: { href: "https://example.test/read", bgColor: "#02E6D2", textColor: "#414141", label: "Read more" } }); });
    const generated = tiptap.getHTML();
    expect(generated).toContain('data-button-block="true"');
    change.mockClear();
    await mount(React.createElement(Harness, { initial: generated, key: "reopened-cta" }));
    expect(rawInput(), generated).toBeNull();
    expect(container.querySelector(".ProseMirror")?.textContent).toContain("Read more");
    await mode("Preview"); await mode("Edit");
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    await click("Save"); expect(save).toHaveBeenCalledWith(generated);
    expect(change).not.toHaveBeenCalled(); expect(state.calls).toEqual([]);
  });

  it("edits and saves exact table/CSS/merge-tag source without mounting TipTap in HTML/Preview", async () => {
    await mount(React.createElement(Harness)); await mode("HTML");
    await input(rawInput()!, html);
    expect(container.querySelector(".ProseMirror")).toBeNull();
    expect(container.textContent).toContain("Paste email body HTML. Portal branding and delivery settings stay unchanged. Use inline CSS for email clients.");
    await mode("Preview"); expect(parsedFrame().querySelector("td")?.textContent).toContain("{{first_name}}");
    expect(container.querySelector(".ProseMirror")).toBeNull();
    await mode("HTML"); expect(rawInput()!.value).toBe(html);
    await mode("Preview"); await click("Save");
    expect(save).toHaveBeenCalledWith(html); expect(change).toHaveBeenCalledTimes(1); expect(state.calls).toEqual([]);
  });

  it("requires explicit conversion and cancellation keeps the source and editor unmounted", async () => {
    await mount(React.createElement(Harness, { initial: html }));
    expect(rawInput()!.value).toBe(html);
    await mode("Edit");
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("may remove or change tables, inline CSS");
    expect(container.querySelector(".ProseMirror")).toBeNull();
    await click("Keep HTML"); expect(rawInput()!.value).toBe(html);
    await mode("Preview"); await mode("Edit");
    expect(container.querySelector(".ProseMirror")).toBeNull();
    await click("Keep HTML"); await mode("HTML");
    await click("Save"); expect(save).toHaveBeenCalledWith(html);
    expect(change).not.toHaveBeenCalled(); expect(state.calls).toEqual([]);
  });

  it("mounts TipTap only after conversion approval, then retains ordinary visual formatting", async () => {
    await mount(React.createElement(Harness, { initial: html })); await mode("Edit"); await click("Convert to Edit");
    const editor = container.querySelector<HTMLElement>(".ProseMirror")!;
    expect(editor).toBeTruthy(); expect(rawInput()).toBeNull();
    expect(editor.querySelector("table")).toBeNull();
    await act(async () => {
      // Use the actual editor attached by TipTap to its DOM. Happy DOM does not
      // implement ProseMirror's native selectionchange integration completely.
      const tiptap = (editor as any).editor;
      expect(tiptap).toBeTruthy();
      tiptap.commands.selectAll();
    });
    await press(container.querySelector<HTMLButtonElement>('[aria-label="Bold"]')!);
    expect(change).toHaveBeenCalled();
    await mode("HTML"); expect(rawInput()!.value).toContain("<strong>");
    await click("Save"); expect(save).toHaveBeenCalledWith(rawInput()!.value);
    expect(state.calls).toEqual([]);
  });

  it.each([
    '<!doctype html><html><head><style>td{padding:12px}</style></head><body><p>Document</p></body></html>',
    '<div class="layout"><p style="padding:20px;background:#abc">Custom</p></div>',
    '<p style="line-height:1.7;margin:20px">Custom spacing</p>',
    '<p class="custom-email-layout">Custom class {{first_name}}</p>',
    '<p data-tracking="custom" align="center">Custom attributes</p>',
    '<img src="https://example.test/photo" style="width:240px;padding:12px;border:4px solid red">',
    '<div data-button-block="true" class="custom-email-layout" style="padding:20px;background:#abc"><a href="https://example.test">CTA</a><img src="https://example.test/photo" style="width:240px;padding:12px;border:4px solid red"></div>',
    '<div data-button-block="true" data-button-label="Read" data-button-href="https://example.test" data-button-bg="#02E6D2" data-button-text-color="#414141" style="text-align:center;margin:16px 0;"><a href="https://example.test" style="display:inline-block;padding:12px 28px;background:#02E6D2;color:#414141;font-weight:600;border-radius:6px;text-decoration:none;font-family:Poppins,Arial,sans-serif;"><span class="custom">Read</span></a></div>',
  ])("reopens unsupported HTML in source mode without parsing or changing it: %s", async initial => {
    await mount(React.createElement(Harness, { initial })); expect(rawInput()!.value).toBe(initial);
    expect(container.querySelector(".ProseMirror")).toBeNull();
    await mode("Preview"); await mode("Edit"); await click("Keep HTML"); await mode("HTML"); await click("Save");
    expect(save).toHaveBeenCalledWith(initial); expect(change).not.toHaveBeenCalled();
  });

  it("requires conversion even for simple source entered in HTML mode", async () => {
    await mount(React.createElement(Harness)); await mode("HTML"); await input(rawInput()!, "<p>Exact source</p>");
    await mode("Edit"); expect(document.querySelector('[role="alertdialog"]')).toBeTruthy();
    await click("Keep HTML"); expect(rawInput()!.value).toBe("<p>Exact source</p>");
  });
});

describe("preview containment", () => {
  it("uses an opaque sandbox, first CSP, inert body, and no-referrer HTTPS images", async () => {
    await mount(React.createElement(Harness, { initial: html + '<img src="https://example.test/image.png">' }));
    await mode("Preview");
    expect(frame().getAttribute("sandbox")).toBe("");
    expect(frame().getAttribute("referrerpolicy")).toBe("no-referrer");
    const doc = parsedFrame();
    expect(doc.head.firstElementChild?.getAttribute("http-equiv")).toBe("Content-Security-Policy");
    const csp = doc.head.firstElementChild?.getAttribute("content");
    for (const directive of ["default-src 'none'", "script-src 'none'", "connect-src 'none'", "form-action 'none'", "object-src 'none'", "frame-src 'none'", "base-uri 'none'", "navigate-to 'none'", "img-src https:"]) expect(csp).toContain(directive);
    expect(doc.querySelector("body > div")?.hasAttribute("inert")).toBe(true);
    expect(doc.querySelector("img")?.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(container.querySelector("table")).toBeNull(); expect(container.querySelector("img")).toBeNull();
    expect(change).not.toHaveBeenCalled(); expect(state.calls).toEqual([]);
  });

  it("neutralizes active markup only in the preview and cannot leak styles or overwrite CSP", async () => {
    const source = '<!doctype html><html><head><meta http-equiv="refresh" content="0;url=https://example.test"><meta http-equiv="Content-Security-Policy" content="default-src *"><base href="https://example.test"><link rel="stylesheet" href="https://example.test/style.css"><style>body{background:red} .portal-page{display:none}</style></head><body><script>window.parent.compromised=true</script><iframe src="https://example.test"></iframe><object data="https://example.test"></object><embed src="https://example.test"><form action="https://example.test"><input name="secret"><button>Send</button></form><a href="javascript:alert(1)" target="_top" onclick="alert(1)">Read</a><img src="https://example.test/photo" onerror="alert(1)"><svg onload="alert(1)"><a href="https://example.test">SVG</a></svg><p>Safe text</p></body></html>';
    const hostileSource = source + '<noscript><meta http-equiv="refresh" content="0;url=https://example.test"></noscript>';
    await mount(React.createElement(Harness, { initial: hostileSource })); await mode("Preview");
    const doc = parsedFrame();
    expect(doc.querySelector("script,noscript,iframe,object,embed,form,input,button,base,link,svg")).toBeNull();
    expect(doc.querySelector('meta[http-equiv="refresh"]')).toBeNull();
    expect(doc.querySelectorAll('meta[http-equiv="Content-Security-Policy"]')).toHaveLength(1);
    expect(doc.querySelector("a")?.hasAttribute("href")).toBe(false);
    expect(doc.querySelector("a")?.hasAttribute("target")).toBe(false);
    expect(doc.querySelector("[onclick],[onerror]")).toBeNull();
    expect(doc.querySelector("style")?.textContent).toBeTruthy();
    expect(container.querySelector("style,script,form,p")).toBeNull();
    expect((window as any).compromised).toBeUndefined();
    await mode("HTML"); expect(rawInput()!.value).toBe(hostileSource); await click("Save"); expect(save).toHaveBeenCalledWith(hostileSource);
    expect(change).not.toHaveBeenCalled(); expect(state.calls).toEqual([]);
  });
});

describe("real campaign, template and workflow integration", () => {
  it("saves a new campaign raw source unchanged only with Save Campaign", async () => {
    await mount(); await click("New Campaign");
    expect(document.querySelector(".ProseMirror")).toBeTruthy();
    await input(dialog().querySelector('input[placeholder="e.g. April Newsletter"]')!, "Raw campaign");
    await input(dialog().querySelector('input[placeholder="Your email subject…"]')!, "HTML news");
    await mode("HTML"); await input(rawInput()!, html); await mode("Preview"); await mode("HTML");
    expect(rawInput()!.value).toBe(html); expect(state.calls).toEqual([]);
    await click("Save Campaign"); expect(state.calls).toHaveLength(1);
    expect(state.calls[0]).toMatchObject({ name: "campaignCreate", input: { bodyHtml: html, name: "Raw campaign", subject: "HTML news" } });
  });

  it("reopens and saves an existing HTML campaign exactly, retaining approximate branding", async () => {
    state.campaigns = [draft()]; state.branding = { companyName: "Portal brand", headerBgColor: "#123456" };
    await mount(); await editCampaign(); expect(rawInput()!.value).toBe(html);
    await mode("Preview"); expect(dialog().textContent).toContain("approximate rendering");
    expect(dialog().textContent).toContain("Portal brand"); expect(dialog().textContent).toContain("This email was sent from the JLT Group Booking Portal.");
    expect(dialog().querySelector(".ProseMirror,table,style")).toBeNull();
    await mode("HTML"); expect(rawInput()!.value).toBe(html); expect(state.calls).toEqual([]);
    await click("Save Campaign"); expect(state.calls[0]).toMatchObject({ name: "campaignUpdate", input: { id: 7, bodyHtml: html } });
    await act(async () => state.callbacks.campaignUpdate.onSuccess());
    await editCampaign(); expect(rawInput()!.value).toBe(html); expect(state.calls).toHaveLength(1);
  });

  it("loads a complex template into an open visual campaign without mounting it in TipTap", async () => {
    state.templates = [{ id: 9, name: "Raw template", subject: "From template", audienceType: "prospect", bodyHtml: html }];
    await mount(); await click("New Campaign"); expect(document.querySelector(".ProseMirror")).toBeTruthy();
    await selectOption(1, "Raw template"); expect(rawInput()!.value).toBe(html);
    expect(document.querySelector(".ProseMirror")).toBeNull();
    await mode("Edit"); await click("Keep HTML"); await mode("Preview"); await mode("HTML");
    expect(rawInput()!.value).toBe(html); expect(state.calls).toEqual([]);
    await input(dialog().querySelector('input[placeholder="e.g. April Newsletter"]')!, "Raw campaign");
    await click("Save Campaign"); expect(state.calls[0]).toMatchObject({ name: "campaignCreate", input: { templateId: 9, subject: "From template", bodyHtml: html } });
  });

  it("loads and saves a custom marked CTA without silently reducing its HTML", async () => {
    const custom = '<div data-button-block="true" class="custom-email-layout" style="padding:20px;background:#abc"><a href="https://example.test">CTA</a><img src="https://example.test/photo" style="width:240px;padding:12px;border:4px solid red"></div>';
    state.templates = [{ id: 9, name: "Custom CTA", subject: "Custom button", audienceType: "prospect", bodyHtml: custom }];
    await mount(); await click("New Campaign");
    await selectOption(1, "Custom CTA"); expect(rawInput()!.value).toBe(custom);
    expect(document.querySelector(".ProseMirror")).toBeNull();
    await mode("Preview"); await mode("Edit"); await click("Keep HTML"); await mode("HTML");
    expect(rawInput()!.value).toBe(custom); expect(state.calls).toEqual([]);
    await input(dialog().querySelector('input[placeholder="e.g. April Newsletter"]')!, "Custom CTA campaign");
    await click("Save Campaign");
    expect(state.calls[0]).toMatchObject({ name: "campaignCreate", input: { templateId: 9, bodyHtml: custom } });
  });

  it("creates a template with the same HTML/Preview controls and explicit save", async () => {
    await mount(); await click("Templates"); await click("New Template");
    await input(dialog().querySelector('input[placeholder="e.g. Welcome Email"]')!, "Raw template");
    await input(dialog().querySelector('input[placeholder="Your email subject…"]')!, "Template subject");
    await mode("HTML"); await input(rawInput()!, html); await mode("Preview"); await mode("HTML");
    expect(rawInput()!.value).toBe(html); expect(state.calls).toEqual([]);
    await click("Save Template"); expect(state.calls).toHaveLength(1);
    expect(state.calls[0]).toMatchObject({ name: "templateCreate", input: { bodyHtml: html } });
  });

  it("updates and reopens HTML templates with exact source preserved", async () => {
    state.templates = [{ id: 9, name: "Raw template", subject: "Template subject", audienceType: "prospect", bodyHtml: html }];
    await mount(); await click("Templates"); await templateCardEdit(); expect(rawInput()!.value).toBe(html);
    const edited = html + '\n<p style="padding:12px">Edited {{full_name}}</p>';
    await input(rawInput()!, edited); await mode("Preview"); await mode("HTML"); await mode("Edit"); await click("Keep HTML");
    expect(rawInput()!.value).toBe(edited); expect(state.calls).toEqual([]);
    await click("Save Template"); expect(state.calls[0]).toMatchObject({ name: "templateUpdate", input: { id: 9, bodyHtml: edited } });
    state.templates[0].bodyHtml = edited;
    await act(async () => state.callbacks.templateUpdate.onSuccess());
    await templateCardEdit(); expect(rawInput()!.value).toBe(edited); expect(state.calls).toHaveLength(1);
  });

  it("edits workflow HTML locally until Save Step then saves exactly with Save All Steps", async () => {
    state.workflows = [{ id: 3, name: "Raw workflow", audienceType: "prospect", isActive: false }];
    state.workflow = { ...state.workflows[0], enrollmentCount: 0, steps: [{ stepOrder: 1, delayDays: 0, subject: "Welcome", bodyHtml: html }] };
    await mount(); await click("Drip Workflows");
    const workflowCard = Array.from(container.querySelectorAll<HTMLElement>('[data-slot="card"]')).find(node => node.textContent?.includes("Raw workflow"))!;
    await press(workflowCard);
    await press(container.querySelector<HTMLButtonElement>('button:has(.lucide-pencil)')!);
    expect(rawInput()!.value).toBe(html);
    const edited = html + '\n<p style="padding:8px">Workflow {{first_name}}</p>';
    await input(rawInput()!, edited); await mode("Preview"); await mode("HTML"); await mode("Edit"); await click("Keep HTML");
    expect(rawInput()!.value).toBe(edited); expect(state.calls).toEqual([]);
    await click("Save Step"); expect(rawInput()).toBeNull(); expect(state.calls).toEqual([]);
    await press(container.querySelector<HTMLButtonElement>('button:has(.lucide-pencil)')!);
    expect(rawInput()!.value).toBe(edited); await click("Save Step"); await click("Save All Steps");
    expect(state.calls).toEqual([{ name: "saveSteps", input: { workflowId: 3, steps: [{ stepOrder: 1, delayDays: 0, subject: "Welcome", bodyHtml: edited }] } }]);
  });

  it("isolates the existing campaign-card preview without any edit/save/send mutation", async () => {
    state.campaigns = [draft('<style>.portal-page{display:none}</style>' + html)];
    await mount(); await press(container.querySelector<HTMLButtonElement>('button[title="Preview"]')!);
    expect(frame().getAttribute("sandbox")).toBe("");
    expect(dialog().querySelector("table,style,.ProseMirror")).toBeNull();
    expect(parsedFrame().querySelector("table")).toBeTruthy(); expect(state.calls).toEqual([]);
  });
});
