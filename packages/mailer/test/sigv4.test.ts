import { describe, expect, it } from "bun:test";
import { signAwsRequest } from "../src/aws-sigv4";

describe("signAwsRequest", () => {
	it("is stable for a frozen clock", async () => {
		const headers = await signAwsRequest({
			method: "POST",
			url: "https://email.us-east-1.amazonaws.com/v2/email/outgoing-emails",
			region: "us-east-1",
			service: "ses",
			accessKeyId: "AKID",
			secretAccessKey: "secret",
			body: "{}",
			now: new Date("2020-01-01T00:00:00.000Z"),
		});
		expect(headers["x-amz-date"]).toBe("20200101T000000Z");
		expect(headers.authorization).toContain("Credential=AKID/20200101/us-east-1/ses/aws4_request");
		expect(headers.authorization).toMatch(/Signature=[0-9a-f]{64}$/);
		expect(headers["x-amz-content-sha256"]).toHaveLength(64);
	});

	it("includes the session token header when provided", async () => {
		const headers = await signAwsRequest({
			method: "POST",
			url: "https://email.us-east-1.amazonaws.com/v2/email/outgoing-emails",
			region: "us-east-1",
			service: "ses",
			accessKeyId: "AKID",
			secretAccessKey: "secret",
			sessionToken: "token",
			body: "{}",
			now: new Date("2020-01-01T00:00:00.000Z"),
		});
		expect(headers["x-amz-security-token"]).toBe("token");
		expect(headers.authorization).toContain("x-amz-security-token");
	});
});
