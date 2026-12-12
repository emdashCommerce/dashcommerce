import { useCallback, useEffect, useState } from "react";
import type { NewsletterProviderId } from "../settings";
import {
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
	enabled: boolean;
	provider: NewsletterProviderId;
	formEndpoint: string;
	webhookUrl: string;
	tags: string[];
	secrets: Record<string, SecretPreview>;
	updatedAt: string | null;
}

interface SettingsResponse {
	settings: PublicSettings | null;
	source: "admin" | "env" | "none";
	disabled: boolean;
	env: {
		provider?: NewsletterProviderId;
		formEndpoint?: string;
		webhookUrl?: string;
		configured: boolean;
	};
	encryption: { ready: boolean; envVar: string | null };
}

const PROVIDERS: Array<{ value: NewsletterProviderId; label: string }> = [
	{ value: "gudletter", label: "GudLetter" },
	{ value: "webhook", label: "Webhook" },
];

function sourceLabel(source: SettingsResponse["source"], disabled: boolean): string {
	if (disabled) return "Off (admin)";
	if (source === "admin") return "Admin settings";
	if (source === "env") return "Environment variables";
	return "Not configured";
}

export function NewsletterSettingsPage() {
	const api = usePluginAPI();
	const [payload, setPayload] = useState<SettingsResponse | null>(null);
	const [enabled, setEnabled] = useState(true);
	const [provider, setProvider] = useState<NewsletterProviderId>("gudletter");
	const [formEndpoint, setFormEndpoint] = useState("");
	const [webhookUrl, setWebhookUrl] = useState("");
	const [tags, setTags] = useState("");
	const [authHeader, setAuthHeader] = useState("");
	const [signingSecret, setSigningSecret] = useState("");
	const [loadError, setLoadError] = useState<string | null>(null);
	const [saveError, setSaveError] = useState<string | null>(null);
	const [saveOk, setSaveOk] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const [testing, setTesting] = useState(false);
	const [testOk, setTestOk] = useState(false);
	const [testMessage, setTestMessage] = useState<string | null>(null);

	const applyPayload = useCallback((next: SettingsResponse) => {
		setPayload(next);
		const s = next.settings;
		setEnabled(s ? s.enabled : true);
		setProvider(s?.provider ?? next.env.provider ?? "gudletter");
		setFormEndpoint(s?.formEndpoint || next.env.formEndpoint || "");
		setWebhookUrl(s?.webhookUrl || next.env.webhookUrl || "");
		setTags(s?.tags.join(", ") ?? "");
		setAuthHeader("");
		setSigningSecret("");
	}, []);

	const reload = useCallback(async () => {
		setLoadError(null);
		try {
			applyPayload(await api.get<SettingsResponse>("settings"));
		} catch (err) {
			setLoadError(err instanceof Error ? err.message : "Could not load newsletter settings.");
		}
	}, [api, applyPayload]);

	useEffect(() => {
		void reload();
	}, [reload]);

	async function save(): Promise<void> {
		setSaving(true);
		setSaveError(null);
		setSaveOk(null);
		try {
			const body: Record<string, unknown> = {
				enabled,
				provider,
				formEndpoint,
				webhookUrl,
				tags,
			};
			if (authHeader) body.authHeader = authHeader;
			if (signingSecret) body.signingSecret = signingSecret;
			const next = await api.put<SettingsResponse>("settings", body);
			applyPayload(next);
			setSaveOk("Settings saved.");
		} catch (err) {
			setSaveError(err instanceof Error ? err.message : "Save failed.");
		} finally {
			setSaving(false);
		}
	}

	async function testConnection(): Promise<void> {
		setTesting(true);
		setTestMessage(null);
		try {
			const result = await api.post<{ ok: boolean; error?: string; message?: string }>("test");
			setTestOk(result.ok);
			setTestMessage(result.message ?? result.error ?? (result.ok ? "Connected." : "Test failed."));
		} catch (err) {
			setTestOk(false);
			setTestMessage(err instanceof Error ? err.message : "Test failed.");
		} finally {
			setTesting(false);
		}
	}

	if (loadError) {
		return (
			<Card title="Newsletter">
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

	const secrets = payload.settings?.secrets ?? {};

	return (
		<div>
			<h1 style={{ fontSize: "1.25rem", margin: "0 0 0.5rem", color: T.textStrong }}>Newsletter</h1>
			<p style={{ color: T.textMuted, margin: "0 0 1.25rem", maxWidth: 640 }}>
				Collect footer signups through GudLetter or a webhook. Secrets are encrypted on the server.
				Leave a secret blank to keep the saved value.
			</p>

			<Card title="Active source">
				<p style={{ margin: 0 }}>
					<strong>{sourceLabel(payload.source, payload.disabled)}</strong>
				</p>
				{payload.env.configured && payload.source !== "env" && (
					<p style={{ color: T.textSubtle, margin: "0.5rem 0 0", fontSize: "0.9em" }}>
						Environment variables are also set (GUDLETTER_FORM_ENDPOINT or NEWSLETTER_WEBHOOK_URL).
					</p>
				)}
				{!payload.encryption.ready && (
					<Alert type="warning" title="Encryption key missing">
						Set DASHCOMMERCE_SECRET_KEY or EMDASH_AUTH_SECRET on the server before saving an auth
						header or signing secret. Env-var configuration still works.
					</Alert>
				)}
			</Card>

			<Card title="Provider">
				<label
					style={{
						display: "inline-flex",
						alignItems: "center",
						gap: 8,
						margin: "0.5rem 0 1rem",
						color: T.text,
					}}
				>
					<input
						type="checkbox"
						checked={enabled}
						onChange={(e) => {
							setEnabled(e.currentTarget.checked);
							setSaveOk(null);
						}}
					/>
					Collect signups
				</label>
				<FormField label="Provider">
					<Select
						value={provider}
						options={PROVIDERS}
						onChange={(e) => setProvider(e.currentTarget.value as NewsletterProviderId)}
					/>
				</FormField>
				{provider === "gudletter" && (
					<Alert type="info" title="GudLetter (Recommended)">
						<p style={{ margin: "0 0 0.5rem" }}>
							GudLetter lets you pay for emails sent rather than subscriber tiers, so growing your
							store list won&apos;t push you into a higher bracket. The free plan includes unlimited
							subscribers and 2,000 emails a month.
						</p>
						<p style={{ margin: "0 0 0.5rem", fontWeight: 600 }}>Connect in 3 steps:</p>
						<ol style={{ margin: 0, paddingLeft: "1.2rem" }}>
							<li>
								Create a free account at{" "}
								<ExternalLink href="https://gudletter.com">gudletter.com</ExternalLink> and set up a
								publication.
							</li>
							<li>
								Copy your publication&apos;s hosted form URL (it looks like{" "}
								<code>https://gudletter.com/f/&lt;id&gt;</code>).
							</li>
							<li>
								Paste it into Form endpoint below, save, and hit Test connection to verify it
								without adding a subscriber.
							</li>
						</ol>
					</Alert>
				)}
				{provider === "webhook" && (
					<Alert type="info" title="Webhook">
						POST {"{ email, name?, source?, metadata? }"} to any HTTPS URL. Use this for Loops,
						Beehiiv, Kit, n8n, Zapier, or a custom endpoint. Optional bearer token (Authorization)
						and signing secret (X-Webhook-Secret).
					</Alert>
				)}
				{provider === "gudletter" && (
					<FormField
						label="Form endpoint"
						description="Public form, for example https://gudletter.com/f/<id> or …/f/<id>/json."
					>
						<Input
							value={formEndpoint}
							onChange={(e) => setFormEndpoint(e.currentTarget.value)}
							placeholder="https://gudletter.com/f/…"
							autoComplete="off"
						/>
					</FormField>
				)}
				{provider === "webhook" && (
					<>
						<FormField
							label="Webhook URL"
							description="POST { email, name?, source?, metadata? } to this URL."
						>
							<Input
								value={webhookUrl}
								onChange={(e) => setWebhookUrl(e.currentTarget.value)}
								placeholder="https://hooks.example.com/list"
								autoComplete="off"
							/>
						</FormField>
						<FormField
							label="Auth header / bearer token"
							description={
								secrets.authHeader?.hasSecret
									? `Saved: ${secrets.authHeader.preview}`
									: "Optional. Sent as Authorization: Bearer …"
							}
						>
							<Input
								type="password"
								value={authHeader}
								onChange={(e) => setAuthHeader(e.currentTarget.value)}
								placeholder={secrets.authHeader?.preview ?? ""}
								autoComplete="off"
							/>
						</FormField>
						<FormField
							label="Signing secret"
							description={
								secrets.signingSecret?.hasSecret
									? `Saved: ${secrets.signingSecret.preview}`
									: "Optional. Sent as X-Webhook-Secret."
							}
						>
							<Input
								type="password"
								value={signingSecret}
								onChange={(e) => setSigningSecret(e.currentTarget.value)}
								placeholder={secrets.signingSecret?.preview ?? ""}
								autoComplete="off"
							/>
						</FormField>
					</>
				)}
				<FormField
					label="Default tags"
					description="Optional. Comma-separated. Added to subscribe metadata."
				>
					<Input
						value={tags}
						onChange={(e) => setTags(e.currentTarget.value)}
						placeholder="footer, website"
					/>
				</FormField>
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

			<Card title="Test connection">
				<p style={{ color: T.textMuted, fontSize: "0.9em", marginTop: 0 }}>
					GudLetter: GET the form JSON endpoint for a token (no subscriber is created). Webhook:
					checks that the URL is http(s).
				</p>
				{testMessage && (
					<Alert type={testOk ? "success" : "error"} title={testOk ? "Connected" : "Test failed"}>
						{testMessage}
					</Alert>
				)}
				<Button disabled={testing} onClick={() => void testConnection()}>
					{testing ? "Testing…" : "Test connection"}
				</Button>
			</Card>
		</div>
	);
}
