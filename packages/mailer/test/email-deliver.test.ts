import { describe, expect, it } from "bun:test";
import type { EmailDeliverEvent, PluginContext } from "emdash";
import { deliverEmail } from "../src/email-deliver";
import { memoryStore } from "./helpers";

function makeCtx(env: Record<string, string | undefined> = {}, fetchImpl?: typeof fetch) {
	const fetches: Array<{ url: string; init?: RequestInit }> = [];
	const logs: Array<{ level: string; message: string; extra?: unknown }> = [];
	const emailSendCalls: unknown[] = [];
	const ctx = {
		plugin: { id: "dashcommerce-mailer", version: "0.0.0" },
		storage: { settings: memoryStore() },
		env,
		http: {
			fetch: async (input: string | URL | Request, init?: RequestInit) => {
				fetches.push({ url: String(input), init });
				if (fetchImpl) return fetchImpl(input, init);
				return new Response(JSON.stringify({ id: "msg_deliver" }), { status: 200 });
			},
		},
		email: {
			send: async (message: unknown) => {
				emailSendCalls.push(message);
			},
		},
		log: {
			warn: (message: string, extra?: unknown) => logs.push({ level: "warn", message, extra }),
			info: (message: string, extra?: unknown) => logs.push({ level: "info", message, extra }),
			error: (message: string, extra?: unknown) => logs.push({ level: "error", message, extra }),
			debug: (message: string, extra?: unknown) => logs.push({ level: "debug", message, extra }),
		},
	} as unknown as PluginContext;
	return { ctx, fetches, logs, emailSendCalls };
}

function event(overrides: Partial<EmailDeliverEvent["message"]> = {}): EmailDeliverEvent {
	return {
		message: {
			to: "ada@example.com",
			subject: "Magic link",
			text: "Sign in",
			html: "<p>Sign in</p>",
			...overrides,
		},
		source: "system",
	} as EmailDeliverEvent;
}

describe("deliverEmail", () => {
	it("sends through the resolved mailer and does not call ctx.email.send", async () => {
		const { ctx, fetches, emailSendCalls, logs } = makeCtx({
			MAILER_PROVIDER: "resend",
			RESEND_API_KEY: "re_live",
			MAIL_FROM: "shop@example.com",
		});
		await deliverEmail(event({ cc: ["ops@example.com"], replyTo: "support@example.com" }), ctx);
		expect(fetches.length).toBe(1);
		expect(fetches[0]?.url).toContain("api.resend.com");
		const body = JSON.parse(String(fetches[0]?.init?.body)) as {
			to: unknown;
			cc: unknown;
			reply_to: unknown;
			subject: string;
		};
		expect(body.subject).toBe("Magic link");
		expect(body.to).toEqual(["ada@example.com"]);
		expect(emailSendCalls).toEqual([]);
		expect(
			logs.some((entry) => entry.level === "info" && entry.message.includes("DashCommerce Mailer")),
		).toBe(true);
	});

	it("throws on provider failure so the pipeline can surface it", async () => {
		const { ctx, emailSendCalls, logs } = makeCtx(
			{
				MAILER_PROVIDER: "resend",
				RESEND_API_KEY: "re_live",
				MAIL_FROM: "shop@example.com",
			},
			async () => new Response("nope", { status: 500 }),
		);
		await expect(deliverEmail(event(), ctx)).rejects.toThrow();
		expect(emailSendCalls).toEqual([]);
		expect(logs.some((entry) => entry.level === "error")).toBe(true);
	});

	it("uses the console fallback when nothing is configured", async () => {
		const { ctx, fetches, logs } = makeCtx();
		await deliverEmail(event(), ctx);
		expect(fetches.length).toBe(0);
		const delivered = logs.find((entry) => entry.level === "info");
		expect(delivered?.extra).toMatchObject({ configured: false, source: "console" });
	});
});
