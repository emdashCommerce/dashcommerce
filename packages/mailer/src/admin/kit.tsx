import { API_BASE, apiFetch } from "@emdash-cms/admin";
import {
	type AnchorHTMLAttributes,
	type ButtonHTMLAttributes,
	type CSSProperties,
	type InputHTMLAttributes,
	type ReactNode,
	type SelectHTMLAttributes,
	useId,
} from "react";
import { T, TONES } from "./theme";

const PLUGIN_ID = "dashcommerce-mailer";

function pluginRoute(path: string): string {
	const trimmed = path.replace(/^\/+/, "");
	return `${API_BASE}/plugins/${PLUGIN_ID}/${trimmed}`;
}

async function parse<T>(res: Response): Promise<T> {
	if (!res.ok) {
		let message = `Request failed with ${res.status}`;
		try {
			const body = (await res.clone().json()) as { error?: unknown; message?: unknown };
			if (typeof body.message === "string" && body.message.trim()) message = body.message.trim();
			else if (typeof body.error === "string" && body.error.trim()) message = body.error.trim();
			else if (body.error && typeof body.error === "object") {
				const nested = (body.error as { message?: unknown }).message;
				if (typeof nested === "string" && nested.trim()) message = nested.trim();
			}
		} catch {
			/* keep fallback */
		}
		throw new Error(message);
	}
	const body = (await res.json()) as Record<string, unknown> | null;
	if (body && typeof body === "object" && "data" in body && body.data !== undefined) {
		return body.data as T;
	}
	return body as T;
}

export interface PluginAPI {
	get<T = unknown>(path: string): Promise<T>;
	put<T = unknown>(path: string, body?: unknown): Promise<T>;
	post<T = unknown>(path: string, body?: unknown): Promise<T>;
}

const api: PluginAPI = {
	async get<T>(path: string): Promise<T> {
		return parse<T>(await apiFetch(pluginRoute(path)));
	},
	async put<T>(path: string, body?: unknown): Promise<T> {
		return parse<T>(
			await apiFetch(pluginRoute(path), {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: body === undefined ? "{}" : JSON.stringify(body),
			}),
		);
	},
	async post<T>(path: string, body?: unknown): Promise<T> {
		return parse<T>(
			await apiFetch(pluginRoute(path), {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: body === undefined ? "{}" : JSON.stringify(body),
			}),
		);
	},
};

export function usePluginAPI(): PluginAPI {
	return api;
}

export function Card({ title, children }: { title?: ReactNode; children?: ReactNode }) {
	return (
		<section
			style={{
				border: `1px solid ${T.hairline}`,
				borderRadius: 8,
				padding: "1rem 1.25rem",
				backgroundColor: T.surface,
				color: T.text,
				boxShadow: T.shadowSm,
				marginBottom: "1rem",
			}}
		>
			{title && (
				<header
					style={{
						marginBottom: "0.75rem",
						fontSize: "1rem",
						fontWeight: 600,
						color: T.text,
					}}
				>
					{title}
				</header>
			)}
			{children}
		</section>
	);
}

