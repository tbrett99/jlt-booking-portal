// @vitest-environment happy-dom
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  profileData: null as any,
  tags: [] as Array<{
    id: number;
    category: string;
    label: string;
    slug: string;
  }>,
  mutations: vi.fn(),
  invalidate: vi.fn(),
  refetch: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("@/_core/hooks/useAuth", () => ({
  useAuth: () => ({
    user: { id: 9001, role: "agent", name: "Synthetic Agent" },
  }),
}));
vi.mock("sonner", () => ({
  toast: { success: mocks.success, error: mocks.error },
}));
vi.mock("@/lib/trpc", () => {
  const node = (path = ""): unknown =>
    new Proxy(
      {},
      {
        get: (_target, key: string) => {
          if (key === "useUtils") return () => node();
          if (key === "invalidate")
            return (...args: unknown[]) => mocks.invalidate(path, ...args);
          if (key === "useQuery")
            return () => ({
              data:
                path === "consumerSite.profile.mine"
                  ? mocks.profileData
                  : mocks.tags,
              isLoading: false,
              isFetching: false,
              error: null,
              refetch: mocks.refetch,
            });
          if (key === "useMutation")
            return function useMockMutation(options: any = {}) {
              const [isPending, setPending] = React.useState(false);
              const [error, setError] = React.useState<Error | null>(null);
              const execute = async (
                variables: unknown,
                callbacks: any = {}
              ) => {
                setPending(true);
                setError(null);
                let result: unknown;
                let failure: Error | null = null;
                try {
                  result = await mocks.mutations(path, variables);
                  // Real tRPC/TanStack mutation callbacks receive the request variables.
                  await options.onSuccess?.(
                    result,
                    variables,
                    undefined,
                    undefined
                  );
                  await callbacks.onSuccess?.(
                    result,
                    variables,
                    undefined,
                    undefined
                  );
                  return result;
                } catch (cause) {
                  failure = cause as Error;
                  setError(failure);
                  await options.onError?.(
                    cause,
                    variables,
                    undefined,
                    undefined
                  );
                  await callbacks.onError?.(
                    cause,
                    variables,
                    undefined,
                    undefined
                  );
                  throw cause;
                } finally {
                  await options.onSettled?.(
                    result,
                    failure,
                    variables,
                    undefined,
                    undefined
                  );
                  await callbacks.onSettled?.(
                    result,
                    failure,
                    variables,
                    undefined,
                    undefined
                  );
                  setPending(false);
                }
              };
              return {
                isPending,
                error,
                reset: () => setError(null),
                mutate: (variables: unknown, callbacks?: any) => {
                  void execute(variables, callbacks).catch(() => undefined);
                },
                mutateAsync: execute,
              };
            };
          return node(path ? `${path}.${key}` : key);
        },
      }
    );
  return { trpc: node() };
});

import MyPublicProfile from "./MyPublicProfile";

const SAVE = "consumerSite.profile.saveDraft";
const SUBMIT = "consumerSite.profile.submitForReview";
const PHOTO = "consumerSite.profile.uploadPhoto";
const MINE = "consumerSite.profile.mine";
const originalPhoto = "https://media.example.test/original-profile.png";
const replacementPhoto = "https://media.example.test/replacement-profile.png";
const fields = {
  displayName: "Synthetic Agent",
  businessName: "Synthetic Travel",
  biography:
    "I arrange tailor-made family adventures and special occasion holidays, with thoughtful personal service from planning through to your return home.",
  listingTown: "Chester",
  enquiryDeliveryEmail: "agent@example.test",
  websiteUrl: "https://example.test/website",
  instagramUrl: "https://example.test/instagram",
  tiktokUrl: "https://example.test/tiktok",
  facebookUrl: "https://example.test/facebook",
  linkedinUrl: "https://example.test/linkedin",
  youtubeUrl: "https://example.test/youtube",
  pinterestUrl: "https://example.test/pinterest",
};
const placeholders: Record<keyof typeof fields, string> = {
  displayName: "Your professional name",
  businessName: "Optional",
  biography:
    "For example: I create tailor-made family adventures and special occasion escapes...",
  listingTown: "e.g. Chester",
  enquiryDeliveryEmail: "you@yourbusiness.co.uk",
  websiteUrl: "https://yourwebsite.co.uk",
  instagramUrl: "https://instagram.com/...",
  tiktokUrl: "https://tiktok.com/...",
  facebookUrl: "https://facebook.com/...",
  linkedinUrl: "https://linkedin.com/...",
  youtubeUrl: "https://youtube.com/...",
  pinterestUrl: "https://pinterest.com/...",
};

