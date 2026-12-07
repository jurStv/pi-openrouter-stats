import { Result, Schema } from "effect";

const ManagementKeySchema = Schema.Struct({
	type: Schema.Literal("api_key"),
	key: Schema.String.check(Schema.isPattern(/\S/)),
});

// Struct ignores other provider entries; this extension only consumes this credential.
export const AuthFileSchema = Schema.Struct({
	"openrouter-management": ManagementKeySchema,
});

const FreeModelDailyQuotaSchema = Schema.Struct({
	used: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
	limit: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
});

export const KeyResponseSchema = Schema.Struct({
	data: Schema.Struct({
		free_model_daily_requests: Schema.optional(Schema.NullOr(FreeModelDailyQuotaSchema)),
	}),
});

export const CreditsResponseSchema = Schema.Struct({
	data: Schema.Struct({
		total_credits: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
		total_usage: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
	}),
});

export type AuthFile = typeof AuthFileSchema.Type;
export type KeyResponse = typeof KeyResponseSchema.Type;
export type CreditsResponse = typeof CreditsResponseSchema.Type;
export type FreeModelDailyQuota = typeof FreeModelDailyQuotaSchema.Type;

export function decodeAuthFile(document: unknown): Result.Result<AuthFile, string> {
	return Result.mapError(
		Schema.decodeUnknownResult(AuthFileSchema)(document),
		(error) => `auth.json: ${error.message}`,
	);
}

export function decodeAuthFileJson(source: string): Result.Result<AuthFile, string> {
	let document: unknown;
	try {
		document = JSON.parse(source);
	} catch {
		return Result.fail("auth.json: invalid JSON");
	}
	return decodeAuthFile(document);
}

export function decodeKeyResponse(document: unknown): Result.Result<KeyResponse, string> {
	return Result.mapError(
		Schema.decodeUnknownResult(KeyResponseSchema)(document),
		(error) => `/key response: ${error.message}`,
	);
}

export function decodeCreditsResponse(document: unknown): Result.Result<CreditsResponse, string> {
	return Result.mapError(
		Schema.decodeUnknownResult(CreditsResponseSchema)(document),
		(error) => `/credits response: ${error.message}`,
	);
}
