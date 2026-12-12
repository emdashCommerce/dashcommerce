/**
 * AWS Signature Version 4 (Web Crypto). Used by the SES adapter so the
 * mailer has no AWS SDK dependency and still runs on Workers.
 */

const encoder = new TextEncoder();

function hex(buffer: ArrayBuffer): string {
	return [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(data: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", encoder.encode(data));
	return hex(digest);
}

function asArrayBuffer(key: ArrayBuffer | Uint8Array): ArrayBuffer {
	if (key instanceof Uint8Array) {
		return key.buffer.slice(key.byteOffset, key.byteOffset + key.byteLength) as ArrayBuffer;
	}
	return key;
}

async function hmac(key: ArrayBuffer | Uint8Array, data: string): Promise<ArrayBuffer> {
	const cryptoKey = await crypto.subtle.importKey(
		"raw",
		asArrayBuffer(key),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	return crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(data));
}

function amzDate(now: Date): { amzDate: string; dateStamp: string } {
	const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
	return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

export interface SigV4Input {
	method: string;
	url: string;
	region: string;
	service: string;
	accessKeyId: string;
	secretAccessKey: string;
	sessionToken?: string;
	body: string;
	now?: Date;
}

export async function signAwsRequest(input: SigV4Input): Promise<Record<string, string>> {
	const url = new URL(input.url);
	const { amzDate: datetime, dateStamp } = amzDate(input.now ?? new Date());
	const payloadHash = await sha256Hex(input.body);
	const headers: Record<string, string> = {
		host: url.host,
		"content-type": "application/json",
		"x-amz-date": datetime,
		"x-amz-content-sha256": payloadHash,
	};
	if (input.sessionToken) headers["x-amz-security-token"] = input.sessionToken;

	const signedHeaderNames = Object.keys(headers).sort();
	const canonicalHeaders = signedHeaderNames
		.map((name) => `${name}:${headers[name]?.trim() ?? ""}\n`)
		.join("");
	const signedHeaders = signedHeaderNames.join(";");
	const canonicalQuery = [...url.searchParams.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
		.join("&");
	const canonicalRequest = [
		input.method.toUpperCase(),
		url.pathname || "/",
		canonicalQuery,
		canonicalHeaders,
		signedHeaders,
		payloadHash,
	].join("\n");

	const credentialScope = `${dateStamp}/${input.region}/${input.service}/aws4_request`;
	const stringToSign = [
		"AWS4-HMAC-SHA256",
		datetime,
		credentialScope,
		await sha256Hex(canonicalRequest),
	].join("\n");

	const kDate = await hmac(encoder.encode(`AWS4${input.secretAccessKey}`), dateStamp);
	const kRegion = await hmac(kDate, input.region);
	const kService = await hmac(kRegion, input.service);
	const kSigning = await hmac(kService, "aws4_request");
	const signature = hex(await hmac(kSigning, stringToSign));

	headers.authorization = `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
	return headers;
}
