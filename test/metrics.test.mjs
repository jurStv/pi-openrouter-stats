import assert from "node:assert/strict";
import test from "node:test";
import {
	formatFooterStatus,
	getSessionCost,
	parseCredits,
	parseFreeQuota,
} from "../src/metrics.ts";

const entries = [
	{ type: "message", message: { role: "assistant", usage: { cost: { total: 0.1 } } } },
	{ type: "message", message: { role: "user", usage: { cost: { total: 50 } } } },
	{ type: "usage", usage: { cost: { total: 0.02 } } },
	{ type: "compaction", usage: { cost: { total: 0.03 } } },
];

test("free quota parses used, limit, and remaining requests", () => {
	assert.deepEqual(parseFreeQuota({ free_model_daily_requests: { used: 55, limit: 1000 } }), {
		used: 55,
		limit: 1000,
		remaining: 945,
	});
});

test("invalid quota data is unavailable instead of reported as zero", () => {
	assert.equal(parseFreeQuota({ free_model_daily_requests: { used: "55", limit: 1000 } }), undefined);
});

test("credits report account spend and remaining balance", () => {
	assert.deepEqual(parseCredits({ total_credits: 14, total_usage: 0.68 }), {
		spent: 0.68,
		remaining: 13.32,
	});
	assert.equal(parseCredits({ total_credits: 14 }), undefined);
});

test("session cost sums assistant and standalone usage, not user messages", () => {
	assert.ok(Math.abs(getSessionCost(entries) - 0.15) < 1e-10);
	assert.equal(getSessionCost([{ type: "message", message: { role: "user" } }]), undefined);
});

test("footer exposes loading and error states without replacing reported stats", () => {
	const stats = { accountSpent: 0.68, accountCredits: 13.32, freeQuota: { used: 55, limit: 1000, remaining: 945 } };
	assert.match(formatFooterStatus("loading", stats, 0.15), /Loading/);
	assert.match(formatFooterStatus("error", stats, 0.15), /Error/);
	assert.match(formatFooterStatus("ready", stats, 0.15), /free 55\/1000/);
});
