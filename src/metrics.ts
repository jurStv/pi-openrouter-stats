import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { Option } from "effect";
import type { CreditsResponse, FreeModelDailyQuota } from "./schemas.ts";

export type FreeQuota = FreeModelDailyQuota & {
	remaining: number;
};

export type UsageStats = {
	accountSpent: Option.Option<number>;
	accountCredits: Option.Option<number>;
	freeQuota: Option.Option<FreeQuota>;
};

export type RemoteState = "loading" | "ready" | "error";

export function emptyUsageStats(): UsageStats {
	return {
		accountSpent: Option.none(),
		accountCredits: Option.none(),
		freeQuota: Option.none(),
	};
}

export function parseFreeQuota(
	quota: Option.Option<FreeModelDailyQuota>,
): Option.Option<FreeQuota> {
	return Option.map(quota, (value) => ({
		...value,
		remaining: Math.max(0, value.limit - value.used),
	}));
}

export function parseCredits(
	data: CreditsResponse["data"],
): Pick<UsageStats, "accountSpent" | "accountCredits"> {
	return {
		accountSpent: Option.some(data.total_usage),
		accountCredits: Option.some(data.total_credits - data.total_usage),
	};
}

/** Sum costs recorded on the active Pi session branch, including standalone usage entries. */
export function getSessionCost(
	entries: readonly SessionEntry[],
): Option.Option<number> {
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
				if (entry.message.role === "assistant")
					add(entry.message.usage.cost?.total);
				break;
			case "usage":
			case "compaction":
			case "branch_summary":
				add(entry.usage?.cost?.total);
				break;
		}
	}

	return found ? Option.some(total) : Option.none();
}

export function formatUsd(value: Option.Option<number>): string {
	return Option.match(value, {
		onNone: () => "—",
		onSome: (amount) =>
			new Intl.NumberFormat("en-US", {
				style: "currency",
				currency: "USD",
				minimumFractionDigits: 2,
				maximumFractionDigits: 2,
			}).format(amount),
	});
}

export function formatFooterStatus(
	state: RemoteState,
	stats: UsageStats,
	currentSessionSpent: Option.Option<number>,
): string {
	const label =
		state === "loading" ? " (loading)" : state === "error" ? " (error)" : "";
	const quota = Option.match(stats.freeQuota, {
		onNone: () => "—",
		onSome: (value) => `${value.used}/${value.limit}`,
	});
	return `OR${label} | spent ${formatUsd(stats.accountSpent)} | session ${formatUsd(currentSessionSpent)} | credits ${formatUsd(stats.accountCredits)} | free ${quota}`;
}
