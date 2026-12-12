import { describe, expect, it } from "bun:test";
import {
	MISSING_ENCRYPTION_KEY_MESSAGE,
	SecretCryptoError,
	decryptSecret,
	encryptSecret,
	maskSecret,
	resolveEncryptionSecret,
	shouldPreserveSecret,
} from "../src/crypto";

const KEY = "test-secret-key-for-aes-gcm";

describe("AES-GCM envelope", () => {
	it("roundtrips a secret", async () => {
		const envelope = await encryptSecret("re_live_abc1234x9k", KEY);
		expect(envelope.startsWith("dc1.")).toBe(true);
		expect(envelope).not.toContain("re_live");
		expect(await decryptSecret(envelope, KEY)).toBe("re_live_abc1234x9k");
	});

	it("uses a new IV each time", async () => {
		const a = await encryptSecret("same", KEY);
		const b = await encryptSecret("same", KEY);
		expect(a).not.toBe(b);
		expect(await decryptSecret(a, KEY)).toBe("same");
		expect(await decryptSecret(b, KEY)).toBe("same");
	});

	it("rejects a tampered ciphertext", async () => {
		const envelope = await encryptSecret("re_live_token", KEY);
		const parts = envelope.split(".");
		const last = parts[2] ?? "";
		const flipped = `${last.slice(0, -2)}${last.endsWith("a") ? "b" : "a"}`;
		const tampered = `${parts[0]}.${parts[1]}.${flipped}`;
		await expect(decryptSecret(tampered, KEY)).rejects.toBeInstanceOf(SecretCryptoError);
	});

	it("rejects the wrong key", async () => {
		const envelope = await encryptSecret("secret", KEY);
		await expect(decryptSecret(envelope, "other-key")).rejects.toBeInstanceOf(SecretCryptoError);
	});

	it("rejects a malformed envelope", async () => {
		await expect(decryptSecret("not-an-envelope", KEY)).rejects.toBeInstanceOf(SecretCryptoError);
		await expect(decryptSecret("dc1.aaaa", KEY)).rejects.toBeInstanceOf(SecretCryptoError);
	});

	it("fails closed when the encryption key is missing", async () => {
		await expect(encryptSecret("re_x", "")).rejects.toThrow(MISSING_ENCRYPTION_KEY_MESSAGE);
		await expect(decryptSecret("dc1.a.b", "   ")).rejects.toThrow(MISSING_ENCRYPTION_KEY_MESSAGE);
	});
});

describe("maskSecret / preserve", () => {
	it("masks as prefix + bullets + last four", () => {
		expect(maskSecret("re_abcxyz4x9k")).toBe("re_••••4x9k");
		expect(maskSecret("abcd")).toBe("••••");
		expect(maskSecret("")).toBe("••••");
	});

	it("preserves blank, masked, and non-string inputs", () => {
		expect(shouldPreserveSecret(undefined)).toBe(true);
		expect(shouldPreserveSecret("")).toBe(true);
		expect(shouldPreserveSecret("  ")).toBe(true);
		expect(shouldPreserveSecret("re_••••4x9k")).toBe(true);
		expect(shouldPreserveSecret("re_live_new_key")).toBe(false);
	});
});

describe("resolveEncryptionSecret", () => {
	it("prefers DASHCOMMERCE_SECRET_KEY", () => {
		expect(
			resolveEncryptionSecret({
				DASHCOMMERCE_SECRET_KEY: "dc",
				EMDASH_AUTH_SECRET: "em",
			}),
		).toEqual({ secret: "dc", envVar: "DASHCOMMERCE_SECRET_KEY" });
	});

	it("falls back to EMDASH_AUTH_SECRET", () => {
		expect(resolveEncryptionSecret({ EMDASH_AUTH_SECRET: "em" })).toEqual({
			secret: "em",
			envVar: "EMDASH_AUTH_SECRET",
		});
	});

	it("returns null when nothing is set", () => {
		expect(resolveEncryptionSecret({})).toBeNull();
	});
});
