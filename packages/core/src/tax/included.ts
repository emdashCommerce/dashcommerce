/**
 * Tax already inside tax-inclusive prices, in exact arithmetic.
 *
 * Rates are read as the decimal the admin typed (2.4 is 24/10, not a binary
 * float), every step is a BigInt fraction, and the tax is rounded once, half
 * up, on the whole sale. The spare cents are then shared between rates by
 * largest remainder with exact comparisons, so equal remainders always go to
 * the earlier rate.
 *
 * Two bases are priced separately because a rate can tax goods only, or goods
 * and freight: the goods gross is split across every matched rate, the freight
 * gross across the rates that apply to freight. `compound` keeps the meaning it
 * has in `tableTaxLines`: a compound rate is charged on the net price plus the
 * compound taxes before it (not on earlier non-compound taxes).
 */

interface Q {
	n: bigint;
	d: bigint;
}

const gcd = (a: bigint, b: bigint): bigint => {
	let x = a < 0n ? -a : a;
	let y = b < 0n ? -b : b;
	while (y) [x, y] = [y, x % y];
	return x || 1n;
};
const q = (n: bigint, d = 1n): Q => {
	const g = gcd(n, d);
	return { n: n / g, d: d / g };
};
const add = (a: Q, b: Q): Q => q(a.n * b.d + b.n * a.d, a.d * b.d);
const mul = (a: Q, b: Q): Q => q(a.n * b.n, a.d * b.d);
const div = (a: Q, b: Q): Q => q(a.n * b.d, a.d * b.n);
const cmp = (a: Q, b: Q): number => {
	const l = a.n * b.d;
	const r = b.n * a.d;
	return l < r ? -1 : l > r ? 1 : 0;
};
const floorQ = (a: Q): bigint => a.n / a.d; // non-negative values only
const halfUp = (a: Q): bigint => (2n * a.n + a.d) / (2n * a.d);

/** A percentage as typed (`2.4`, `7.25`, `1e-7`) to an exact fraction of 100. */
export function percentToQ(percent: number): Q {
	const [mantissa = "0", exp = "0"] = String(percent).toLowerCase().split("e");
	const [whole = "0", frac = ""] = mantissa.split(".");
	let digits = BigInt(whole + frac);
	let scale = frac.length - Number.parseInt(exp, 10);
	if (scale < 0) {
		digits *= 10n ** BigInt(-scale);
		scale = 0;
	}
	return q(digits, 10n ** BigInt(scale) * 100n);
}

export interface IncludedRate {
	percent: number;
	compound: boolean;
	/** Whether this rate also taxes the freight. */
	onFreight: boolean;
}

/**
 * Whole minor units of tax inside `goods` and `freight` (gross, tax included)
 * for each rate, in order. The amounts add up to the tax rounded once.
 */
export function includedTaxByRate(goods: number, freight: number, rates: IncludedRate[]): number[] {
	if (rates.length === 0) return [];
	const exact: Q[] = rates.map(() => q(0n));
	const spread = (gross: number, applies: (r: IncludedRate) => boolean) => {
		const set = rates.map((r, i) => ({ r, i })).filter(({ r }) => applies(r));
		if (gross <= 0 || set.length === 0) return;
		let running = q(1n);
		const units = set.map(({ r }) => {
			const tax = mul(r.compound ? running : q(1n), percentToQ(r.percent));
			if (r.compound) running = add(running, tax);
			return tax;
		});
		const factor = units.reduce((a, b) => add(a, b), q(1n));
		const net = div(q(BigInt(gross)), factor);
		set.forEach(({ i }, k) => {
			exact[i] = add(exact[i] as Q, mul(net, units[k] as Q));
		});
	};
	spread(goods, () => true);
	spread(freight, (r) => r.onFreight);

	const total = halfUp(exact.reduce((a, b) => add(a, b), q(0n)));
	const floors = exact.map(floorQ);
	let spare = Number(total - floors.reduce((a, b) => a + b, 0n));
	const rest = exact.map((e, i) => add(e, q(-(floors[i] as bigint))));
	const order = rest.map((_, i) => i).sort((a, b) => cmp(rest[b] as Q, rest[a] as Q) || a - b);
	const out = floors.map(Number);
	for (const i of order) {
		if (spare <= 0) break;
		out[i] = (out[i] as number) + 1;
		spare -= 1;
	}
	return out;
}
