import pkg from "../package.json" with { type: "json" };

export const NEWSLETTER_PLUGIN_ID = "dashcommerce-newsletter";
export const NEWSLETTER_VERSION: string = pkg.version;

const DEFAULT_HOSTS = ["gudletter.com"];

const HOST_LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST_PATTERN = new RegExp(`^(?:\\*\\.)?${HOST_LABEL}(?:\\.${HOST_LABEL})+$`);

export interface NewsletterPluginOptions {
	id?: string;
	allowedHosts?: string[];
}

function resolveAllowedHosts(extra: string[] | undefined): string[] {
	const hosts = [...DEFAULT_HOSTS];
	for (const raw of extra ?? []) {
		const host = typeof raw === "string" ? raw.trim().toLowerCase() : "";
		if (!HOST_PATTERN.test(host)) {
			throw new Error(
				`newsletter({ allowedHosts }): "${raw}" is not a host name. Use e.g. "gudletter.com" or "*.example.com".`,
			);
		}
		if (!hosts.includes(host)) hosts.push(host);
	}
	return hosts;
}

const ADMIN_PAGES = [{ path: "/settings", label: "Newsletter", icon: "mail" }];

const STORAGE = {
	settings: {
		indexes: ["updatedAt"],
	},
};

/**
 * Register in `astro.config.mjs`:
 *
 * ```ts
 * import { newsletter } from "@dashcommerce/newsletter/plugin";
 * emdash({ plugins: [newsletter()] });
 * ```
 */
export function newsletter(options: NewsletterPluginOptions = {}) {
	const id = options.id ?? NEWSLETTER_PLUGIN_ID;
	const allowedHosts = resolveAllowedHosts(options.allowedHosts);
	const capabilities = ["network:request"] as const;

	return {
		id,
		version: NEWSLETTER_VERSION,
		format: "native" as const,
		entrypoint: "@dashcommerce/newsletter/sandbox",
		capabilities: [...capabilities],
		allowedHosts,
		storage: STORAGE,
		adminEntry: "@dashcommerce/newsletter/admin",
		adminPages: ADMIN_PAGES,
		options: {
			id,
			version: NEWSLETTER_VERSION,
			capabilities: [...capabilities],
			allowedHosts,
		},
	};
}

export default newsletter;
