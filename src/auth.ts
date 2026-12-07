import { readFileSync, statSync } from "node:fs";
import { Effect } from "effect";
import { decodeAuthFile } from "./schemas.ts";

const INSECURE_FILE_MESSAGE = "auth.json permissions are too open; run chmod 600 ~/.pi/agent/auth.json.";

export function loadManagementCredential(authFile: string): Effect.Effect<string, string> {
	const readDocument = Effect.try({
		try: (): unknown => {
			// Account-wide billing data warrants an owner-only file on Unix-like systems.
			if (process.platform !== "win32" && (statSync(authFile).mode & 0o077) !== 0) {
				throw new Error(INSECURE_FILE_MESSAGE);
			}
			return JSON.parse(readFileSync(authFile, "utf8")) as unknown;
		},
		catch: (cause: unknown) =>
			cause instanceof Error && cause.message === INSECURE_FILE_MESSAGE
				? INSECURE_FILE_MESSAGE
				: "Could not read ~/.pi/agent/auth.json; ensure it exists and contains valid JSON.",
	});

	return Effect.gen(function*() {
		const document = yield* readDocument;
		const auth = yield* Effect.fromResult(decodeAuthFile(document));
		return auth["openrouter-management"].key.trim();
	});
}
