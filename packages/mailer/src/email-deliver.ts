/**
 * EmDash `email:deliver` handler. Exclusive: Settings > Email lists this
 * plugin and, when it is selected, auth mail (magic links, invites, password
 * resets) and plugin `ctx.email.send` both land here once. Does not call
 * `ctx.email.send` (that would re-enter the pipeline).
 */

import type { EmailDeliverEvent, PluginContext } from "emdash";
import { collectEnv } from "./env-collect";
import { pluginFetch } from "./plugin-fetch";
import { resolveMailer } from "./resolve";
import type { SendEmailInput } from "./types";

export const EMAIL_DELIVER_HOOK = "email:deliver" as const;
export const EMAIL_TRANSPORT_CAPABILITY = "hooks.email-transport:register" as const;
export const EMDASH_EMAIL_SETTINGS_PATH = "/_emdash/admin/settings/email";

function toSendInput(message: EmailDeliverEvent["message"]): SendEmailInput {
	return {
		to: message.to,
		subject: message.subject,
		text: message.text,
		...(message.html ? { html: message.html } : {}),
		...(message.cc?.length ? { cc: message.cc } : {}),
		...(message.replyTo ? { replyTo: message.replyTo } : {}),
	};
}

/**
 * Deliver one EmDash pipeline message through the store's mailer
 * (admin settings, then env, then console). Throws on failure so the
 * pipeline surfaces the provider error in Settings > Email.
 */
export async function deliverEmail(event: EmailDeliverEvent, ctx: PluginContext): Promise<void> {
	const resolved = await resolveMailer(ctx.storage, collectEnv(ctx), {
		fetch: pluginFetch(ctx),
	});
	const result = await resolved.mailer.send(toSendInput(event.message));
	if (!result.ok) {
		ctx.log.error("email:deliver failed", {
			error: result.error,
			provider: result.provider,
			source: resolved.source,
			to: event.message.to,
		});
		throw new Error(result.error);
	}
	ctx.log.info("email delivered via DashCommerce Mailer", {
		provider: result.provider,
		source: resolved.source,
		to: event.message.to,
		id: result.id ?? null,
		configured: resolved.source !== "console",
	});
}
