import { type Mailer, type SendEmailInput, type SendEmailResult, addresses } from "../types";

export interface ConsoleMailerOptions {
	from?: string;
	log?: (line: string) => void;
}

/**
 * Writes the message to stdout. Use in local development when no provider
 * credentials are set. Never talks to the network.
 */
export function createConsoleMailer(options: ConsoleMailerOptions = {}): Mailer {
	const log = options.log ?? ((line: string) => console.info(line));
	const fromDefault = options.from?.trim() || "console@localhost";

	return {
		provider: "console",
		async send(input: SendEmailInput): Promise<SendEmailResult> {
			const to = addresses(input.to);
			if (to.length === 0) {
				return { ok: false, error: "A recipient is required.", provider: "console" };
			}
			const id = `console-${crypto.randomUUID()}`;
			const from = input.from?.trim() || fromDefault;
			log(
				[
					"[dashcommerce/mailer] console transport",
					`id=${id}`,
					`from=${from}`,
					`to=${to.join(", ")}`,
					`subject=${input.subject}`,
					input.text ? `text:\n${input.text}` : input.html ? `html:\n${input.html}` : "",
				]
					.filter(Boolean)
					.join("\n"),
			);
			return { ok: true, provider: "console", id };
		},
	};
}
