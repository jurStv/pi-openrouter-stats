import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { registerOpenRouterStatsExtension } from "../src/index.ts";

test("auth schema errors appear once in the Pi output and as a short footer state", async (t) => {
	const home = mkdtempSync(join(tmpdir(), "openrouter-extension-test-"));
	const authDir = join(home, ".pi", "agent");
	mkdirSync(authDir, { recursive: true });
	const authFile = join(authDir, "auth.json");
	writeFileSync(authFile, JSON.stringify({
		"openrouter-management": { type: "oauth", key: "not-a-secret" },
	}), { mode: 0o600 });
	if (process.platform !== "win32") chmodSync(authFile, 0o600);
	t.after(() => rmSync(home, { recursive: true, force: true }));

	const originalFetch = globalThis.fetch;
	t.after(() => { globalThis.fetch = originalFetch; });
	const statuses = [];
	const notifications = [];
	const handlers = new Map();
	globalThis.fetch = async () => new Response(JSON.stringify({
		data: { free_model_daily_requests: { used: 55, limit: 1000 } },
	}), { status: 200 });

	registerOpenRouterStatsExtension({
		on: (name, handler) => handlers.set(name, handler),
		registerCommand: () => {},
	}, authFile);

	const ctx = {
		hasUI: true,
		model: { provider: "openrouter" },
		modelRegistry: { getApiKeyForProvider: async () => "inference-placeholder" },
		sessionManager: { getSessionId: () => "test-session", getBranch: () => [] },
		ui: {
			setStatus: (_key, status) => statuses.push(status),
			notify: (message, level) => notifications.push({ message, level }),
		},
	};

	handlers.get("session_start")({}, ctx);
	await new Promise((resolve) => setTimeout(resolve, 30));
	assert.match(statuses.at(-1), /^OR \(error\)/);
	assert.equal(notifications.length, 1);
	assert.equal(notifications[0].level, "error");
	assert.match(notifications[0].message, /openrouter-management\.type/);
	assert.equal(notifications[0].message.includes("not-a-secret"), false);
	assert.equal(notifications[0].message.includes("\n"), false);

	handlers.get("agent_settled")({}, ctx);
	await new Promise((resolve) => setTimeout(resolve, 30));
	assert.equal(notifications.length, 1, "same error should not spam the TUI");
});
