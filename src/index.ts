import { homedir } from "node:os";
import { join } from "node:path";
import {
	CONFIG_DIR_NAME,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Duration, Effect, Option, Result } from "effect";
import { loadManagementCredential } from "./auth.ts";
import {
	emptyUsageStats,
	formatFooterStatus,
	formatUsd,
	getSessionCost,
	parseCredits,
	parseFreeQuota,
	type RemoteState,
} from "./metrics.ts";
import { decodeCreditsResponse, decodeKeyResponse } from "./schemas.ts";

const OPENROUTER_PROVIDER = "openrouter";
const STATUS_KEY = "openrouter-session-stats";
const REFRESH_TIMEOUT_SECONDS = 8;
const AUTH_FILE = join(homedir(), CONFIG_DIR_NAME, "agent", "auth.json");
const API_BASE = "https://openrouter.ai/api/v1";

type ApiPath = "/key" | "/credits";
let stats = emptyUsageStats();
let remoteState: RemoteState = "loading";
let remoteErrors: string[] = [];
let lastNotifiedError: string | undefined;
let refreshGeneration = 0;
let activeRefresh: AbortController | undefined;

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requestData<A>(
	path: ApiPath,
	token: string,
	decode: (document: unknown) => Result.Result<A, string>,
): Effect.Effect<A, string> {
	return Effect.gen(function* () {
		const response = yield* Effect.tryPromise({
			try: (signal) =>
				fetch(`${API_BASE}${path}`, {
					headers: { Authorization: `Bearer ${token}` },
					signal,
				}),
			catch: () => `Network request to ${path} failed.`,
		});

		if (!response.ok)
			return yield* Effect.fail(`${path} returned HTTP ${response.status}.`);

		const document = yield* Effect.tryPromise({
			try: async () => (await response.json()) as unknown,
			catch: () => `${path} returned invalid JSON.`,
		});
		return yield* Effect.fromResult(decode(document));
	});
}

function getInferenceKey(ctx: ExtensionContext): Effect.Effect<string, string> {
	const resolved = Effect.tryPromise({
		try: () => ctx.modelRegistry.getApiKeyForProvider(OPENROUTER_PROVIDER),
		catch: () => "Pi could not resolve the OpenRouter provider credential.",
	});
	return Effect.flatMap(resolved, (credential) =>
		Option.match(Option.fromNullishOr(credential), {
			onNone: () =>
				Effect.fail(
					"OpenRouter provider authentication is not configured in Pi.",
				),
			onSome: (key) => Effect.succeed(key),
		}),
	);
}

function loadRemoteSnapshot(ctx: ExtensionContext, authFile: string) {
	return Effect.all(
		{
			key: Effect.flatMap(getInferenceKey(ctx), (token) =>
				requestData("/key", token, decodeKeyResponse),
			),
			credits: Effect.flatMap(loadManagementCredential(authFile), (token) =>
				requestData("/credits", token, decodeCreditsResponse),
			),
		},
		{ concurrency: "unbounded", mode: "result" },
	);
}

function updateFooter(ctx: ExtensionContext): void {
	try {
		if (!ctx.hasUI) return;
		ctx.ui.setStatus(
			STATUS_KEY,
			formatFooterStatus(
				remoteState,
				stats,
				getSessionCost(ctx.sessionManager.getBranch()),
			),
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
	remoteState = "loading";
	remoteErrors = [];
	updateFooter(ctx);

	try {
		const program = Effect.result(
			Effect.timeout(
				loadRemoteSnapshot(ctx, authFile),
				Duration.seconds(REFRESH_TIMEOUT_SECONDS),
			),
		);
		const outcome = await Effect.runPromise(program, {
			signal: controller.signal,
		});
		if (generation !== refreshGeneration) return;

		const errors: string[] = [];
		if (Result.isFailure(outcome)) {
			errors.push(
				`OpenRouter refresh timed out after ${REFRESH_TIMEOUT_SECONDS} seconds.`,
			);
		} else {
			const snapshot = outcome.success;
			if (Result.isSuccess(snapshot.key)) {
				stats = {
					...stats,
					freeQuota: parseFreeQuota(
						Option.fromNullishOr(
							snapshot.key.success.data.free_model_daily_requests,
						),
					),
				};
			} else {
				errors.push(snapshot.key.failure);
			}

			if (Result.isSuccess(snapshot.credits)) {
				stats = { ...stats, ...parseCredits(snapshot.credits.success.data) };
			} else {
				errors.push(snapshot.credits.failure);
			}
		}

		remoteErrors = errors;
		remoteState = errors.length > 0 ? "error" : "ready";
		updateFooter(ctx);
		if (notifyInline) notifyErrors(ctx, errors);
		else if (errors.length === 0) lastNotifiedError = undefined;
	} catch (error) {
		if (generation !== refreshGeneration) return;
		remoteErrors = [
			error instanceof Error
				? error.message
				: "OpenRouter refresh failed unexpectedly.",
		];
		remoteState = "error";
		updateFooter(ctx);
		if (notifyInline) notifyErrors(ctx, remoteErrors);
	} finally {
		if (activeRefresh === controller) activeRefresh = undefined;
	}
}

function usageReport(ctx: ExtensionContext): string {
	const quota = Option.match(stats.freeQuota, {
		onNone: () => "unavailable",
		onSome: (value) =>
			`${value.used} used / ${value.limit} daily (${value.remaining} remaining)`,
	});
	const lines = [
		`OpenRouter usage (${remoteState})`,
		`Total account spend: ${formatUsd(stats.accountSpent)}`,
		`Current session spend: ${formatUsd(getSessionCost(ctx.sessionManager.getBranch()))}`,
		`Remaining account credits: ${formatUsd(stats.accountCredits)}`,
		`Free daily quota: ${quota}`,
	];
	if (remoteErrors.length > 0) {
		lines.push("Remote data error:", ...remoteErrors);
		lines.push(
			"Any displayed remote values may be from the last successful refresh.",
		);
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
				ctx.ui.notify(
					usageReport(ctx),
					remoteState === "error" ? "warning" : "info",
				);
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
