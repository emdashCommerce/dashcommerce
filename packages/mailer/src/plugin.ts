/**
 * EmDash native plugin descriptor. Side-effect-free: the host's
 * `astro.config` imports this at build time. Runtime lives in
 * `./sandbox-entry.ts`, loaded via `entrypoint`.
 */

import pkg from "../package.json" with { type: "json" };

export const MAILER_PLUGIN_ID = "dashcommerce-mailer";
export const MAILER_VERSION: string = pkg.version;

const SES_REGIONS = [
	"us-east-1",
	"us-east-2",
	"us-west-1",
	"us-west-2",
	"ca-central-1",
	"eu-west-1",
	"eu-west-2",
	"eu-west-3",
	"eu-central-1",
	"eu-north-1",
	"ap-south-1",
	"ap-southeast-1",
	"ap-southeast-2",
	"ap-northeast-1",
	"ap-northeast-2",
	"sa-east-1",
];

const DEFAULT_HOSTS = [
	"api.resend.com",
	"api.postmarkapp.com",
	...SES_REGIONS.map((region) => `email.${region}.amazonaws.com`),
];

const HOST_LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST_PATTERN = new RegExp(`^(?:\\*\\.)?${HOST_LABEL}(?:\\.${HOST_LABEL})+$`);

export interface MailerPluginOptions {
	id?: string;
	allowedHosts?: string[];
}

function resolveAllowedHosts(extra: string[] | undefined): string[] {
	const hosts = [...DEFAULT_HOSTS];
	for (const raw of extra ?? []) {
		const host = typeof raw === "string" ? raw.trim().toLowerCase() : "";
		if (!HOST_PATTERN.test(host)) {
			throw new Error(
				`mailer({ allowedHosts }): "${raw}" is not a host name. Use e.g. "api.resend.com" or "*.example.com".`,
			);
		}
		if (!hosts.includes(host)) hosts.push(host);
	}
	return hosts;
}

const ADMIN_PAGES = [{ path: "/settings", label: "Mailer", icon: "mail" }];

const STORAGE = {
	settings: {
		indexes: ["updatedAt"],
	},
};

/**
 * Register in `astro.config.mjs`:
 *
 * ```ts
 * import { mailer } from "@dashcommerce/mailer/plugin";
 * emdash({ plugins: [mailer()] });
 * ```
 */
export function mailer(options: MailerPluginOptions = {}) {
	const id = options.id ?? MAILER_PLUGIN_ID;
	const allowedHosts = resolveAllowedHosts(options.allowedHosts);
	const capabilities = ["network:request", "email:send", "hooks.email-transport:register"] as const;

	return {
		id,
		version: MAILER_VERSION,
		format: "native" as const,
		entrypoint: "@dashcommerce/mailer/sandbox",
		capabilities: [...capabilities],
		allowedHosts,
		storage: STORAGE,
		adminEntry: "@dashcommerce/mailer/admin",
		adminPages: ADMIN_PAGES,
		options: {
			id,
			version: MAILER_VERSION,
			capabilities: [...capabilities],
			allowedHosts,
		},
	};
}

export default mailer;
