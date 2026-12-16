import { useCallback, useEffect, useState } from "react";
import type { MailerProviderId } from "../types";
import {
	AdminLink,
	Alert,
	Button,
	Card,
	ExternalLink,
	FormField,
	Input,
	Loading,
	Select,
	usePluginAPI,
} from "./kit";
import { T } from "./theme";

interface SecretPreview {
	hasSecret: boolean;
	preview: string | null;
}

interface PublicSettings {
	provider: MailerProviderId;
	fromName: string;
	fromEmail: string;
	messageStream: string;
	region: string;
	configurationSet: string;
	host: string;
	port: number | null;
	user: string;
	secure: boolean;
	secrets: Record<string, SecretPreview>;
	updatedAt: string | null;
}

interface SettingsResponse {
	settings: PublicSettings | null;
	source: "admin" | "env" | "console";
	provider: MailerProviderId;
	from: string | null;
	configured: boolean;
	env: {
		provider?: MailerProviderId;
		from?: string;
		hasResendKey: boolean;
		hasPostmarkToken: boolean;
		hasSesKeys: boolean;
		hasSmtp: boolean;
		configured: boolean;
	};
	encryption: { ready: boolean; envVar: string | null };
	emdash?: {
		pluginId: string;
		hook: string;
		settingsPath: string;
	};
	ok?: boolean;
	error?: string;
	message?: string;
	errors?: Record<string, string>;
}

const PROVIDERS: Array<{ value: MailerProviderId; label: string }> = [
	{ value: "resend", label: "Resend" },
	{ value: "postmark", label: "Postmark" },
	{ value: "ses", label: "Amazon SES" },
	{ value: "smtp", label: "SMTP" },
	{ value: "console", label: "Console (log only)" },
];

type Draft = {
	provider: MailerProviderId;
	fromName: string;
	fromEmail: string;
	messageStream: string;
	region: string;
	configurationSet: string;
	host: string;
	port: string;
	user: string;
	secure: boolean;
	apiKey: string;
	serverToken: string;
	accessKeyId: string;
	secretAccessKey: string;
	smtpUrl: string;
	pass: string;
};

const EMPTY: Draft = {
	provider: "resend",
	fromName: "",
	fromEmail: "",
	messageStream: "",
	region: "",
	configurationSet: "",
	host: "",
	port: "",
	user: "",
	secure: false,
	apiKey: "",
	serverToken: "",
	accessKeyId: "",
	secretAccessKey: "",
	smtpUrl: "",
	pass: "",
};

function draftFrom(saved: PublicSettings | null, envFrom: string | null): Draft {
	if (!saved) {
		return { ...EMPTY, fromEmail: envFrom ?? "" };
	}
	return {
		provider: saved.provider,
		fromName: saved.fromName,
		fromEmail: saved.fromEmail,
		messageStream: saved.messageStream,
		region: saved.region,
		configurationSet: saved.configurationSet,
		host: saved.host,
		port: saved.port != null ? String(saved.port) : "",
		user: saved.user,
		secure: saved.secure,
		apiKey: "",
		serverToken: "",
		accessKeyId: "",
		secretAccessKey: "",
		smtpUrl: "",
		pass: "",
	};
}

function sourceLabel(source: SettingsResponse["source"]): string {
	if (source === "admin") return "Admin settings";
	if (source === "env") return "Environment variables";
	return "Console (nothing is delivered)";
}

function ProviderHelp({ provider }: { provider: MailerProviderId }) {
	const body = {
		resend: (
			<>
				API keys come from <ExternalLink href="https://resend.com">resend.com</ExternalLink>.
			</>
		),
		postmark: (
			<>
				Server tokens come from{" "}
				<ExternalLink href="https://postmarkapp.com">postmarkapp.com</ExternalLink>.
			</>
		),
		ses: (
			<>
				IAM access keys come from{" "}
				<ExternalLink href="https://aws.amazon.com/ses/">Amazon SES</ExternalLink>. Use a key that
				can send in the region below.
			</>
		),
		smtp: (
			<>
				Use your host&apos;s SMTP URL, or host / port / user / password. SMTP needs nodemailer on
				Node and does not run on Cloudflare Workers.
			</>
		),
		console: <>Logs the message on the server. Nothing is delivered.</>,
	}[provider];
	return <p style={{ color: T.textMuted, fontSize: "0.9em", margin: "0 0 0.75rem" }}>{body}</p>;
}

