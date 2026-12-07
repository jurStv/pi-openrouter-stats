import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	CONFIG_DIR_NAME,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
	formatFooterStatus,
	formatUsd,
	getSessionCost,
	parseCredits,
	parseFreeQuota,
	type RemoteState,
	type UsageStats,
} from "./metrics.ts";

const OPENROUTER_PROVIDER = "openrouter";
const MANAGEMENT_AUTH_ENTRY = "openrouter-management";
const STATUS_KEY = "openrouter-session-stats";
const REFRESH_TIMEOUT_MS = 8_000;
const AUTH_FILE = join(homedir(), CONFIG_DIR_NAME, "agent", "auth.json");
const API_BASE = "https://openrouter.ai/api/v1";

type JsonObject = Record<string, unknown>;
type ManagementCredential = { key?: string; error?: string };

let stats: UsageStats = {};
let remoteState: RemoteState = "loading";
let remoteErrors: string[] = [];
let refreshGeneration = 0;
let activeRefresh: AbortController | undefined;

function isObject(value: unknown): value is JsonObject {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

// This separate Management key is not a model-provider credential, so read its dedicated auth.json entry.
function readManagementCredential(): ManagementCredential {
	try {
		// Account-wide billing data warrants an owner-only file on Unix-like systems.
		if (
			process.platform !== "win32" &&
			(statSync(AUTH_FILE).mode & 0o077) !== 0
		) {
			return {
				error: "auth.json permissions are too open; run chmod 600 ~/.pi/agent/auth.json.",
			};
		}

		const auth: unknown = JSON.parse(readFileSync(AUTH_FILE, "utf8"));
		if (!isObject(auth)) return { error: "auth.json must contain a JSON object." };
		const entry = auth[MANAGEMENT_AUTH_ENTRY];
		if (!isObject(entry) || entry.type !== "api_key" || typeof entry.key !== "string") {
			return {
				error: `Add a ${MANAGEMENT_AUTH_ENTRY} API-key entry to ~/.pi/agent/auth.json.`,
			};
		}
		const key = entry.key.trim();
		return key ? { key } : { error: `${MANAGEMENT_AUTH_ENTRY} has an empty key.` };
	} catch {
		return { error: "Could not read ~/.pi/agent/auth.json; ensure it exists and contains valid JSON." };
	}
}

async function requestData(path: "/key" | "/credits", token: string, signal: AbortSignal): Promise<JsonObject> {
	let response: Response;
	try {
		response = await fetch(`${API_BASE}${path}`, {
			headers: { Authorization: `Bearer ${token}` },
			signal,
		});
	} catch {
		throw new Error(`Network request to ${path} failed.`);
	}

	if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}.`);

	let body: unknown;
	try {
		body = await response.json();
	} catch {
		throw new Error(`${path} returned invalid JSON.`);
	}
	if (!isObject(body) || !isObject(body.data)) {
		throw new Error(`${path} returned an unexpected response.`);
	}
	return body.data;
}

async function getInferenceKey(ctx: ExtensionContext): Promise<string | undefined> {
	try {
		return await ctx.modelRegistry.getApiKeyForProvider(OPENROUTER_PROVIDER);
	} catch {
		return undefined;
	}
}

function updateFooter(ctx: ExtensionContext): void {
	try {
		if (!ctx.hasUI) return;
		const currentSessionSpent = getSessionCost(ctx.sessionManager.getBranch());
		ctx.ui.setStatus(
			STATUS_KEY,
			formatFooterStatus(remoteState, stats, currentSessionSpent),
		);
	} catch {
		// A replaced session can invalidate its old context before shutdown runs.
	}
}

async function refreshRemoteData(ctx: ExtensionContext): Promise<void> {
	if (!ctx.hasUI) return;

	activeRefresh?.abort();
	const controller = new AbortController();
	activeRefresh = controller;
	const generation = ++refreshGeneration;
	const timeout = setTimeout(() => controller.abort(), REFRESH_TIMEOUT_MS);
	remoteState = "loading";
	remoteErrors = [];
	updateFooter(ctx);

	try {
		const [inferenceKey, management] = await Promise.all([
			getInferenceKey(ctx),
			Promise.resolve(readManagementCredential()),
		]);
		const [keyResult, creditsResult] = await Promise.allSettled([
			inferenceKey
				? requestData("/key", inferenceKey, controller.signal)
				: Promise.resolve(undefined),
			management.key
				? requestData("/credits", management.key, controller.signal)
				: Promise.resolve(undefined),
		]);

		// A late response from a replaced session must not overwrite its successor's footer.
		if (generation !== refreshGeneration) return;

		const errors: string[] = [];
		// Commit each endpoint's data only after its response validates; failed requests retain last-known values.
		if (controller.signal.aborted) {
			errors.push(`OpenRouter refresh timed out after ${REFRESH_TIMEOUT_MS / 1000} seconds.`);
		} else {
			if (!inferenceKey) {
				errors.push("OpenRouter provider authentication is not configured in Pi.");
			} else if (keyResult.status === "fulfilled" && keyResult.value) {
				if (keyResult.value.free_model_daily_requests == null) {
					stats = { ...stats, freeQuota: undefined };
				} else {
					const quota = parseFreeQuota(keyResult.value);
					if (quota) stats = { ...stats, freeQuota: quota };
					else errors.push("/key returned invalid free-model daily quota data.");
				}
			} else if (keyResult.status === "rejected") {
				errors.push(keyResult.reason instanceof Error ? keyResult.reason.message : "Request to /key failed.");
			}

			if (!management.key) {
				errors.push(management.error ?? "Management key is unavailable.");
			} else if (creditsResult.status === "fulfilled" && creditsResult.value) {
				const credits = parseCredits(creditsResult.value);
				if (credits) {
					stats = { ...stats, accountSpent: credits.spent, accountCredits: credits.remaining };
				} else {
					errors.push("/credits did not include valid account-credit data.");
				}
			} else if (creditsResult.status === "rejected") {
				errors.push(creditsResult.reason instanceof Error ? creditsResult.reason.message : "Request to /credits failed.");
			}
		}

		remoteErrors = errors;
		remoteState = errors.length > 0 ? "error" : "ready";
		updateFooter(ctx);
	} catch {
		if (generation !== refreshGeneration) return;
		remoteErrors = ["OpenRouter refresh failed unexpectedly."];
		remoteState = "error";
		updateFooter(ctx);
	} finally {
		clearTimeout(timeout);
		if (activeRefresh === controller) activeRefresh = undefined;
	}
}

function usageReport(ctx: ExtensionContext): string {
	const currentSessionSpent = getSessionCost(ctx.sessionManager.getBranch());
	const quota = stats.freeQuota
		? `${stats.freeQuota.used} used / ${stats.freeQuota.limit} daily (${stats.freeQuota.remaining} remaining)`
		: "unavailable";
	const lines = [
		`OpenRouter usage (${remoteState})`,
		`Total account spend: ${formatUsd(stats.accountSpent)}`,
		`Current session spend: ${formatUsd(currentSessionSpent)}`,
		`Remaining account credits: ${formatUsd(stats.accountCredits)}`,
		`Free daily quota: ${quota}`,
	];
	if (remoteErrors.length > 0) {
		lines.push("Remote data error:", ...remoteErrors);
		lines.push("Any displayed remote values may be from the last successful refresh.");
	}
	return lines.join("\n");
}

export default function (pi: ExtensionAPI): void {
	pi.registerCommand("openrouter-usage", {
		description: "Refresh and show OpenRouter usage, credits, and free quota",
		handler: async (_args, ctx) => {
			try {
				if (!ctx.hasUI) return;
				await refreshRemoteData(ctx);
				ctx.ui.notify(usageReport(ctx), remoteState === "error" ? "warning" : "info");
			} catch {
				// Session replacement can invalidate the command context during a refresh.
			}
		},
	});

	pi.on("before_provider_request", (event, ctx) => {
		if (ctx.model?.provider !== OPENROUTER_PROVIDER) return;
		const sessionId = ctx.sessionManager.getSessionId();
		if (!sessionId || !isObject(event.payload)) return;
		return { ...event.payload, session_id: sessionId };
	});

	pi.on("session_start", (_event, ctx) => {
		void refreshRemoteData(ctx);
	});

	pi.on("turn_end", (_event, ctx) => {
		updateFooter(ctx);
	});

	pi.on("session_tree", (_event, ctx) => {
		updateFooter(ctx);
	});

	pi.on("agent_settled", (_event, ctx) => {
		void refreshRemoteData(ctx);
	});

	pi.on("session_shutdown", (_event, ctx) => {
		refreshGeneration++;
		activeRefresh?.abort();
		activeRefresh = undefined;
		try {
			ctx.ui.setStatus(STATUS_KEY, undefined);
		} catch {
			// Session replacement may already have invalidated the old UI context.
		}
	});
}
