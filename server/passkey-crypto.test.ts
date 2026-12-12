import { describe, expect, it } from "vitest";
import {
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import {
  PASSKEY_ORIGIN,
  PASSKEY_RP_ID,
  authenticationResponseSchema,
  registrationResponseSchema,
  beginRegistrationInput,
} from "../shared/passkeys";
import { authenticatorFixture } from "./passkey-test-fixtures";

const challenge = Buffer.alloc(32, 19).toString("base64url");
const handle = Buffer.alloc(32, 27).toString("base64url");
const common = {
  expectedChallenge: challenge,
  expectedOrigin: PASSKEY_ORIGIN,
  expectedRPID: PASSKEY_RP_ID,
  requireUserVerification: true,
};

describe("real SimpleWebAuthn 14.2 verification (no providers or sockets)", () => {
  it("accepts a real ES256 none-attestation credential and UV/UP signed discoverable assertion", async () => {
    const a = authenticatorFixture();
    const response = a.registration(challenge);
    expect(registrationResponseSchema.safeParse(response).success).toBe(true);
    const result = await verifyRegistrationResponse({ ...common, response });
    expect(result.verified).toBe(true);
    if (!result.verified) return;
    expect(result.registrationInfo.userVerified).toBe(true);
    expect(result.registrationInfo.credential.id).toBe(a.id);
    const assertion = a.assertion(challenge, handle, { counter: 1 });
    expect(authenticationResponseSchema.safeParse(assertion).success).toBe(
      true
    );
    const signed = await verifyAuthenticationResponse({
      ...common,
      response: assertion,
      credential: result.registrationInfo.credential,
    });
    expect(signed.verified).toBe(true);
    expect(signed.authenticationInfo).toMatchObject({
      newCounter: 1,
      userVerified: true,
    });
  });
  it.each([
    { origin: "https://evil.example" },
    { rp: "evil.example" },
    { flags: 0x41 },
    { flags: 0x44 },
  ])(
    "rejects incorrect registration origin/RP or absent UV/UP: %j",
    async opts => {
      const a = authenticatorFixture();
      await expect(
        verifyRegistrationResponse({
          ...common,
          response: a.registration(challenge, opts),
        })
      ).rejects.toThrow();
    }
  );
  it.each([
    { origin: "https://evil.example" },
    { rp: "evil.example" },
    { flags: 0x01 },
    { flags: 0x04 },
    { badSignature: true },
  ])(
    "rejects incorrect signed origin/RP/signature or absent UV/UP: %j",
    async opts => {
      const a = authenticatorFixture();
      const promise = verifyAuthenticationResponse({
        ...common,
        response: a.assertion(challenge, handle, opts),
        credential: { id: a.id, publicKey: a.publicKey, counter: 0 },
      });
      const outcome = await promise.then(
        result => result.verified,
        () => false
      );
      expect(outcome).toBe(false);
    }
  );
  it("rejects a signed response for another challenge and counter regression", async () => {
    const a = authenticatorFixture();
    const credential = { id: a.id, publicKey: a.publicKey, counter: 5 };
    await expect(
      verifyAuthenticationResponse({
        ...common,
        response: a.assertion("wrong", handle, { counter: 6 }),
        credential,
      })
    ).rejects.toThrow();
    await expect(
      verifyAuthenticationResponse({
        ...common,
        response: a.assertion(challenge, handle, { counter: 5 }),
        credential,
      })
    ).rejects.toThrow();
  });
  it("bounds and strictly rejects extraneous RPC fields and noncanonical identifier encodings", () => {
    const a = authenticatorFixture();
    const response = a.registration(challenge);
    expect(
      registrationResponseSchema.safeParse({ ...response, userId: 47 }).success
    ).toBe(false);
    expect(
      registrationResponseSchema.safeParse({ ...response, id: "Zg==" }).success
    ).toBe(false);
    expect(
      registrationResponseSchema.safeParse({
        ...response,
        id: "Zh",
        rawId: "Zh",
      }).success
    ).toBe(false);
    expect(
      registrationResponseSchema.safeParse({
        ...response,
        response: {
          ...response.response,
          attestationObject: "A".repeat(65540),
        },
      }).success
    ).toBe(false);
    expect(
      beginRegistrationInput.safeParse({
        password: "pw",
        label: "device\nlabel",
      }).success
    ).toBe(false);
    expect(
      beginRegistrationInput.safeParse({
        password: "é".repeat(37),
        label: "device",
      }).success
    ).toBe(false);
  });
});
