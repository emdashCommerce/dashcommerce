import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EMAIL_DELIVER_HOOK, EMAIL_TRANSPORT_CAPABILITY } from "../src/email-deliver";
import { MAILER_PLUGIN_ID, mailer } from "../src/plugin";
import sandbox, { createPlugin } from "../src/sandbox-entry";

describe("mailer plugin descriptor", () => {
	it("declares the EmDash email transport capability", () => {
		const descriptor = mailer();
		expect(descriptor.id).toBe(MAILER_PLUGIN_ID);
		expect(descriptor.capabilities).toContain("network:request");
		expect(descriptor.capabilities).toContain("email:send");
		expect(descriptor.capabilities).toContain(EMAIL_TRANSPORT_CAPABILITY);
		expect(descriptor.options.capabilities).toContain(EMAIL_TRANSPORT_CAPABILITY);
	});
});

describe("mailer sandbox hooks", () => {
	it("registers exclusive email:deliver on the default export", () => {
		const hook = sandbox.hooks[EMAIL_DELIVER_HOOK];
		expect(hook.exclusive).toBe(true);
		expect(typeof hook.handler).toBe("function");
	});

	it("registers exclusive email:deliver on createPlugin", () => {
		const plugin = createPlugin();
		expect(plugin.id).toBe(MAILER_PLUGIN_ID);
		expect(plugin.capabilities).toContain(EMAIL_TRANSPORT_CAPABILITY);
		const hooks = plugin.hooks as Record<string, { exclusive?: boolean } | undefined>;
		expect(hooks[EMAIL_DELIVER_HOOK]?.exclusive).toBe(true);
	});
});

describe("mailer admin copy", () => {
	it("tells store owners email is managed by DashCommerce Mailer", () => {
		const page = readFileSync(
			fileURLToPath(new URL("../src/admin/MailerSettingsPage.tsx", import.meta.url)),
			"utf8",
		);
		expect(page).toContain("Email is managed by DashCommerce Mailer");
		expect(page).toContain("/_emdash/admin/settings/email");
	});
});
