import { type Static, type TSchema, Type } from "typebox";
import { Value } from "typebox/value";

const ManagementApiKeySchema = Type.Object(
	{
		type: Type.Literal("api_key"),
		key: Type.String({ minLength: 1, pattern: "\\S" }),
	},
	{ additionalProperties: true },
);

/** Validate only the credential this extension consumes; preserve other Pi providers. */
export const AuthFileSchema = Type.Object(
	{ "openrouter-management": ManagementApiKeySchema },
	{ additionalProperties: true },
);

const FreeModelDailyQuotaSchema = Type.Object(
	{
		used: Type.Number({ minimum: 0 }),
		limit: Type.Number({ minimum: 0 }),
	},
	{ additionalProperties: true },
);

export const KeyResponseSchema = Type.Object(
	{
		data: Type.Object(
			{
				free_model_daily_requests: Type.Optional(
					Type.Union([Type.Null(), FreeModelDailyQuotaSchema]),
				),
			},
			{ additionalProperties: true },
		),
	},
	{ additionalProperties: true },
);

export const CreditsResponseSchema = Type.Object(
	{
		data: Type.Object(
			{
				total_credits: Type.Number({ minimum: 0 }),
				total_usage: Type.Number({ minimum: 0 }),
			},
			{ additionalProperties: true },
		),
	},
	{ additionalProperties: true },
);

export type AuthFile = Static<typeof AuthFileSchema>;
export type KeyResponse = Static<typeof KeyResponseSchema>;
export type CreditsResponse = Static<typeof CreditsResponseSchema>;
export type FreeModelDailyQuota = Static<typeof FreeModelDailyQuotaSchema>;
export type ValidationResult<T> =
	| { ok: true; value: T }
	| { ok: false; errors: string[] };

/** JSON and HTTP payloads are untyped at the trust boundary; validate before use. */
export function validateSchema<T extends TSchema>(
	schema: T,
	value: unknown,
): ValidationResult<Static<T>> {
	if (Value.Check(schema, value)) return { ok: true, value };
	const errors = Array.from(Value.Errors(schema, value), (issue) => {
		const path = issue.instancePath.split("/").filter(Boolean).join(".");
		return `${path || "value"}: ${issue.message}`;
	});
	return { ok: false, errors };
}

/** Parse and validate the local auth file without exposing parsed values in errors. */
export function parseAuthFileJson(source: string): ValidationResult<AuthFile> {
	let document: unknown;
	try {
		document = JSON.parse(source);
	} catch {
		return { ok: false, errors: ["invalid JSON"] };
	}
	return validateSchema(AuthFileSchema, document);
}
