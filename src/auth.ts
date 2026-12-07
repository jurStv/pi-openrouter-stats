import { readFileSync, statSync } from "node:fs";
import { parseAuthFileJson } from "./schemas.ts";

export type ManagementCredential = { key: string } | { error: string };

/** Read and validate the dedicated management credential without exposing its value. */
export function readManagementCredential(authFile: string): ManagementCredential {
	try {
		// Account-wide billing data warrants an owner-only file on Unix-like systems.
		if (process.platform !== "win32" && (statSync(authFile).mode & 0o077) !== 0) {
			return {
				error: "auth.json permissions are too open; run chmod 600 ~/.pi/agent/auth.json.",
			};
		}

		const validation = parseAuthFileJson(readFileSync(authFile, "utf8"));
		if (!validation.ok) return { error: `auth.json: ${validation.errors.join("; ")}` };
		return { key: validation.value["openrouter-management"].key.trim() };
	} catch {
		return { error: "Could not read ~/.pi/agent/auth.json; ensure it exists and contains valid JSON." };
	}
}
