import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { CreditsResponse, FreeModelDailyQuota } from "./schemas.ts";

export type FreeQuota = FreeModelDailyQuota & {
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

export function parseFreeQuota(
	quota: FreeModelDailyQuota | null | undefined,
): FreeQuota | undefined {
	return quota
		? { ...quota, remaining: Math.max(0, quota.limit - quota.used) }
		: undefined;
}

export function parseCredits(data: CreditsResponse["data"]): AccountCredits {
	return {
		spent: data.total_usage,
		remaining: data.total_credits - data.total_usage,
	};
}

/** Sum costs recorded on the active Pi session branch, including standalone usage entries. */
export function getSessionCost(entries: readonly SessionEntry[]): number | undefined {
	let total = 0;
	let found = false;

	const add = (cost: number | undefined): void => {
		if (cost === undefined || !Number.isFinite(cost) || cost < 0) return;
		total += cost;
		found = true;
	};

	for (const entry of entries) {
		switch (entry.type) {
			case "message":
				if (entry.message.role === "assistant") add(entry.message.usage.cost?.total);
				break;
			case "usage":
			case "compaction":
			case "branch_summary":
				add(entry.usage?.cost?.total);
				break;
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
	const label = state === "loading" ? " (loading)" : state === "error" ? " (error)" : "";
	const quota = stats.freeQuota ? `${stats.freeQuota.used}/${stats.freeQuota.limit}` : "—";
	return `OR${label} | spent ${formatUsd(stats.accountSpent)} | session ${formatUsd(currentSessionSpent)} | credits ${formatUsd(stats.accountCredits)} | free ${quota}`;
}
