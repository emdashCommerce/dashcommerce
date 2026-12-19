/**
 * bun:test wrapper around the experimental PaymentProvider conformance kit.
 *
 * Known gaps run as `it.failing` so a later provider fix fails CI until the
 * gap flag is removed. The kit itself lives in
 * `src/payment-provider/testing` and is not a public export.
 */

import { afterEach, describe, it } from "bun:test";
import {
	type PaymentProviderConformanceOptions,
	paymentProviderConformanceChecks,
} from "../../src/payment-provider/testing";

export type {
	PaymentProviderConformanceHttpRequest,
	PaymentProviderConformanceOptions,
} from "../../src/payment-provider/testing";

export function describePaymentProviderConformance(
	title: string,
	options: () => PaymentProviderConformanceOptions,
): void {
	describe(title, () => {
		afterEach(() => {
			options().resetRegistry?.();
		});

		const checks = paymentProviderConformanceChecks(options());
		for (const check of checks) {
			const test = check.gap ? it.failing : it;
			const name = check.gap ? `${check.name} (known gap: ${check.gap})` : check.name;
			test(name, async () => {
				const current = paymentProviderConformanceChecks(options()).find((c) => c.id === check.id);
				if (!current) throw new Error(`conformance check "${check.id}" disappeared`);
				await current.run();
			});
		}
	});
}
