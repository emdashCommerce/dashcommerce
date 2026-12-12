import {
	type CreateFromEnvOptions,
	type NewsletterEnv,
	type NewsletterStorage,
	createNewsletterHandlerFromResolved,
	isNewsletterConfigured,
} from "@dashcommerce/newsletter";

export type { NewsletterEnv, NewsletterStorage };

export function newsletterEnvFrom(runtime?: Record<string, string | undefined>): NewsletterEnv {
	return { ...process.env, ...runtime };
}

export function newsletterIsConfigured(env: NewsletterEnv = newsletterEnvFrom()): boolean {
	return isNewsletterConfigured(env);
}

/**
 * Plugin `_plugin_storage` when EmDash exposes it on Astro locals.
 * The newsletter plugin's public `subscribe` route always has storage.
 */
export function newsletterStorageFrom(locals: unknown): NewsletterStorage | undefined {
	if (!locals || typeof locals !== "object") return undefined;
	const rec = locals as Record<string, unknown>;
	if (rec.newsletterStorage && typeof rec.newsletterStorage === "object") {
		return rec.newsletterStorage as NewsletterStorage;
	}
	const emdash = rec.emdash;
	if (emdash && typeof emdash === "object") {
		const plugins = (emdash as { plugins?: Record<string, { storage?: NewsletterStorage }> })
			.plugins;
		const storage = plugins?.["dashcommerce-newsletter"]?.storage;
		if (storage) return storage;
	}
	return undefined;
}

export function handleNewsletterSubscribe(
	request: Request,
	env: NewsletterEnv = newsletterEnvFrom(),
	options: Omit<CreateFromEnvOptions, "source"> & { storage?: NewsletterStorage | null } = {},
): Promise<Response> {
	const { storage, ...rest } = options;
	return createNewsletterHandlerFromResolved(storage ?? null, env, {
		source: "footer",
		...rest,
	}).then((handle) => handle(request));
}
