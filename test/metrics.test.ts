import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { Effect, Option, Result } from "effect";
import { expect, test } from "vitest";
import { loadManagementCredential } from "../src/auth.ts";
import {
	formatFooterStatus,
	getSessionCost,
	parseCredits,
	parseFreeQuota,
} from "../src/metrics.ts";
import {
	decodeAuthFile,
	decodeAuthFileJson,
	decodeCreditsResponse,
	decodeKeyResponse,
} from "../src/schemas.ts";

type MakeAuthFileResult = { directory: string; path: string };

function makeAuthFile(contents: string, mode = 0o600): MakeAuthFileResult {
	const directory = mkdtempSync(join(tmpdir(), "openrouter-auth-test-"));
	const path = join(directory, "auth.json");
	writeFileSync(path, contents, { mode });
	if (process.platform !== "win32") chmodSync(path, mode);
	return { directory, path };
}

test("auth JSON parser reports malformed JSON without echoing its contents", () => {
	const parsed = decodeAuthFileJson("{");
	expect(Result.isFailure(parsed)).toBe(true);
	if (Result.isFailure(parsed)) expect(parsed.failure).toBe("auth.json: invalid JSON");
});

test("management credential uses its validated entry and preserves other providers", async () => {
	const file = makeAuthFile(JSON.stringify({
		openrouter: { type: "api_key", key: "inference" },
		"openrouter-management": { type: "api_key", key: "management" },
	}));
	try {
		const result = await Effect.runPromise(Effect.result(loadManagementCredential(file.path)));
		expect(Result.isSuccess(result)).toBe(true);
		if (Result.isSuccess(result)) expect(result.success).toBe("management");
	} finally {
		rmSync(file.directory, { recursive: true, force: true });
	}
});

test("management credential returns precise schema and permission errors", async () => {
	const invalid = makeAuthFile(JSON.stringify({
		"openrouter-management": { type: "oauth", key: "not-logged" },
	}));
	const open = makeAuthFile(JSON.stringify({
		"openrouter-management": { type: "api_key", key: "management" },
	}), 0o640);
	try {
		const invalidResult = await Effect.runPromise(Effect.result(loadManagementCredential(invalid.path)));
		expect(Result.isFailure(invalidResult)).toBe(true);
		if (Result.isFailure(invalidResult)) expect(invalidResult.failure).toMatch(/openrouter-management.*type/);
		if (process.platform !== "win32") {
			const permissionResult = await Effect.runPromise(Effect.result(loadManagementCredential(open.path)));
			expect(Result.isFailure(permissionResult)).toBe(true);
			if (Result.isFailure(permissionResult)) expect(permissionResult.failure).toMatch(/chmod 600/);
		}
	} finally {
		rmSync(invalid.directory, { recursive: true, force: true });
		rmSync(open.directory, { recursive: true, force: true });
	}
});

test("auth schema validates the management key while ignoring other provider entries", () => {
	expect(Result.isSuccess(decodeAuthFile({
		openrouter: { type: "api_key", key: "inference" },
		"openrouter-management": { type: "api_key", key: "management" },
	}))).toBe(true);

	const invalid = decodeAuthFile({ "openrouter-management": { type: "api_key", key: " " } });
	expect(Result.isFailure(invalid)).toBe(true);
	if (Result.isFailure(invalid)) expect(invalid.failure).toMatch(/openrouter-management.*key/);
});

test("free quota schema returns used, limit, and remaining requests", () => {
	const response = decodeKeyResponse({
		data: { free_model_daily_requests: { used: 55, limit: 1000 } },
	});
	expect(Result.isSuccess(response)).toBe(true);
	if (Result.isSuccess(response)) {
		const quota = parseFreeQuota(Option.fromNullishOr(response.success.data.free_model_daily_requests));
		expect(Option.isSome(quota)).toBe(true);
		if (Option.isSome(quota)) {
			expect(quota.value).toEqual({ used: 55, limit: 1000, remaining: 945 });
		}
	}
});

test("invalid quota response reports a schema error instead of zero", () => {
	const response = decodeKeyResponse({ data: { free_model_daily_requests: { used: "55", limit: 1000 } } });
	expect(Result.isFailure(response)).toBe(true);
});

test("credits schema reports account spend and remaining balance", () => {
	const response = decodeCreditsResponse({ data: { total_credits: 14, total_usage: 0.68 } });
	expect(Result.isSuccess(response)).toBe(true);
	if (Result.isSuccess(response)) {
		const credits = parseCredits(response.success.data);
		expect(Option.isSome(credits.accountSpent)).toBe(true);
		expect(Option.isSome(credits.accountCredits)).toBe(true);
		if (Option.isSome(credits.accountSpent) && Option.isSome(credits.accountCredits)) {
			expect({ spent: credits.accountSpent.value, remaining: credits.accountCredits.value }).toEqual({
				spent: 0.68,
				remaining: 13.32,
			});
		}
	}
});

test("session cost sums assistant and standalone usage, not user messages", () => {
	const entries = [
		{ type: "message", message: { role: "assistant", usage: { cost: { total: 0.1 } } } },
		{ type: "message", message: { role: "user", usage: { cost: { total: 50 } } } },
		{ type: "usage", usage: { cost: { total: 0.02 } } },
		{ type: "compaction", usage: { cost: { total: 0.03 } } },
	] as SessionEntry[];
	const cost = getSessionCost(entries);
	expect(Option.isSome(cost)).toBe(true);
	if (Option.isSome(cost)) expect(Math.abs(cost.value - 0.15)).toBeLessThan(1e-10);
	expect(Option.isNone(getSessionCost([{ type: "message", message: { role: "user" } } as SessionEntry]))).toBe(true);
});

test("footer exposes loading and error states without replacing reported stats", () => {
	const stats = {
		accountSpent: Option.some(0.68),
		accountCredits: Option.some(13.32),
		freeQuota: Option.some({ used: 55, limit: 1000, remaining: 945 }),
	};
	const sessionSpent = Option.some(0.15);
	expect(formatFooterStatus("loading", stats, sessionSpent)).toMatch(/OR \(loading\)/);
	expect(formatFooterStatus("error", stats, sessionSpent)).toMatch(/OR \(error\)/);
	expect(formatFooterStatus("ready", stats, sessionSpent)).toMatch(/free 55\/1000/);
});