export function Button({
	variant = "secondary",
	style,
	children,
	type = "button",
	disabled,
	...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" }) {
	const palette: CSSProperties =
		variant === "primary"
			? {
					backgroundColor: T.primaryBg,
					color: T.primaryFg,
					borderColor: T.primaryBg,
					WebkitTextFillColor: T.primaryFg,
				}
			: {
					backgroundColor: T.surfaceSunken,
					color: T.text,
					borderColor: T.border,
					WebkitTextFillColor: T.text,
				};
	return (
		<button
			{...rest}
			type={type}
			disabled={disabled}
			style={{
				appearance: "none",
				WebkitAppearance: "none",
				border: "1px solid",
				borderRadius: 6,
				padding: "8px 14px",
				fontSize: "0.95em",
				fontWeight: 500,
				lineHeight: 1.3,
				cursor: disabled ? "not-allowed" : "pointer",
				opacity: disabled ? 0.5 : 1,
				...palette,
				...style,
			}}
		>
			{children}
		</button>
	);
}

export function ExternalLink({
	href,
	children,
	style,
	...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
	return (
		<a
			{...rest}
			href={href}
			target="_blank"
			rel="noopener noreferrer"
			style={{ color: T.link, textDecoration: "underline", ...style }}
		>
			{children}
		</a>
	);
}

/** Same-origin admin page. Do not open in a new tab. */
export function AdminLink({
	href,
	children,
	style,
	...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
	return (
		<a {...rest} href={href} style={{ color: T.link, textDecoration: "underline", ...style }}>
			{children}
		</a>
	);
}

export function Input({
	label,
	style,
	...rest
}: InputHTMLAttributes<HTMLInputElement> & { label?: string }) {
	const input = (
		<input
			{...rest}
			style={{
				appearance: "none",
				border: `1px solid ${T.border}`,
				borderRadius: 6,
				padding: "6px 10px",
				fontSize: "0.95em",
				width: "100%",
				boxSizing: "border-box",
				backgroundColor: T.inputBg,
				color: T.inputFg,
				...style,
			}}
		/>
	);
	if (!label) return input;
	return (
		<div
			style={{
				display: "flex",
				flexDirection: "column",
				gap: 4,
				margin: "0.5rem 0",
				fontSize: "0.85em",
				color: T.label,
			}}
		>
			<span>{label}</span>
			{input}
		</div>
	);
}

export function Select({
	label,
	options,
	style,
	children,
	...rest
}: SelectHTMLAttributes<HTMLSelectElement> & {
	label?: string;
	options?: Array<{ value: string; label: string }>;
}) {
	const select = (
		<select
			{...rest}
			style={{
				border: `1px solid ${T.border}`,
				borderRadius: 6,
				padding: "6px 10px",
				fontSize: "0.95em",
				backgroundColor: T.inputBg,
				color: T.inputFg,
				width: "100%",
				...style,
			}}
		>
			{options
				? options.map((o) => (
						<option key={o.value} value={o.value}>
							{o.label}
						</option>
					))
				: children}
		</select>
	);
	if (!label) return select;
	return (
		<div
			style={{
				display: "flex",
				flexDirection: "column",
				gap: 4,
				margin: "0.5rem 0",
				fontSize: "0.85em",
				color: T.label,
			}}
		>
			<span>{label}</span>
			{select}
		</div>
	);
}

export function Alert({
	type = "info",
	title,
	children,
}: {
	type?: "info" | "success" | "warning" | "error";
	title?: ReactNode;
	children?: ReactNode;
}) {
	const c = TONES[type === "error" ? "error" : type] ?? TONES.info;
	return (
		<div
			role={type === "error" ? "alert" : "status"}
			style={{
				padding: "0.75rem 1rem",
				backgroundColor: c.bg,
				border: `1px solid ${c.border}`,
				color: c.fg,
				borderRadius: 6,
				margin: "0.75rem 0",
			}}
		>
			{title && <div style={{ fontWeight: 600, marginBottom: 4 }}>{title}</div>}
			{children}
		</div>
	);
}

export function Loading({ label = "Loading…" }: { label?: string }) {
	return <p style={{ color: T.textSubtle, padding: "1rem 0" }}>{label}</p>;
}

export function FormField({
	label,
	description,
	error,
	children,
}: {
	label?: ReactNode;
	description?: ReactNode;
	error?: ReactNode;
	children: ReactNode;
}) {
	const id = useId();
	return (
		<div style={{ display: "flex", flexDirection: "column", gap: 4, margin: "0.5rem 0" }}>
			{label && (
				<label htmlFor={id} style={{ fontSize: "0.85em", color: T.label, fontWeight: 500 }}>
					{label}
				</label>
			)}
			{children}
			{description && !error && (
				<p style={{ fontSize: "0.78em", color: T.textSubtle, margin: "2px 0 0" }}>{description}</p>
			)}
			{error && (
				<p
					role="alert"
					style={{ fontSize: "0.78em", color: T.danger, margin: "2px 0 0", fontWeight: 500 }}
				>
					{error}
				</p>
			)}
		</div>
	);
}
