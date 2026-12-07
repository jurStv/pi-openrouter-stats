import { homedir } from "node:os";
import { join } from "node:path";
import {
	CONFIG_DIR_NAME,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { Static, TSchema } from "typebox";
import { readManagementCredential } from "./auth.ts";
import {
	formatFooterStatus,
	formatUsd,
	getSessionCost,
	parseCredits,
	parseFreeQuota,
	type RemoteState,
	type UsageStats,
} from "./metrics.ts";
import {
	CreditsResponseSchema,
	KeyResponseSchema,
	validateSchema,
} from "./schemas.ts";

const OPENROUTER_PROVIDER = "openrouter";
const STATUS_KEY = "openrouter-session-stats";
const REFRESH_TIMEOUT_MS = 8_000;
const AUTH_FILE = join(homedir(), CONFIG_DIR_NAME, "agent", "auth.json");
const API_BASE = "https://openrouter.ai/api/v1";

type ApiPath = "/key" | "/credits";

let stats: UsageStats = {};
let remoteState: RemoteState = "loading";
let remoteErrors: string[] = [];
let lastNotifiedError: string | undefined;
let refreshGeneration = 0;
let activeRefresh: AbortController | undefined;

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function requestData<T extends TSchema>(
	path: ApiPath,
	token: string,
	schema: T,
	signal: AbortSignal,
): Promise<Static<T>> {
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

	let document: unknown;
	try {
		document = await response.json();
	} catch {
		throw new Error(`${path} returned invalid JSON.`);
	}

	const validation = validateSchema(schema, document);
	if (!validation.ok) {
		throw new Error(`${path} response: ${validation.errors.join("; ")}`);
	}
	return validation.value;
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

function notifyErrors(ctx: ExtensionContext, errors: readonly string[]): void {
	if (errors.length === 0) {
		lastNotifiedError = undefined;
		return;
	}
	const line = `OpenRouter: ${errors.join("; ")}`.replace(/\s+/g, " ");
	if (line === lastNotifiedError) return;
	lastNotifiedError = line;
	try {
		if (ctx.hasUI) ctx.ui.notify(line, "error");
	} catch {
		// A replaced session can invalidate its old UI context before notification.
	}
}

async function refreshRemoteData(
	ctx: ExtensionContext,
	authFile: string,
	notifyInline = true,
): Promise<void> {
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
			Promise.resolve(readManagementCredential(authFile)),
		]);
		const [keyResult, creditsResult] = await Promise.allSettled([
			inferenceKey
				? requestData("/key", inferenceKey, KeyResponseSchema, controller.signal)
				: Promise.resolve(undefined),
			"key" in management
				? requestData("/credits", management.key, CreditsResponseSchema, controller.signal)
				: Promise.resolve(undefined),
		]);

		// A late response from a replaced session must not overwrite its successor's footer.
		if (generation !== refreshGeneration) return;

		const errors: string[] = [];
		// Commit each endpoint's data only after its response validates; failures retain last-known values.
		if (controller.signal.aborted) {
			errors.push(`OpenRouter refresh timed out after ${REFRESH_TIMEOUT_MS / 1000} seconds.`);
		} else {
			if (!inferenceKey) {
				errors.push("OpenRouter provider authentication is not configured in Pi.");
			} else if (keyResult.status === "fulfilled" && keyResult.value) {
				stats = {
					...stats,
					freeQuota: parseFreeQuota(keyResult.value.data.free_model_daily_requests),
				};
			} else if (keyResult.status === "rejected") {
				errors.push(errorMessage(keyResult.reason, "Request to /key failed."));
			}

			if ("error" in management) {
				errors.push(management.error);
			} else if (creditsResult.status === "fulfilled" && creditsResult.value) {
				const credits = parseCredits(creditsResult.value.data);
				stats = { ...stats, accountSpent: credits.spent, accountCredits: credits.remaining };
			} else if (creditsResult.status === "rejected") {
				errors.push(errorMessage(creditsResult.reason, "Request to /credits failed."));
			}
		}

		remoteErrors = errors;
		remoteState = errors.length > 0 ? "error" : "ready";
		updateFooter(ctx);
		if (notifyInline) notifyErrors(ctx, errors);
		else if (errors.length === 0) lastNotifiedError = undefined;
	} catch {
		if (generation !== refreshGeneration) return;
		remoteErrors = ["OpenRouter refresh failed unexpectedly."];
		remoteState = "error";
		updateFooter(ctx);
		if (notifyInline) notifyErrors(ctx, remoteErrors);
	} finally {
		clearTimeout(timeout);
		if (activeRefresh === controller) activeRefresh = undefined;
	}
}

function errorMessage(reason: unknown, fallback: string): string {
	return reason instanceof Error ? reason.message : fallback;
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

/** Register the extension; the auth path is injectable for isolated credential tests. */
export function registerOpenRouterStatsExtension(
	pi: ExtensionAPI,
	authFile = AUTH_FILE,
): void {
	pi.registerCommand("openrouter-usage", {
		description: "Refresh and show OpenRouter usage, credits, and free quota",
		handler: async (_args, ctx) => {
			try {
				if (!ctx.hasUI) return;
				await refreshRemoteData(ctx, authFile, false);
				ctx.ui.notify(usageReport(ctx), remoteState === "error" ? "warning" : "info");
			} catch {
				// Session replacement can invalidate the command context during a refresh.
			}
		},
	});

	pi.on("before_provider_request", (event, ctx) => {
		if (ctx.model?.provider !== OPENROUTER_PROVIDER) return;
		const sessionId = ctx.sessionManager.getSessionId();
		if (!sessionId || !isRecord(event.payload)) return;
		return { ...event.payload, session_id: sessionId };
	});

	pi.on("session_start", (_event, ctx) => {
		void refreshRemoteData(ctx, authFile);
	});

	pi.on("turn_end", (_event, ctx) => {
		updateFooter(ctx);
	});

	pi.on("session_tree", (_event, ctx) => {
		updateFooter(ctx);
	});

	pi.on("agent_settled", (_event, ctx) => {
		void refreshRemoteData(ctx, authFile);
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

export default function (pi: ExtensionAPI): void {
	registerOpenRouterStatsExtension(pi);
}
