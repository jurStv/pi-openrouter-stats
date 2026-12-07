export type FreeQuota = {
	used: number;
	limit: number;
	remaining: number;
};

export type AccountCredits = {
	spent: number;
	remaining: number;
};

export type UsageStats = {
	accountSpent?: number;
	accountCredits?: number;
	freeQuota?: FreeQuota;
};

export type RemoteState = "loading" | "ready" | "error";

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function finiteNonnegativeNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: undefined;
}

export function parseFreeQuota(data: unknown): FreeQuota | undefined {
	if (!isObject(data) || !isObject(data.free_model_daily_requests)) return undefined;
	const used = finiteNonnegativeNumber(data.free_model_daily_requests.used);
	const limit = finiteNonnegativeNumber(data.free_model_daily_requests.limit);
	if (used === undefined || limit === undefined) return undefined;
	return { used, limit, remaining: Math.max(0, limit - used) };
}

export function parseCredits(data: unknown): AccountCredits | undefined {
	if (!isObject(data)) return undefined;
	const totalCredits = finiteNonnegativeNumber(data.total_credits);
	const spent = finiteNonnegativeNumber(data.total_usage);
	if (totalCredits === undefined || spent === undefined) return undefined;
	return { spent, remaining: totalCredits - spent };
}

/** Sum costs recorded on the active Pi session branch, including standalone usage entries. */
export function getSessionCost(entries: readonly unknown[]): number | undefined {
	let total = 0;
	let found = false;

	for (const rawEntry of entries) {
		if (!isObject(rawEntry)) continue;
		const message = isObject(rawEntry.message) ? rawEntry.message : undefined;
		const usage = rawEntry.type === "message"
			? message?.role === "assistant" && isObject(message.usage) ? message.usage : undefined
			: isObject(rawEntry.usage) ? rawEntry.usage : undefined;
		const cost = usage && isObject(usage.cost)
			? finiteNonnegativeNumber(usage.cost.total)
			: undefined;
		if (cost !== undefined) {
			total += cost;
			found = true;
		}
	}

	return found ? total : undefined;
}

export function formatUsd(value: number | undefined): string {
	return value === undefined
		? "—"
		: new Intl.NumberFormat("en-US", {
				style: "currency",
				currency: "USD",
				minimumFractionDigits: 2,
				maximumFractionDigits: 2,
			}).format(value);
}

export function formatFooterStatus(
	state: RemoteState,
	stats: UsageStats,
	currentSessionSpent: number | undefined,
): string {
	const label = state === "loading" ? " Loading" : state === "error" ? " Error" : "";
	const quota = stats.freeQuota ? `${stats.freeQuota.used}/${stats.freeQuota.limit}` : "—";
	return `OpenRouter${label} | spent ${formatUsd(stats.accountSpent)} | session ${formatUsd(currentSessionSpent)} | credits ${formatUsd(stats.accountCredits)} | free ${quota}`;
}
