import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readManagementCredential } from "../src/auth.ts";
import {
	formatFooterStatus,
	getSessionCost,
	parseCredits,
	parseFreeQuota,
} from "../src/metrics.ts";
import {
	AuthFileSchema,
	CreditsResponseSchema,
	KeyResponseSchema,
	parseAuthFileJson,
	validateSchema,
} from "../src/schemas.ts";

function makeAuthFile(contents, mode = 0o600) {
	const directory = mkdtempSync(join(tmpdir(), "openrouter-auth-test-"));
	const path = join(directory, "auth.json");
	writeFileSync(path, contents, { mode });
	if (process.platform !== "win32") chmodSync(path, mode);
	return { directory, path };
}

const entries = [
	{ type: "message", message: { role: "assistant", usage: { cost: { total: 0.1 } } } },
	{ type: "message", message: { role: "user", usage: { cost: { total: 50 } } } },
	{ type: "usage", usage: { cost: { total: 0.02 } } },
	{ type: "compaction", usage: { cost: { total: 0.03 } } },
];

test("auth JSON parser reports malformed JSON without echoing its contents", () => {
	assert.deepEqual(parseAuthFileJson("{"), { ok: false, errors: ["invalid JSON"] });
});

test("management credential reader returns only the validated key", (t) => {
	const file = makeAuthFile(JSON.stringify({
		openrouter: { type: "api_key", key: "inference" },
		"openrouter-management": { type: "api_key", key: "management" },
	}));
	t.after(() => rmSync(file.directory, { recursive: true, force: true }));
	assert.deepEqual(readManagementCredential(file.path), { key: "management" });
});

test("management credential reader reports schema and file-permission errors", (t) => {
	const invalid = makeAuthFile(JSON.stringify({
		"openrouter-management": { type: "oauth", key: "not-logged" },
	}));
	const open = makeAuthFile(JSON.stringify({
		"openrouter-management": { type: "api_key", key: "management" },
	}), 0o640);
	t.after(() => {
		rmSync(invalid.directory, { recursive: true, force: true });
		rmSync(open.directory, { recursive: true, force: true });
	});
	assert.match(readManagementCredential(invalid.path).error, /openrouter-management.type/);
	if (process.platform !== "win32") {
		assert.match(readManagementCredential(open.path).error, /chmod 600/);
	}
});

test("auth schema validates the dedicated management credential and permits other providers", () => {
	assert.equal(validateSchema(AuthFileSchema, {
		openrouter: { type: "api_key", key: "inference" },
		"openrouter-management": { type: "api_key", key: "management" },
	}).ok, true);

	const invalid = validateSchema(AuthFileSchema, {
		"openrouter-management": { type: "api_key", key: "" },
	});
	assert.equal(invalid.ok, false);
	if (!invalid.ok) assert.match(invalid.errors.join("; "), /openrouter-management.key/);
	assert.equal(parseAuthFileJson(JSON.stringify({ "openrouter-management": { type: "oauth", key: "token" } })).ok, false);
});

test("free quota schema returns used, limit, and remaining requests", () => {
	const response = validateSchema(KeyResponseSchema, {
		data: { free_model_daily_requests: { used: 55, limit: 1000 } },
	});
	assert.equal(response.ok, true);
	if (response.ok) assert.deepEqual(parseFreeQuota(response.value.data.free_model_daily_requests), {
		used: 55,
		limit: 1000,
		remaining: 945,
	});
});

test("invalid quota response reports a schema error instead of zero", () => {
	const response = validateSchema(KeyResponseSchema, {
		data: { free_model_daily_requests: { used: "55", limit: 1000 } },
	});
	assert.equal(response.ok, false);
});

test("credits schema reports account spend and remaining balance", () => {
	const response = validateSchema(CreditsResponseSchema, {
		data: { total_credits: 14, total_usage: 0.68 },
	});
	assert.equal(response.ok, true);
	if (response.ok) assert.deepEqual(parseCredits(response.value.data), {
		spent: 0.68,
		remaining: 13.32,
	});
});

test("session cost sums assistant and standalone usage, not user messages", () => {
	assert.ok(Math.abs(getSessionCost(entries) - 0.15) < 1e-10);
	assert.equal(getSessionCost([{ type: "message", message: { role: "user" } }]), undefined);
});

test("footer exposes loading and error states without replacing reported stats", () => {
	const stats = { accountSpent: 0.68, accountCredits: 13.32, freeQuota: { used: 55, limit: 1000, remaining: 945 } };
	assert.match(formatFooterStatus("loading", stats, 0.15), /OR \(loading\)/);
	assert.match(formatFooterStatus("error", stats, 0.15), /OR \(error\)/);
	assert.match(formatFooterStatus("ready", stats, 0.15), /free 55\/1000/);
});
