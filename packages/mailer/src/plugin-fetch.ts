import type { PluginContext } from "emdash";
import type { FetchLike } from "./types";

/** `ctx.http.fetch` as the fetch the HTTP adapters expect. */
export function pluginFetch(ctx: PluginContext): FetchLike | undefined {
	const fetchFn = ctx.http?.fetch;
	if (!fetchFn) return undefined;
	return (input, init) => fetchFn(String(input instanceof Request ? input.url : input), init);
}