export function MailerSettingsPage() {
	const api = usePluginAPI();
	const [payload, setPayload] = useState<SettingsResponse | null>(null);
	const [draft, setDraft] = useState<Draft>(EMPTY);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [saveError, setSaveError] = useState<string | null>(null);
	const [saveOk, setSaveOk] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const [testTo, setTestTo] = useState("");
	const [testing, setTesting] = useState(false);
	const [testMessage, setTestMessage] = useState<string | null>(null);
	const [testOk, setTestOk] = useState(false);

	const reload = useCallback(async () => {
		setLoadError(null);
		try {
			const next = await api.get<SettingsResponse>("settings");
			setPayload(next);
			setDraft(draftFrom(next.settings, next.from));
		} catch (err) {
			setLoadError(err instanceof Error ? err.message : "Could not load mailer settings.");
		}
	}, [api]);

	useEffect(() => {
		void reload();
	}, [reload]);

	function setField<K extends keyof Draft>(key: K, value: Draft[K]) {
		setDraft((d) => ({ ...d, [key]: value }));
		setSaveOk(null);
	}

	async function save(): Promise<void> {
		setSaving(true);
		setSaveError(null);
		setSaveOk(null);
		try {
			const body: Record<string, unknown> = {
				provider: draft.provider,
				fromName: draft.fromName,
				fromEmail: draft.fromEmail,
				messageStream: draft.messageStream,
				region: draft.region,
				configurationSet: draft.configurationSet,
				host: draft.host,
				port: draft.port === "" ? null : Number(draft.port),
				user: draft.user,
				secure: draft.secure,
			};
			if (draft.apiKey) body.apiKey = draft.apiKey;
			if (draft.serverToken) body.serverToken = draft.serverToken;
			if (draft.accessKeyId) body.accessKeyId = draft.accessKeyId;
			if (draft.secretAccessKey) body.secretAccessKey = draft.secretAccessKey;
			if (draft.smtpUrl) body.smtpUrl = draft.smtpUrl;
			if (draft.pass) body.pass = draft.pass;
			const next = await api.put<SettingsResponse>("settings", body);
			setPayload(next);
			setDraft(draftFrom(next.settings, next.from));
			setSaveOk("Settings saved.");
		} catch (err) {
			setSaveError(err instanceof Error ? err.message : "Save failed.");
		} finally {
			setSaving(false);
		}
	}

	async function sendTest(): Promise<void> {
		setTesting(true);
		setTestMessage(null);
		try {
			const result = await api.post<{
				ok: boolean;
				message?: string;
				error?: string;
				delivered?: boolean;
			}>("test", { to: testTo });
			setTestOk(result.ok);
			setTestMessage(result.message ?? result.error ?? (result.ok ? "Sent." : "Send failed."));
		} catch (err) {
			setTestOk(false);
			setTestMessage(err instanceof Error ? err.message : "Send failed.");
		} finally {
			setTesting(false);
		}
	}

	if (loadError) {
		return (
			<Card title="Mailer">
				<Alert type="error" title="Could not load settings">
					{loadError}
				</Alert>
				<Button variant="primary" onClick={() => void reload()}>
					Retry
				</Button>
			</Card>
		);
	}
	if (!payload) return <Loading />;

	const provider = draft.provider;
	const secrets = payload.settings?.secrets ?? {};

	return (
		<div>
			<h1 style={{ fontSize: "1.25rem", margin: "0 0 0.5rem", color: T.textStrong }}>Mailer</h1>
			<p style={{ color: T.textMuted, margin: "0 0 1.25rem", maxWidth: 640 }}>
				Choose who sends receipts and other store email. Keys are encrypted on the server. Leave a
				secret blank to keep the saved value.
			</p>

			<Card title="EmDash email">
				{payload.configured ? (
					<Alert type="success" title="Configured">
						{sourceLabel(payload.source)}
						{payload.provider ? ` · ${payload.provider}` : ""}
						{payload.from ? ` · from ${payload.from}` : ""}. Magic links, invites, and password
						resets use this plugin when it is selected in Settings.
					</Alert>
				) : (
					<Alert type="warning" title="Not configured">
						Messages are logged on the server until you choose a provider below or set env vars.
						Then select this plugin in Settings if it is not already the active provider.
					</Alert>
				)}
				<p style={{ color: T.textMuted, margin: "0.75rem 0 0", maxWidth: 640 }}>
					Email is managed by DashCommerce Mailer. EmDash lists this plugin as{" "}
					<code>{payload.emdash?.pluginId ?? "dashcommerce-mailer"}</code> under{" "}
					<AdminLink href={payload.emdash?.settingsPath ?? "/_emdash/admin/settings/email"}>
						Settings {">"} Email
					</AdminLink>
					. Select it so EmDash auth mail uses this transport.
				</p>
			</Card>

			<Card title="Active source">
				<p style={{ margin: 0 }}>
					<strong>{sourceLabel(payload.source)}</strong>
					{payload.provider ? ` · ${payload.provider}` : ""}
					{payload.from ? ` · from ${payload.from}` : ""}
				</p>
				{payload.env.configured && payload.source !== "env" && (
					<p style={{ color: T.textSubtle, margin: "0.5rem 0 0", fontSize: "0.9em" }}>
						Environment variables are also set. Admin settings take priority when they can send.
					</p>
				)}
				{!payload.encryption.ready && (
					<Alert type="warning" title="Encryption key missing">
						Set DASHCOMMERCE_SECRET_KEY or EMDASH_AUTH_SECRET on the server before saving API keys.
						Env-var configuration still works.
					</Alert>
				)}
				{payload.encryption.ready && payload.encryption.envVar && (
					<p style={{ color: T.textSubtle, margin: "0.5rem 0 0", fontSize: "0.9em" }}>
						Secrets are encrypted with {payload.encryption.envVar}.
					</p>
				)}
			</Card>

			<Card title="Provider">
				<FormField label="Provider" description="Resend is the usual choice for a new store.">
					<Select
						value={provider}
						options={PROVIDERS}
						onChange={(e) => setField("provider", e.currentTarget.value as MailerProviderId)}
					/>
				</FormField>
				<ProviderHelp provider={provider} />
				<FormField label="From name">
					<Input
						value={draft.fromName}
						onChange={(e) => setField("fromName", e.currentTarget.value)}
						placeholder="Shop"
					/>
				</FormField>
				<FormField
					label="From email"
					description="MAIL_FROM on the server is used if this is empty."
				>
					<Input
						value={draft.fromEmail}
						onChange={(e) => setField("fromEmail", e.currentTarget.value)}
						placeholder="noreply@example.com"
						autoComplete="off"
					/>
				</FormField>

				{provider === "resend" && (
					<FormField
						label="Resend API key"
						description={
							secrets.apiKey?.hasSecret ? `Saved: ${secrets.apiKey.preview}` : "Starts with re_"
						}
					>
						<Input
							type="password"
							value={draft.apiKey}
							onChange={(e) => setField("apiKey", e.currentTarget.value)}
							placeholder={secrets.apiKey?.preview ?? "re_…"}
							autoComplete="off"
						/>
					</FormField>
				)}

				{provider === "postmark" && (
					<>
						<FormField
							label="Server token"
							description={
								secrets.serverToken?.hasSecret ? `Saved: ${secrets.serverToken.preview}` : undefined
							}
						>
							<Input
								type="password"
								value={draft.serverToken}
								onChange={(e) => setField("serverToken", e.currentTarget.value)}
								placeholder={secrets.serverToken?.preview ?? ""}
								autoComplete="off"
							/>
						</FormField>
						<FormField label="Message stream" description="Defaults to outbound.">
							<Input
								value={draft.messageStream}
								onChange={(e) => setField("messageStream", e.currentTarget.value)}
								placeholder="outbound"
							/>
						</FormField>
					</>
				)}

				{provider === "ses" && (
					<>
						<FormField
							label="Access key ID"
							description={
								secrets.accessKeyId?.hasSecret ? `Saved: ${secrets.accessKeyId.preview}` : undefined
							}
						>
							<Input
								type="password"
								value={draft.accessKeyId}
								onChange={(e) => setField("accessKeyId", e.currentTarget.value)}
								placeholder={secrets.accessKeyId?.preview ?? ""}
								autoComplete="off"
							/>
						</FormField>
						<FormField
							label="Secret access key"
							description={
								secrets.secretAccessKey?.hasSecret
									? `Saved: ${secrets.secretAccessKey.preview}`
									: undefined
							}
						>
							<Input
								type="password"
								value={draft.secretAccessKey}
								onChange={(e) => setField("secretAccessKey", e.currentTarget.value)}
								placeholder={secrets.secretAccessKey?.preview ?? ""}
								autoComplete="off"
							/>
						</FormField>
						<FormField label="Region">
							<Input
								value={draft.region}
								onChange={(e) => setField("region", e.currentTarget.value)}
								placeholder="us-east-1"
							/>
						</FormField>
						<FormField label="Configuration set" description="Optional.">
							<Input
								value={draft.configurationSet}
								onChange={(e) => setField("configurationSet", e.currentTarget.value)}
							/>
						</FormField>
					</>
				)}

				{provider === "smtp" && (
					<>
						<FormField
							label="SMTP URL"
							description={
								secrets.smtpUrl?.hasSecret
									? `Saved: ${secrets.smtpUrl.preview}. SMTP needs nodemailer on Node and does not run on Cloudflare Workers.`
									: "smtp://user:pass@host:587. SMTP needs nodemailer on Node and does not run on Cloudflare Workers."
							}
						>
							<Input
								type="password"
								value={draft.smtpUrl}
								onChange={(e) => setField("smtpUrl", e.currentTarget.value)}
								placeholder={secrets.smtpUrl?.preview ?? "smtp://"}
								autoComplete="off"
							/>
						</FormField>
						<p style={{ fontSize: "0.85em", color: T.textSubtle, margin: "0.75rem 0 0.25rem" }}>
							Or set host, port, user, and password instead of a URL.
						</p>
						<FormField label="Host">
							<Input value={draft.host} onChange={(e) => setField("host", e.currentTarget.value)} />
						</FormField>
						<FormField label="Port">
							<Input
								value={draft.port}
								onChange={(e) => setField("port", e.currentTarget.value)}
								placeholder="587"
							/>
						</FormField>
						<FormField label="User">
							<Input value={draft.user} onChange={(e) => setField("user", e.currentTarget.value)} />
						</FormField>
						<FormField
							label="Password"
							description={secrets.pass?.hasSecret ? `Saved: ${secrets.pass.preview}` : undefined}
						>
							<Input
								type="password"
								value={draft.pass}
								onChange={(e) => setField("pass", e.currentTarget.value)}
								placeholder={secrets.pass?.preview ?? ""}
								autoComplete="off"
							/>
						</FormField>
						<label
							style={{
								display: "inline-flex",
								alignItems: "center",
								gap: 8,
								marginTop: 8,
								color: T.text,
							}}
						>
							<input
								type="checkbox"
								checked={draft.secure}
								onChange={(e) => setField("secure", e.currentTarget.checked)}
							/>
							Use TLS (secure)
						</label>
					</>
				)}

				{saveError && (
					<Alert type="error" title="Save failed">
						{saveError}
					</Alert>
				)}
				{saveOk && (
					<Alert type="success" title="Saved">
						{saveOk}
					</Alert>
				)}
				<div style={{ marginTop: "1rem" }}>
					<Button variant="primary" disabled={saving} onClick={() => void save()}>
						{saving ? "Saving…" : "Save settings"}
					</Button>
				</div>
			</Card>

			<Card title="Send test email">
				<FormField label="Recipient">
					<Input
						type="email"
						value={testTo}
						onChange={(e) => setTestTo(e.currentTarget.value)}
						placeholder="you@example.com"
					/>
				</FormField>
				{testMessage && (
					<Alert type={testOk ? "success" : "error"} title={testOk ? "Test sent" : "Test failed"}>
						{testMessage}
					</Alert>
				)}
				<Button disabled={testing || !testTo.trim()} onClick={() => void sendTest()}>
					{testing ? "Sending…" : "Send test email"}
				</Button>
			</Card>
		</div>
	);
}
