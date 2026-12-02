import { eq, inArray } from "drizzle-orm";
import { getDatabase, schema } from "../db/client.js";

/**
 * System configuration access.
 *
 * Values are read from the `system_config` table and cached in memory for a
 * short period so that a configuration change does not require a restart but
 * also does not add a query to every request.
 */

export type ConfigValueType = "STRING" | "NUMBER" | "BOOLEAN" | "JSON";

interface CacheEntry {
  value: string;
  valueType: ConfigValueType;
  expiresAt: number;
}

const CACHE_TTL_MS = 30_000;
const cache = new Map<string, CacheEntry>();

export function clearConfigCache(): void {
  cache.clear();
}

export async function getConfigEntry(key: string): Promise<{ value: string; valueType: ConfigValueType } | null> {
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    return { value: cached.value, valueType: cached.valueType };
  }

  const { db } = getDatabase();
  const [row] = await db
    .select({
      value: schema.systemConfig.value,
      valueType: schema.systemConfig.valueType,
    })
    .from(schema.systemConfig)
    .where(eq(schema.systemConfig.key, key))
    .limit(1);

  if (!row) return null;
  const valueType = row.valueType as ConfigValueType;
  cache.set(key, { value: row.value, valueType, expiresAt: Date.now() + CACHE_TTL_MS });
  return { value: row.value, valueType };
}

export async function getConfigValues(keys: string[]): Promise<Record<string, string>> {
  if (keys.length === 0) return {};
  const { db } = getDatabase();
  const rows = await db
    .select({ key: schema.systemConfig.key, value: schema.systemConfig.value })
    .from(schema.systemConfig)
    .where(inArray(schema.systemConfig.key, keys));
  const output: Record<string, string> = {};
  for (const row of rows) output[row.key] = row.value;
  return output;
}

/** Extra rules for individual keys, on top of the type check. */
const KEY_RULES: Record<string, (value: string) => string | null> = {
  "email_verification.token_ttl_minutes": (value) =>
    Number(value) >= 5 && Number(value) <= 1440 && Number.isInteger(Number(value))
      ? null
      : "The code lifetime must be a whole number of minutes between 5 and 1440 (24 hours).",
  "support.contact_email": (value) =>
    value === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? null : "Enter a valid email address, or leave it empty.",
  "candidate_id.pattern": (value) => {
    if (value === "") return "The Candidate ID rule cannot be empty.";
    try {
      new RegExp(value);
      return null;
    } catch {
      return "The Candidate ID rule is not a valid pattern.";
    }
  },
};

/**
 * Checks a value an administrator wants to save. Returns a message to show
 * when it is not acceptable, so a typo ("yes" for an on/off setting, "abc"
 * for a number) is refused instead of silently changing behaviour.
 */
export function validateConfigValue(key: string, valueType: string, value: string): string | null {
  if (valueType === "BOOLEAN" && value !== "true" && value !== "false") {
    return "This setting can only be turned on or off.";
  }
  if (valueType === "NUMBER" && value !== "" && !Number.isFinite(Number(value))) {
    return "This setting must be a number.";
  }
  if (valueType === "JSON" && value !== "") {
    try {
      JSON.parse(value);
    } catch {
      return "This setting is not in a valid format.";
    }
  }
  return KEY_RULES[key]?.(value) ?? null;
}

export async function getStringConfig(key: string, fallback: string): Promise<string> {
  const entry = await getConfigEntry(key);
  if (!entry || entry.value === "") return fallback;
  return entry.value;
}

export async function getNumberConfig(key: string, fallback: number): Promise<number> {
  const entry = await getConfigEntry(key);
  if (!entry || entry.value === "") return fallback;
  const parsed = Number(entry.value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export async function getBooleanConfig(key: string, fallback: boolean): Promise<boolean> {
  const entry = await getConfigEntry(key);
  if (!entry || entry.value === "") return fallback;
  return entry.value === "true";
}

export async function getJsonConfig<T>(key: string, fallback: T): Promise<T> {
  const entry = await getConfigEntry(key);
  if (!entry || entry.value === "") return fallback;
  try {
    return JSON.parse(entry.value) as T;
  } catch {
    return fallback;
  }
}

/** Compiles a configured regular expression, falling back safely if invalid. */
export async function getPatternConfig(key: string, fallback: RegExp): Promise<RegExp> {
  const raw = await getStringConfig(key, fallback.source);
  try {
    return new RegExp(raw);
  } catch {
    return fallback;
  }
}
