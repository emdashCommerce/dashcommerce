import { describe, expect, it } from "bun:test";
import {
	MISSING_ENCRYPTION_KEY_MESSAGE,
	SecretCryptoError,
	decryptSecret,
	encryptSecret,
	maskSecret,
	shouldPreserveSecret,
} from "../src/crypto";

const KEY = "newsletter-aes-test-key";

describe("AES-GCM envelope", () => {
	it("roundtrips", async () => {
		const envelope = await encryptSecret("gl_live_secret", KEY);
		expect(envelope.startsWith("dc1.")).toBe(true);
		expect(await decryptSecret(envelope, KEY)).toBe("gl_live_secret");
	});

	it("rejects tampering", async () => {
		const envelope = await encryptSecret("token", KEY);
		const parts = envelope.split(".");
		const last = parts[2] ?? "";
		const flipped = `${last.slice(0, -2)}${last.endsWith("a") ? "b" : "a"}`;
		await expect(decryptSecret(`${parts[0]}.${parts[1]}.${flipped}`, KEY)).rejects.toBeInstanceOf(
			SecretCryptoError,
		);
	});

	it("fails closed without a key", async () => {
		await expect(encryptSecret("x", "")).rejects.toThrow(MISSING_ENCRYPTION_KEY_MESSAGE);
	});
});

describe("mask / preserve", () => {
	it("masks and preserves the preview", () => {
		expect(maskSecret("tok_abcxyz4x9k")).toBe("tok••••4x9k");
		expect(shouldPreserveSecret("tok••••4x9k")).toBe(true);
		expect(shouldPreserveSecret("new-secret")).toBe(false);
	});
});
