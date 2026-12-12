import type { APIRoute } from "astro";
import {
	handleNewsletterSubscribe,
	newsletterEnvFrom,
	newsletterStorageFrom,
} from "../../../lib/newsletter";

export const prerender = false;

function runtimeEnv(locals: unknown): Record<string, string | undefined> | undefined {
	if (!locals || typeof locals !== "object") return undefined;
	const runtime = (locals as { runtime?: { env?: Record<string, string | undefined> } }).runtime;
	return runtime?.env;
}

export const POST: APIRoute = async ({ request, locals }) => {
	return handleNewsletterSubscribe(request, newsletterEnvFrom(runtimeEnv(locals)), {
		storage: newsletterStorageFrom(locals),
	});
};
