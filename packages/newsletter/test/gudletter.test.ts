import { describe, expect, it } from "bun:test";
import {
	GUDLETTER_FORM_MIN_DELAY_MS,
	GudLetterConfigError,
	createGudLetterProvider,
	handshakeGudLetterForm,
	normalizeGudLetterFormJsonUrl,
	parseRetryAfterMs,
} from "../src/providers/gudletter";

function jsonRes(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json", ...headers },
	});
}

describe("normalizeGudLetterFormJsonUrl", () => {
	it("appends /json to a hosted form URL", () => {
		expect(normalizeGudLetterFormJsonUrl("https://gudletter.com/f/abc123")).toBe(
			"https://gudletter.com/f/abc123/json",
		);
	});

	it("does not double-append /json", () => {
		expect(normalizeGudLetterFormJsonUrl("https://gudletter.com/f/abc123/json")).toBe(
			"https://gudletter.com/f/abc123/json",
		);
	});

	it("strips a trailing slash before appending", () => {
		expect(normalizeGudLetterFormJsonUrl("https://gudletter.com/f/abc123/")).toBe(
			"https://gudletter.com/f/abc123/json",
		);
	});

	it("resolves a path-only /f/<id> against gudletter.com", () => {
		expect(normalizeGudLetterFormJsonUrl("/f/abc123")).toBe("https://gudletter.com/f/abc123/json");
	});
});

describe("parseRetryAfterMs", () => {
	it("reads delay-seconds", () => {
		expect(parseRetryAfterMs("8", 0)).toBe(8000);
	});

	it("reads an HTTP-date relative to now", () => {
		expect(parseRetryAfterMs("Thu, 01 Jan 1970 00:00:05 GMT", 0)).toBe(5000);
	});
});

describe("handshakeGudLetterForm", () => {
	it("GETs a token and does not POST", async () => {
		const methods: string[] = [];
		const result = await handshakeGudLetterForm(
			"https://gudletter.com/f/abc",
			async (url, init) => {
				methods.push((init?.method ?? "GET").toUpperCase());
				expect(String(url)).toBe("https://gudletter.com/f/abc/json");
				return jsonRes({ token: "tok_1", fields: ["email"] });
			},
		);
		expect(result).toEqual({ ok: true, fields: ["email"] });
		expect(methods).toEqual(["GET"]);
	});
});

