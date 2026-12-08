import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { expect, test } from "vitest";
import { registerOpenRouterStatsExtension } from "../src/index.ts";

type MockHandler = (event: unknown, ctx: ExtensionContext) => unknown;

function makeAuthFile(value: Record<string, unknown>): { home: string; authFile: string } {
	const home = mkdtempSync(join(tmpdir(), "openrouter-extension-test-"));
	const authDir = join(home, ".pi", "agent");
	mkdirSync(authDir, { recursive: true });
	const authFile = join(authDir, "auth.json");
	writeFileSync(authFile, JSON.stringify(value), { mode: 0o600 });
	if (process.platform !== "win32") chmodSync(authFile, 0o600);
	return { home, authFile };
}

function mockPi(authFile: string, handlers: Map<string, MockHandler>): void {
	const pi: ExtensionAPI = {
		on: (name: string, handler: MockHandler) => {
			handlers.set(name, handler);
			return () => {};
		},
		registerCommand: () => {},
	} as unknown as ExtensionAPI;
	registerOpenRouterStatsExtension(pi, authFile);
}

function makeContext(
	statuses: string[],
	notifications: Array<{ message: string; level: string }>,
): ExtensionContext {
	return {
		hasUI: true,
		model: { provider: "openrouter" },
		modelRegistry: { getApiKeyForProvider: async () => "inference-placeholder" },
		sessionManager: {
			getSessionId: () => "test-session",
			getBranch: () => [{ type: "message", message: { role: "assistant", usage: { cost: { total: 0.1 } } } }],
		},
		ui: {
			setStatus: (_key: string, status: string | undefined) => {
				if (status !== undefined) statuses.push(status);
			},
			notify: (message: string, level: string) => notifications.push({ message, level }),
		},
	} as unknown as ExtensionContext;
}

test("auth schema errors appear once in the Pi output and as a short footer state", async () => {
	const file = makeAuthFile({
		"openrouter-management": { type: "oauth", key: "not-a-secret" },
	});
	const originalFetch = globalThis.fetch;
	const statuses: string[] = [];
	const notifications: Array<{ message: string; level: string }> = [];
	globalThis.fetch = async () =>
		new Response(
			JSON.stringify({
				data: { free_model_daily_requests: { used: 55, limit: 1000 } },
			}),
			{ status: 200 },
		) as Response;

	try {
		const handlers = new Map<string, MockHandler>();
		mockPi(file.authFile, handlers);
		const ctx = makeContext(statuses, notifications);
		const sessionStart = handlers.get("session_start");
		expect(sessionStart).toBeDefined();
		sessionStart?.({}, ctx);
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(statuses.at(-1)).toMatch(/^OR \(error\)/);
		expect(notifications).toHaveLength(1);
		expect(notifications[0].level).toBe("error");
		expect(notifications[0].message).toMatch(/openrouter-management.*type/);
		expect(notifications[0].message).not.toContain("not-a-secret");
		expect(notifications[0].message).not.toContain("\n");

		handlers.get("agent_settled")?.({}, ctx);
		await new Promise((resolve) => setTimeout(resolve, 30));
		expect(notifications).toHaveLength(1);
	} finally {
		globalThis.fetch = originalFetch;
		rmSync(file.home, { recursive: true, force: true });
	}
});

test("successful concurrent Effect refresh updates all footer metrics", async () => {
	const file = makeAuthFile({
		"openrouter-management": { type: "api_key", key: "management-placeholder" },
	});
	const originalFetch = globalThis.fetch;
	const statuses: string[] = [];
	const notifications: Array<{ message: string; level: string }> = [];
	const requests: string[] = [];
	globalThis.fetch = async (url) => {
		requests.push(String(url));
		const data = String(url).endsWith("/key")
			? { free_model_daily_requests: { used: 55, limit: 1000 } }
			: { total_credits: 14, total_usage: 0.68 };
		return new Response(JSON.stringify({ data }), { status: 200 }) as Response;
	};

	try {
		const handlers = new Map<string, MockHandler>();
		mockPi(file.authFile, handlers);
		const ctx = makeContext(statuses, notifications);
		handlers.get("session_start")?.({}, ctx);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(statuses.some((status) => status.includes("(loading)"))).toBe(true);
		expect(statuses.at(-1)).toMatch(/OR \| spent \$0\.68 \| session \$0\.10 \| credits \$13\.32 \| free 55\/1000/);
		expect(requests.some((url) => url.endsWith("/key"))).toBe(true);
		expect(requests.some((url) => url.endsWith("/credits"))).toBe(true);
		expect(notifications).toHaveLength(0);
	} finally {
		globalThis.fetch = originalFetch;
		rmSync(file.home, { recursive: true, force: true });
	}
});