function profileFixture(reviewStatus = "in_review") {
  return {
    profile: {
      id: 9101,
      userId: 9001,
      ...fields,
      reviewStatus,
      consentConfirmedAt: new Date("2026-12-01T12:00:00Z"),
      submittedAt:
        reviewStatus === "draft" ? null : new Date("2026-12-02T12:00:00Z"),
      profilePhotoUrl: originalPhoto,
      isPublished: reviewStatus === "published",
      publicSlug: "synthetic-agent",
      reviewNote: null,
    },
    selectedTagIds: [31, 32],
    history: [],
  };
}

class ControlledReader {
  static readers: ControlledReader[] = [];
  result: string | null = null;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  readAsDataURL(_file: File) {
    ControlledReader.readers.push(this);
  }
  succeed() {
    this.result = "data:image/png;base64,c3ludGhldGljLXBob3Rv";
    this.onload?.();
  }
}

let root: Root;
let container: HTMLDivElement;
function button(kind: "save" | "submit") {
  const labels =
    kind === "save"
      ? ["Save draft", "Saving…"]
      : ["Submit for review", "Submitting…"];
  const matches = [
    ...container.querySelectorAll<HTMLButtonElement>("button"),
  ].filter(item => labels.includes(item.textContent?.trim() ?? ""));
  expect(matches, `${kind} action button`).toHaveLength(1);
  return matches[0]!;
}
function input(field: keyof typeof fields) {
  const result = [
    ...container.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      "input,textarea"
    ),
  ].find(item => item.placeholder === placeholders[field]);
  expect(result, `${field} field`).toBeTruthy();
  return result!;
}
function checkbox(labelText: string) {
  const label = [...container.querySelectorAll("label")].find(item =>
    item.textContent?.includes(labelText)
  );
  const result = label?.querySelector<HTMLButtonElement>('[role="checkbox"]');
  expect(result, `${labelText} checkbox`).toBeTruthy();
  return result!;
}
function photoInput() {
  const result =
    container.querySelector<HTMLInputElement>('input[type="file"]');
  expect(result).not.toBeNull();
  return result!;
}
function calls(path: string) {
  return mocks.mutations.mock.calls.filter(([name]) => name === path);
}
function deferred<T>() {
  let resolve!: (result: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function render() {
  await act(async () => {
    root.render(React.createElement(MyPublicProfile));
  });
}
async function click(control: HTMLButtonElement) {
  await act(async () => {
    control.click();
  });
}
async function edit(field: keyof typeof fields, value: string) {
  await act(async () => {
    const control = input(field);
    const prototype =
      control instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
      control,
      value
    );
    control.dispatchEvent(new Event("input", { bubbles: true }));
    control.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function selectPhoto() {
  await act(async () => {
    Object.defineProperty(photoInput(), "files", {
      configurable: true,
      value: [
        new File(["synthetic-photo"], "profile.png", { type: "image/png" }),
      ],
    });
    photoInput().dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function completePhotoRead() {
  expect(ControlledReader.readers).toHaveLength(1);
  await act(async () => {
    ControlledReader.readers[0]!.succeed();
  });
}
async function elapseAfterConfirmation() {
  await act(async () => {
    vi.advanceTimersByTime(60_000);
  });
  await render();
}
function expectRequest(path: string, overrides: Partial<typeof fields> = {}) {
  expect(calls(path)).toHaveLength(1);
  expect(calls(path)[0]![1]).toMatchObject({
    ...fields,
    ...overrides,
    specialityTagIds: [31, 32],
    consentConfirmed: true,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("FileReader", ControlledReader);
  ControlledReader.readers = [];
  vi.stubGlobal("fetch", mocks.fetch);
  mocks.fetch.mockImplementation(() => {
    throw new Error("Network forbidden in synthetic public-profile DOM tests");
  });
  vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(() => {
    throw new Error("Network forbidden in synthetic public-profile DOM tests");
  });
  mocks.profileData = profileFixture();
  mocks.tags = [
    {
      id: 31,
      category: "destination",
      label: "Synthetic Africa",
      slug: "synthetic-africa",
    },
    {
      id: 32,
      category: "travel_type",
      label: "Synthetic Family",
      slug: "synthetic-family",
    },
    {
      id: 33,
      category: "destination",
      label: "Synthetic Europe",
      slug: "synthetic-europe",
    },
  ];
  mocks.mutations.mockImplementation(async path =>
    path === PHOTO
      ? { url: replacementPhoto }
      : path === SAVE
        ? { success: true, profileId: 9101 }
        : { success: true }
  );
  mocks.invalidate.mockResolvedValue(undefined);
  mocks.refetch.mockResolvedValue({ data: mocks.profileData });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("public-profile submission acceptance (React 19 actual DOM, synthetic records, mocked tRPC only)", () => {
  it.each(["in_review", "published", "hidden"])(
    "disables an unchanged loaded %s profile without sending requests",
    async status => {
      mocks.profileData = profileFixture(status);
      await render();
      expect(input("displayName").value).toBe(fields.displayName);
      expect(button("submit").disabled).toBe(true);
      await click(button("submit"));
      expect(mocks.mutations).not.toHaveBeenCalled();
    }
  );

  it("allows a complete saved draft to be submitted for the first time without extra edits", async () => {
    mocks.profileData = profileFixture("draft");
    await render();
    expect(button("submit").disabled).toBe(false);
    await click(button("submit"));
    expectRequest(SUBMIT);
    expect(calls(SAVE)).toHaveLength(0);
    expect(button("submit").disabled).toBe(true);
    expect(container.textContent).toContain("Submitted for JLT review.");
  });

  it("starts a new profile disabled, then permits Save draft followed by first submission with no extra edit", async () => {
    mocks.profileData = { profile: null, selectedTagIds: [], history: [] };
    await render();
    expect(button("submit").disabled).toBe(true);
    await click(button("submit"));
    expect(mocks.mutations).not.toHaveBeenCalled();
    for (const field of Object.keys(fields) as Array<keyof typeof fields>)
      await edit(field, fields[field]);
    await click(checkbox("Synthetic Africa"));
    await click(checkbox("Synthetic Family"));
    await click(checkbox("I confirm"));
    expect(button("submit").disabled).toBe(false);
    await click(button("save"));
    expectRequest(SAVE);
    expect(container.textContent).toContain("Changes saved.");
    expect(button("submit").disabled).toBe(false);
    await click(button("submit"));
    expectRequest(SUBMIT);
    expect(button("submit").disabled).toBe(true);
    expect(container.textContent).toContain("Submitted for JLT review.");
  });

  it("tracks editing and reverting every text field, including all seven website/social channels", async () => {
    await render();
    expect(button("submit").disabled).toBe(true);
    for (const field of Object.keys(fields) as Array<keyof typeof fields>) {
      const changed =
        field === "enquiryDeliveryEmail"
          ? "changed@example.test"
          : field.endsWith("Url")
            ? `https://changed.example.test/${field}`
            : `${fields[field]} updated`;
      await edit(field, changed);
      expect(input(field).value).toBe(changed);
      expect(button("submit").disabled, `${field} edit is dirty`).toBe(false);
      await edit(field, fields[field]);
      expect(button("submit").disabled, `${field} revert is unchanged`).toBe(
        true
      );
    }
    expect(mocks.mutations).not.toHaveBeenCalled();
  });

  it("includes consent in the accepted fingerprint and recognises its revert", async () => {
    mocks.profileData.profile.consentConfirmedAt = null;
    await render();
    expect(button("submit").disabled).toBe(true);
    await click(checkbox("I confirm"));
    expect(checkbox("I confirm").getAttribute("aria-checked")).toBe("true");
    expect(button("submit").disabled).toBe(false);
    await click(checkbox("I confirm"));
    expect(checkbox("I confirm").getAttribute("aria-checked")).toBe("false");
    expect(button("submit").disabled).toBe(true);
    expect(mocks.mutations).not.toHaveBeenCalled();
  });

  it("treats selected tags as a set, so deselect/reselect order alone is not dirty", async () => {
    await render();
    await click(checkbox("Synthetic Africa"));
    expect(button("submit").disabled).toBe(false);
    await click(checkbox("Synthetic Africa"));
    expect(button("submit").disabled).toBe(true);
    await click(checkbox("Synthetic Europe"));
    expect(button("submit").disabled).toBe(false);
    await click(checkbox("Synthetic Europe"));
    expect(button("submit").disabled).toBe(true);
    expect(mocks.mutations).not.toHaveBeenCalled();
  });

  it("shows persistent inline Save draft confirmation, disables repeat saving and preserves first submission", async () => {
    await render();
    await edit("businessName", "Saved Synthetic Travel");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await click(button("save"));
    expectRequest(SAVE, { businessName: "Saved Synthetic Travel" });
    expect(container.textContent).toContain("Changes saved.");
    expect(button("save").disabled).toBe(true);
    expect(button("submit").disabled).toBe(false);
    await elapseAfterConfirmation();
    expect(container.textContent).toContain("Changes saved.");
    expect(button("save").disabled).toBe(true);
    expect(button("submit").disabled).toBe(false);
    await click(button("save"));
    expect(calls(SAVE)).toHaveLength(1);
    await edit("businessName", "Newer unsaved business");
    expect(container.textContent).not.toContain("Changes saved.");
    expect(button("save").disabled).toBe(false);
    await edit("businessName", "Saved Synthetic Travel");
    expect(container.textContent).toContain("Changes saved.");
    expect(button("save").disabled).toBe(true);
    expect(mocks.invalidate).toHaveBeenCalledWith(MINE);
  });

  it("accepts submitted content, disables repeat submission and keeps inline success beyond any toast timer", async () => {
    await render();
    await edit("businessName", "Updated Synthetic Travel");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await click(button("submit"));
    expectRequest(SUBMIT, { businessName: "Updated Synthetic Travel" });
    expect(button("submit").disabled).toBe(true);
    expect(container.textContent).toContain("Submitted for JLT review.");
    await elapseAfterConfirmation();
    expect(container.textContent).toContain("Submitted for JLT review.");
    await click(button("submit"));
    expect(calls(SUBMIT)).toHaveLength(1);
    await edit("businessName", "A newer business name");
    expect(button("submit").disabled).toBe(false);
    expect(container.textContent).not.toContain("Submitted for JLT review.");
    await edit("businessName", "Updated Synthetic Travel");
    expect(button("submit").disabled).toBe(true);
  });

  it("keeps failed Save draft changes retryable without recording a saved baseline or confirmation", async () => {
    await render();
    await edit("businessName", "Retryable draft");
    mocks.mutations.mockRejectedValueOnce(new Error("Draft save unavailable"));
    await click(button("save"));
    expect(mocks.error).toHaveBeenCalledWith("Draft save unavailable");
    expect(container.textContent).not.toContain("Changes saved.");
    expect(button("save").disabled).toBe(false);
    expect(button("submit").disabled).toBe(false);
    expect(input("businessName").value).toBe("Retryable draft");
    await click(button("save"));
    expect(calls(SAVE)).toHaveLength(2);
    expect(container.textContent).toContain("Changes saved.");
    expect(button("submit").disabled).toBe(false);
  });

  it("keeps failed submission retryable and only records success after the retry succeeds", async () => {
    await render();
    await edit("businessName", "Retryable submission");
    mocks.mutations.mockRejectedValueOnce(
      new Error("Review service unavailable")
    );
    await click(button("submit"));
    expect(mocks.error).toHaveBeenCalledWith("Review service unavailable");
    expect(container.textContent).not.toContain("Submitted for JLT review.");
    expect(button("submit").disabled).toBe(false);
    expect(button("save").disabled).toBe(false);
    expect(input("businessName").value).toBe("Retryable submission");
    await click(button("submit"));
    expect(calls(SUBMIT)).toHaveLength(2);
    expect(button("submit").disabled).toBe(true);
    expect(container.textContent).toContain("Submitted for JLT review.");
  });

  it("excludes duplicate/concurrent submit while a save is pending, even in one synchronous click turn", async () => {
    const request = deferred<{ success: boolean; profileId: number }>();
    mocks.mutations.mockReturnValue(request.promise);
    await render();
    await edit("businessName", "Saving draft");
    const save = button("save");
    const submit = button("submit");
    await act(async () => {
      save.click();
      submit.click();
      save.click();
    });
    expect(mocks.mutations.mock.calls.map(([path]) => path)).toEqual([SAVE]);
    expect(button("save").disabled).toBe(true);
    expect(button("submit").disabled).toBe(true);
    expect(photoInput().disabled).toBe(true);
    await click(button("submit"));
    expect(calls(SUBMIT)).toHaveLength(0);
    await act(async () => {
      request.resolve({ success: true, profileId: 9101 });
    });
    expect(button("save").disabled).toBe(true);
    expect(button("submit").disabled).toBe(false);
    expect(photoInput().disabled).toBe(false);
  });

  it("excludes duplicate/concurrent save while submission is pending, even in one synchronous click turn", async () => {
    const request = deferred<{ success: boolean }>();
    mocks.mutations.mockReturnValue(request.promise);
    await render();
    await edit("businessName", "Submitting draft");
    const save = button("save");
    const submit = button("submit");
    await act(async () => {
      submit.click();
      save.click();
      submit.click();
    });
    expect(mocks.mutations.mock.calls.map(([path]) => path)).toEqual([SUBMIT]);
    expect(button("save").disabled).toBe(true);
    expect(button("submit").disabled).toBe(true);
    expect(photoInput().disabled).toBe(true);
    await click(button("save"));
    expect(calls(SAVE)).toHaveLength(0);
    await act(async () => {
      request.resolve({ success: true });
    });
    expect(button("save").disabled).toBe(true);
    expect(button("submit").disabled).toBe(true);
    expect(photoInput().disabled).toBe(false);
  });

  it("retains newer edits made during Save draft and does not claim that those newer changes were saved", async () => {
    const request = deferred<{ success: boolean; profileId: number }>();
    mocks.mutations.mockReturnValueOnce(request.promise);
    await render();
    await edit("businessName", "Draft sent to save");
    await click(button("save"));
    expectRequest(SAVE, { businessName: "Draft sent to save" });
    expect(input("businessName").disabled).toBe(false);
    await edit("businessName", "Newer unsaved business");
    await edit("instagramUrl", "https://newer.example.test/instagram");
    await act(async () => {
      request.resolve({ success: true, profileId: 9101 });
    });
    expect(input("businessName").value).toBe("Newer unsaved business");
    expect(input("instagramUrl").value).toBe(
      "https://newer.example.test/instagram"
    );
    expect(button("submit").disabled).toBe(false);
    expect(container.textContent).not.toContain("Changes saved.");
    await edit("businessName", "Draft sent to save");
    await edit("instagramUrl", fields.instagramUrl);
    expect(container.textContent).toContain("Changes saved.");
    // Saving is not submission: even the just-saved version remains eligible.
    expect(button("submit").disabled).toBe(false);
  });

  it("accepts only the sent submission snapshot while retaining and permitting newer pending edits", async () => {
    const request = deferred<{ success: boolean }>();
    mocks.mutations.mockReturnValueOnce(request.promise);
    await render();
    await edit("businessName", "Draft sent for review");
    await click(button("submit"));
    expectRequest(SUBMIT, { businessName: "Draft sent for review" });
    await edit("businessName", "Newer review draft");
    await act(async () => {
      request.resolve({ success: true });
    });
    expect(input("businessName").value).toBe("Newer review draft");
    expect(button("submit").disabled).toBe(false);
    expect(container.textContent).not.toContain("Submitted for JLT review.");
    await edit("businessName", "Draft sent for review");
    expect(button("submit").disabled).toBe(true);
    expect(container.textContent).toContain("Submitted for JLT review.");
    await edit("businessName", "Newer review draft");
    await click(button("submit"));
    expect(calls(SUBMIT)).toHaveLength(2);
    expect(calls(SUBMIT)[1]![1]).toMatchObject({
      businessName: "Newer review draft",
    });
  });

  it("locks writes through photo reading/upload, then makes a new photo dirty without overwriting pending field edits", async () => {
    const request = deferred<{ url: string }>();
    mocks.mutations.mockReturnValueOnce(request.promise);
    await render();
    expect(button("submit").disabled).toBe(true);
    await selectPhoto();
    expect(button("save").disabled).toBe(true);
    expect(button("submit").disabled).toBe(true);
    expect(photoInput().disabled).toBe(true);
    expect(calls(PHOTO)).toHaveLength(0);
    await completePhotoRead();
    expect(calls(PHOTO)).toEqual([
      [
        PHOTO,
        {
          fileBase64: "c3ludGhldGljLXBob3Rv",
          fileName: "profile.png",
          mimeType: "image/png",
        },
      ],
    ]);
    expect(button("save").disabled).toBe(true);
    expect(button("submit").disabled).toBe(true);
    await click(button("save"));
    await click(button("submit"));
    expect(calls(SAVE)).toHaveLength(0);
    expect(calls(SUBMIT)).toHaveLength(0);
    await edit("businessName", "Edited during photograph upload");
    await act(async () => {
      request.resolve({ url: replacementPhoto });
    });
    expect(
      container
        .querySelector<HTMLImageElement>('img[alt="Your uploaded profile"]')
        ?.getAttribute("src")
    ).toBe(replacementPhoto);
    expect(input("businessName").value).toBe("Edited during photograph upload");
    expect(button("save").disabled).toBe(false);
    expect(photoInput().disabled).toBe(false);
    await edit("businessName", fields.businessName);
    expect(
      button("submit").disabled,
      "photo-only change still needs submission"
    ).toBe(false);
    mocks.profileData = {
      ...profileFixture(),
      profile: {
        ...profileFixture().profile,
        profilePhotoUrl: replacementPhoto,
      },
    };
    await render();
    expect(
      button("submit").disabled,
      "photo refetch must not silently accept submission"
    ).toBe(false);
    await click(button("submit"));
    expect(button("submit").disabled).toBe(true);
    expect(container.textContent).toContain("Submitted for JLT review.");
  });

  it("does not overwrite newer local fields, consent, tags or photo on a same-ID server refetch", async () => {
    await render();
    await edit("businessName", "Newest local business");
    await edit("biography", `${fields.biography} New local biography.`);
    await edit("youtubeUrl", "https://local.example.test/youtube");
    await click(checkbox("Synthetic Europe"));
    await click(checkbox("I confirm"));
    await selectPhoto();
    await completePhotoRead();
    mocks.profileData = {
      ...profileFixture(),
      profile: {
        ...profileFixture().profile,
        businessName: "Older server business",
        biography: "Older server biography",
        youtubeUrl: "https://old.example.test/youtube",
        consentConfirmedAt: new Date("2026-12-03T00:00:00Z"),
        profilePhotoUrl: originalPhoto,
      },
      selectedTagIds: [32],
    };
    await render();
    expect(input("businessName").value).toBe("Newest local business");
    expect(input("biography").value).toBe(
      `${fields.biography} New local biography.`
    );
    expect(input("youtubeUrl").value).toBe(
      "https://local.example.test/youtube"
    );
    expect(checkbox("Synthetic Africa").getAttribute("aria-checked")).toBe(
      "true"
    );
    expect(checkbox("Synthetic Europe").getAttribute("aria-checked")).toBe(
      "true"
    );
    expect(checkbox("I confirm").getAttribute("aria-checked")).toBe("false");
    expect(
      container
        .querySelector<HTMLImageElement>('img[alt="Your uploaded profile"]')
        ?.getAttribute("src")
    ).toBe(replacementPhoto);
    await click(checkbox("I confirm"));
    expect(button("submit").disabled).toBe(false);
    expect(calls(SAVE)).toHaveLength(0);
    expect(calls(SUBMIT)).toHaveLength(0);
  });

  it.each(["published", "in_review"])(
    "keeps previously submitted %s content locked after saving a different published-profile draft",
    async status => {
      mocks.profileData = profileFixture(status);
      mocks.profileData.profile.isPublished = true;
      const request = deferred<{ success: boolean; profileId: number }>();
      mocks.mutations.mockReturnValueOnce(request.promise);
      await render();
      await edit("businessName", "Changed published draft");
      await click(button("save"));
      await edit("businessName", fields.businessName);
      await act(async () =>
        request.resolve({ success: true, profileId: 9101 })
      );
      expect(input("businessName").value).toBe(fields.businessName);
      expect(button("submit").disabled).toBe(true);
      await click(button("submit"));
      expect(calls(SUBMIT)).toHaveLength(0);
      await edit("businessName", "Changed published draft");
      expect(button("submit").disabled).toBe(false);
      await edit("businessName", fields.businessName);
      expect(button("submit").disabled).toBe(true);
    }
  );
});