describe("createGudLetterProvider", () => {
	it("refuses to construct without an endpoint or publication + key", () => {
		expect(() => createGudLetterProvider({})).toThrow(GudLetterConfigError);
	});

	it("refuses the subscriptions API without a key", () => {
		expect(() =>
			createGudLetterProvider({
				formEndpoint: "https://gudletter.com/api/v1/subscriptions",
				publicationId: "018f0000-0000-7000-8000-000000000001",
			}),
		).toThrow(/GUDLETTER_API_KEY/);
	});

	it("GETs a token then POSTs JSON with Idempotency-Key after the anti-bot delay", async () => {
		const calls: Array<{ method: string; url: string; headers: Headers; body: string }> = [];
		const sleeps: number[] = [];
		const provider = createGudLetterProvider({
			formEndpoint: "https://gudletter.com/f/abc123",
			sleep: async (ms) => {
				sleeps.push(ms);
			},
			fetch: async (url, init) => {
				const method = (init?.method ?? "GET").toUpperCase();
				calls.push({
					method,
					url: String(url),
					headers: new Headers(init?.headers),
					body: String(init?.body ?? ""),
				});
				if (method === "GET") return jsonRes({ token: "tok_1", fields: ["email", "firstName"] });
				return jsonRes({ ok: true });
			},
		});

		const result = await provider.subscribe({
			email: "Ada@Example.com",
			name: "Ada Lovelace",
		});

		expect(result.ok).toBe(true);
		if (result.ok) expect(result.status).toBe("subscribed");
		expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
		expect(calls[0]?.url).toBe("https://gudletter.com/f/abc123/json");
		expect(calls[1]?.url).toBe("https://gudletter.com/f/abc123/json");
		expect(calls[1]?.headers.get("content-type")).toContain("application/json");
		expect(calls[1]?.headers.get("idempotency-key")).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
		);
		expect(JSON.parse(calls[1]?.body ?? "{}")).toEqual({
			email: "ada@example.com",
			token: "tok_1",
			firstName: "Ada",
		});
		expect(sleeps).toEqual([GUDLETTER_FORM_MIN_DELAY_MS]);
	});

	it("honors waitMs from the token GET", async () => {
		const sleeps: number[] = [];
		const provider = createGudLetterProvider({
			formEndpoint: "https://gudletter.com/f/abc123",
			sleep: async (ms) => {
				sleeps.push(ms);
			},
			fetch: async (_url, init) => {
				if ((init?.method ?? "GET").toUpperCase() === "GET") {
					return jsonRes({ token: "tok_1", waitMs: 3000 });
				}
				return jsonRes({ ok: true });
			},
		});
		const result = await provider.subscribe({ email: "ada@example.com" });
		expect(result.ok).toBe(true);
		expect(sleeps).toEqual([3000]);
	});

	it("POSTs immediately when a pre-fetched token is passed", async () => {
		const methods: string[] = [];
		const sleeps: number[] = [];
		const provider = createGudLetterProvider({
			formEndpoint: "https://gudletter.com/f/abc123/json",
			sleep: async (ms) => {
				sleeps.push(ms);
			},
			fetch: async (url, init) => {
				methods.push((init?.method ?? "GET").toUpperCase());
				expect(String(url)).toBe("https://gudletter.com/f/abc123/json");
				expect(JSON.parse(String(init?.body ?? "{}"))).toEqual({
					email: "ada@example.com",
					token: "client_tok",
				});
				return jsonRes({ ok: true });
			},
		});

		const result = await provider.subscribe({
			email: "ada@example.com",
			token: "client_tok",
		});
		expect(result.ok).toBe(true);
		expect(methods).toEqual(["POST"]);
		expect(sleeps).toEqual([]);
	});

	it("waits waitMs and retries once on 400 code retry with a fresh token", async () => {
		const posts: Array<{ token: string; idem: string }> = [];
		const sleeps: number[] = [];
		const provider = createGudLetterProvider({
			formEndpoint: "https://gudletter.com/f/abc123",
			sleep: async (ms) => {
				sleeps.push(ms);
			},
			fetch: async (_url, init) => {
				const method = (init?.method ?? "GET").toUpperCase();
				if (method === "GET") return jsonRes({ token: "tok_1" });
				const body = JSON.parse(String(init?.body ?? "{}")) as { token: string };
				const idem = new Headers(init?.headers).get("idempotency-key") ?? "";
				posts.push({ token: body.token, idem });
				if (posts.length === 1) {
					return jsonRes({ code: "retry", token: "tok_2", waitMs: 1500 }, 400);
				}
				return jsonRes({ ok: true });
			},
		});

		const result = await provider.subscribe({ email: "ada@example.com" });
		expect(result.ok).toBe(true);
		expect(posts).toHaveLength(2);
		expect(posts[0]?.token).toBe("tok_1");
		expect(posts[1]?.token).toBe("tok_2");
		expect(posts[0]?.idem).toBe(posts[1]?.idem);
		expect(sleeps).toEqual([GUDLETTER_FORM_MIN_DELAY_MS, 1500]);
	});

	it("surfaces a 422 validation error", async () => {
		const provider = createGudLetterProvider({
			formEndpoint: "https://gudletter.com/f/abc123",
			sleep: async () => {},
			fetch: async (_url, init) => {
				if ((init?.method ?? "GET").toUpperCase() === "GET") return jsonRes({ token: "tok_1" });
				return jsonRes({ error: "That looks like a disposable address." }, 422);
			},
		});
		const result = await provider.subscribe({ email: "ada@mailinator.com" });
		expect(result).toMatchObject({
			ok: false,
			code: "rejected",
			error: "That looks like a disposable address.",
			status: 422,
		});
	});

	it("marks 429 as retryable and reads Retry-After seconds", async () => {
		const provider = createGudLetterProvider({
			formEndpoint: "https://gudletter.com/f/abc123",
			sleep: async () => {},
			now: () => 0,
			fetch: async (_url, init) => {
				if ((init?.method ?? "GET").toUpperCase() === "GET") return jsonRes({ token: "tok_1" });
				return jsonRes({ message: "Slow down." }, 429, { "Retry-After": "8" });
			},
		});
		const result = await provider.subscribe({ email: "ada@example.com" });
		expect(result).toMatchObject({
			ok: false,
			code: "provider_error",
			status: 429,
			retryable: true,
			retryAfterMs: 8000,
			error: "Slow down.",
		});
	});

	it("posts to /api/v1/publications/<id>/contacts with optional bearer key", async () => {
		let capturedUrl = "";
		let capturedAuth = "";
		let capturedJson: Record<string, unknown> = {};
		const provider = createGudLetterProvider({
			formEndpoint: "https://gudletter.com/api/v1/publications/pub_1/contacts",
			apiKey: "gl_live_test",
			fetch: async (url, init) => {
				capturedUrl = String(url);
				capturedAuth = new Headers(init?.headers).get("authorization") ?? "";
				capturedJson = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				return jsonRes({ id: "c1", status: "pending", confirmationQueued: true }, 201);
			},
		});
		const result = await provider.subscribe({
			email: "ada@example.com",
			name: "Ada",
			source: "footer",
			metadata: { shop: "demo" },
		});
		expect(capturedUrl).toBe("https://gudletter.com/api/v1/publications/pub_1/contacts");
		expect(capturedAuth).toBe("Bearer gl_live_test");
		expect(capturedJson).toEqual({
			email: "ada@example.com",
			name: "Ada",
			source: "footer",
			metadata: { shop: "demo" },
		});
		expect(result).toMatchObject({ ok: true, status: "pending_confirmation" });
	});

	it("posts to POST /subscriptions with publicationId when given an API key", async () => {
		let capturedJson: Record<string, unknown> = {};
		const provider = createGudLetterProvider({
			apiKey: "gl_live_test",
			publicationId: "018f0000-0000-7000-8000-000000000001",
			fetch: async (_url, init) => {
				capturedJson = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
				return jsonRes({
					subscriptionId: "s1",
					personId: "p1",
					publicationId: "018f0000-0000-7000-8000-000000000001",
					status: "pending",
					created: true,
					personCreated: true,
					alreadySubscribed: false,
					confirmationQueued: true,
					welcomeQueued: false,
					dryRun: false,
				});
			},
		});
		await provider.subscribe({ email: "ada@example.com", name: "Ada King", source: "website" });
		expect(capturedJson).toMatchObject({
			publicationId: "018f0000-0000-7000-8000-000000000001",
			email: "ada@example.com",
			firstName: "Ada",
			source: "website",
		});
	});

	it("returns invalid_email without calling fetch", async () => {
		let called = false;
		const provider = createGudLetterProvider({
			formEndpoint: "https://gudletter.com/f/abc123",
			fetch: async () => {
				called = true;
				return jsonRes({});
			},
		});
		const result = await provider.subscribe({ email: "nope" });
		expect(called).toBe(false);
		expect(result).toMatchObject({ ok: false, code: "invalid_email" });
	});

	it("resolves a path-only contacts endpoint against gudletter.com", async () => {
		let capturedUrl = "";
		const provider = createGudLetterProvider({
			formEndpoint: "/api/v1/publications/pub_1/contacts",
			fetch: async (url) => {
				capturedUrl = String(url);
				return jsonRes({ status: "active" });
			},
		});
		await provider.subscribe({ email: "ada@example.com" });
		expect(capturedUrl).toBe("https://gudletter.com/api/v1/publications/pub_1/contacts");
	});
});
