import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { COUNTRY_TABLE } from "../countries";
import {
	type ApplicationField,
	type ApplyInfo,
	applicationPayload,
	applyResultView,
} from "../vendor-apply";
import { payoutCountryOptions } from "../vendor-settings";

/**
 * The form someone fills in to sell on the marketplace. It posts to the
 * store's own `vendor/apply` route; what happens next (an approval, or the
 * settings link at once) is the store's setting.
 */

const API = "/_emdash/api/plugins/dashcommerce/vendor/apply";

const FIELDS: Array<{
	name: ApplicationField;
	label: string;
	hint?: string;
	type?: "email" | "url";
	autoComplete?: string;
}> = [
	{ name: "shopName", label: "Shop name", autoComplete: "organization" },
	{ name: "email", label: "Email", type: "email", autoComplete: "email" },
	{ name: "payoutCountry", label: "Country you'll be paid in" },
	{ name: "sells", label: "What do you sell?", hint: "A few lines about your products." },
	{
		name: "website",
		label: "Website or social page",
		hint: "Where we can see your work, like your site, Instagram or Etsy.",
		type: "url",
		autoComplete: "url",
	},
];

export default function VendorApplicationIsland() {
	const [info, setInfo] = useState<ApplyInfo | null>(null);
	const [loadFailed, setLoadFailed] = useState(false);
	const [values, setValues] = useState<Record<string, string>>({});
	const [error, setError] = useState<{ field?: string; message: string } | null>(null);
	const [sending, setSending] = useState(false);
	const [done, setDone] = useState(false);

	useEffect(() => {
		fetch(API, { credentials: "omit" })
			.then((res) => (res.ok ? (res.json() as Promise<ApplyInfo>) : Promise.reject()))
			.then(setInfo)
			.catch(() => setLoadFailed(true));
	}, []);

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const payload = applicationPayload(values);
		if ("field" in payload) {
			setError({ field: payload.field, message: payload.error });
			document.getElementById(`dc-apply-${payload.field}`)?.focus();
			return;
		}
		setSending(true);
		setError(null);
		try {
			const res = await fetch(API, {
				method: "POST",
				credentials: "omit",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload.body),
			});
			const view = applyResultView(res.status, await res.json().catch(() => null));
			if (view.kind === "done") setDone(true);
			else setError({ field: view.field, message: view.message });
		} catch {
			setError({ message: "Could not reach the store. Check your connection and try again." });
		} finally {
			setSending(false);
		}
	}

	let content: ReactNode;
	if (done) {
		content = (
			<output className="dc-apply__done">
				<strong>Thanks. Check your email.</strong>
				<span>We'll write to {values.email?.trim().toLowerCase()}.</span>
			</output>
		);
	} else if (loadFailed) {
		content = <p role="alert">The application form could not load. Please try again later.</p>;
	} else if (!info) {
		content = <p>Loading the application form…</p>;
	} else if (info.mode === "closed") {
		content = <p>This marketplace isn't taking applications right now.</p>;
	} else {
		// When the store cannot say where it pays, any country can be chosen and checked later.
		const countries = payoutCountryOptions(info.payoutCountries) ?? COUNTRY_TABLE;
		content = (
			<form onSubmit={submit} noValidate>
				{FIELDS.map((f) => {
					const id = `dc-apply-${f.name}`;
					const invalid = error?.field === f.name;
					const describedBy =
						[f.hint ? `${id}-hint` : "", invalid ? `${id}-error` : ""].filter(Boolean).join(" ") ||
						undefined;
					const common = {
						id,
						name: f.name,
						value: values[f.name] ?? "",
						required: true,
						"aria-invalid": invalid || undefined,
						"aria-describedby": describedBy,
						onChange: (e: { currentTarget: { value: string } }) => {
							const value = e.currentTarget.value;
							setValues((v) => ({ ...v, [f.name]: value }));
						},
					};
					return (
						<div className="dc-apply__field" key={f.name}>
							<label htmlFor={id}>{f.label}</label>
							{f.hint && (
								<span id={`${id}-hint`} className="dc-apply__hint">
									{f.hint}
								</span>
							)}
							{f.name === "payoutCountry" ? (
								<select {...common}>
									<option value="">Choose a country</option>
									{countries.map((c) => (
										<option key={c.code} value={c.code}>
											{c.name}
										</option>
									))}
								</select>
							) : f.name === "sells" ? (
								<textarea {...common} rows={4} maxLength={1000} />
							) : (
								<input
									{...common}
									type={f.type ?? "text"}
									autoComplete={f.autoComplete}
									maxLength={f.name === "website" ? 300 : f.name === "shopName" ? 80 : undefined}
								/>
							)}
							{invalid && (
								<span id={`${id}-error`} className="dc-apply__error" role="alert">
									{error?.message}
								</span>
							)}
						</div>
					);
				})}
				{/* People never see this; a bot that fills it in is dropped. */}
				<div className="dc-apply__trap" aria-hidden="true">
					<label htmlFor="dc-apply-company">Company</label>
					<input
						id="dc-apply-company"
						name="company"
						tabIndex={-1}
						autoComplete="off"
						value={values.company ?? ""}
						onChange={(e) => {
							const value = e.currentTarget.value;
							setValues((v) => ({ ...v, company: value }));
						}}
					/>
				</div>
				{error && !error.field && (
					<p className="dc-apply__error" role="alert">
						{error.message}
					</p>
				)}
				<button type="submit" disabled={sending}>
					{sending ? "Sending…" : "Apply to sell"}
				</button>
				<p className="dc-apply__hint">
					{info.mode === "open"
						? "We'll email you a link to set up your shop straight away."
						: "We'll email you when we've looked at your application."}
				</p>
			</form>
		);
	}

	return (
		<div className="dc-apply">
			{content}
			<style>{`
				.dc-apply { color: var(--text, #111); max-width: 36rem; }
				.dc-apply__field { margin: 0 0 1rem; }
				.dc-apply label { display: block; font-weight: 500; color: var(--text, #111); }
				.dc-apply__hint { display: block; margin: 0.15rem 0 0; color: var(--text-muted, #666); font-size: 0.875em; }
				.dc-apply input, .dc-apply select, .dc-apply textarea {
					display: block;
					margin-top: 0.35rem;
					padding: 0.55rem 0.7rem;
					width: 100%;
					box-sizing: border-box;
					background: var(--surface, #fff);
					color: var(--text, #111);
					border: 1px solid var(--border-strong, #d4d4d8);
					border-radius: var(--radius, 4px);
					font: inherit;
				}
				.dc-apply textarea { resize: vertical; }
				.dc-apply [aria-invalid="true"] { border-color: var(--ember, #a00); }
				.dc-apply__error { display: block; margin: 0.35rem 0 0; color: var(--ember, #a00); font-size: 0.9em; }
				.dc-apply button {
					min-height: 44px;
					margin-top: 0.25rem;
					padding: 0.65rem 1.5rem;
					background: var(--accent, var(--gold, #111));
					color: var(--accent-on, #fff);
					border: 1px solid transparent;
					border-radius: var(--radius, 4px);
					cursor: pointer;
					font: inherit;
					font-weight: 600;
				}
				.dc-apply button:disabled { opacity: 0.6; cursor: not-allowed; }
				.dc-apply__trap { position: absolute; left: -10000px; width: 1px; height: 1px; overflow: hidden; }
				.dc-apply__done { display: flex; flex-direction: column; gap: 0.25rem; padding: 1rem 1.25rem; border: 1px solid var(--success, #b8d9bf); background: var(--success-bg, rgba(76, 175, 120, 0.08)); border-radius: var(--radius, 4px); }
			`}</style>
		</div>
	);
}
