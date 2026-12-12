import type { ComposedEmail, Mailer, SendEmailInput, SendEmailResult } from "./types";

/**
 * EmDash `ctx.email` shape used by `@dashcommerce/core` (`sendOrderReceipt`,
 * `sendRefundReceipt`, abandoned-cart, dunning, …). Wrap a mailer and pass
 * it wherever the host would set EmDash's email provider. Core's `send*()`
 * helpers stay unchanged: they still call `ctx.email.send` when it exists.
 */
export interface EmDashEmailSendInput {
	to: string;
	subject: string;
	text?: string;
	html?: string;
}

export interface EmDashEmail {
	send(input: EmDashEmailSendInput): Promise<void>;
}

export function asEmDashEmail(mailer: Mailer): EmDashEmail {
	return {
		async send(input: EmDashEmailSendInput): Promise<void> {
			const result = await mailer.send({
				to: input.to,
				subject: input.subject,
				text: input.text,
				html: input.html,
			});
			if (!result.ok) {
				throw new Error(result.error);
			}
		},
	};
}

/** Send a `compose*()` result from `@dashcommerce/core/src/emails`. */
export function sendComposed(
	mailer: Mailer,
	to: string | readonly string[],
	composed: ComposedEmail,
	extras: Omit<SendEmailInput, "to" | "subject" | "text" | "html"> = {},
): Promise<SendEmailResult> {
	return mailer.send({
		...extras,
		to,
		subject: composed.subject,
		text: composed.text,
		html: composed.html,
	});
}
