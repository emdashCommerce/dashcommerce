import {
	type CreateFromEnvOptions,
	type NewsletterEnv,
	createNewsletterHandlerFromEnv,
	isNewsletterConfigured,
} from "@dashcommerce/newsletter";

export type { NewsletterEnv };

export function newsletterEnvFrom(runtime?: Record<string, string | undefined>): NewsletterEnv {
	return { ...process.env, ...runtime };
}

export function newsletterIsConfigured(env: NewsletterEnv = newsletterEnvFrom()): boolean {
	return isNewsletterConfigured(env);
}

export function handleNewsletterSubscribe(
	request: Request,
	env: NewsletterEnv = newsletterEnvFrom(),
	options: Omit<CreateFromEnvOptions, "source"> = {},
): Promise<Response> {
	return createNewsletterHandlerFromEnv(env, { source: "footer", ...options })(request);
}
