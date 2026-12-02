import { describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { hash } from "@node-rs/argon2";
import {
  DEFAULT_SEED_ADMIN_PASSWORD,
  databaseSslOptions,
  getConfig,
  parseEnvironment,
  seedAdminPasswordAllowed,
  trustProxyEnabled,
} from "../src/config.js";
import { getDatabase, schema } from "../src/db/client.js";
import { runSeed } from "../src/db/seed.js";
import { api } from "./helpers.js";

describe("environment settings typed into a hosting panel", () => {
  const base = {
    DATABASE_URL: "mysql://u:p@127.0.0.1:3306/db",
    JWT_ACCESS_SECRET: "a".repeat(40),
    PII_ENCRYPTION_KEY: "b".repeat(40),
  };

  it.each(["true", "True", "TRUE", " yes ", "1", "on"])("reads %j as on", (value) => {
    expect(parseEnvironment({ ...base, SEED_ADMIN_RESET_PASSWORD: value }).SEED_ADMIN_RESET_PASSWORD).toBe(true);
  });

  it.each(["false", "False", "no", "0", "off"])("reads %j as off", (value) => {
    expect(parseEnvironment({ ...base, EMAIL_ENABLED: value }).EMAIL_ENABLED).toBe(false);
  });

  it("treats empty values as not set instead of refusing to start", () => {
    const config = parseEnvironment({ ...base, SMTP_PORT: "", TRUST_PROXY: "  ", SEED_ADMIN_RESET_PASSWORD: "" });
    expect(config.SMTP_PORT).toBe(587);
    expect(config.TRUST_PROXY).toBeUndefined();
    expect(config.SEED_ADMIN_RESET_PASSWORD).toBe(false);
  });

  it("does not refuse to start when a password is typed into the reset switch", () => {
    const config = parseEnvironment({ ...base, SEED_ADMIN_RESET_PASSWORD: "MyNew!Passw0rd2026" });
    expect(config.SEED_ADMIN_RESET_PASSWORD).toBe(false);
  });

  it("names the variable when a value is genuinely invalid", () => {
    expect(() => parseEnvironment({ ...base, COOKIE_SECURE: "maybe" })).toThrow(/COOKIE_SECURE/);
  });
});

describe("seed administrator break-glass reset", () => {
  it("restores access to a locked seed administrator when the switch is on", async () => {
    const config = getConfig();
    const { db } = getDatabase();
    const email = config.SEED_ADMIN_EMAIL.toLowerCase();
    const original = { password: config.SEED_ADMIN_PASSWORD, reset: config.SEED_ADMIN_RESET_PASSWORD };

    // Simulate the lock: an unknown random password and a revoked role.
    const [admin] = await db.select().from(schema.users).where(eq(schema.users.emailNormalized, email));
    await db
      .update(schema.users)
      .set({ passwordHash: await hash("an-unknown-random-value-xyz"), isActive: false })
      .where(eq(schema.users.id, admin!.id));
    await db
      .update(schema.userRoles)
      .set({ revokedAt: new Date() })
      .where(eq(schema.userRoles.userId, admin!.id));

    try {
      config.SEED_ADMIN_PASSWORD = "Recovered!Passw0rd";
      config.SEED_ADMIN_RESET_PASSWORD = true;
      await runSeed(db);
    } finally {
      config.SEED_ADMIN_PASSWORD = original.password;
      config.SEED_ADMIN_RESET_PASSWORD = original.reset;
    }

    const login = await api({
      method: "post",
      path: "/api/auth/login",
      body: { identifier: email, password: "Recovered!Passw0rd" },
    });
    expect(login.status).toBe(200);
    expect(login.body.data.user.roles).toContain("SUPER_ADMINISTRATOR");
    expect(login.body.data.user.mustChangePassword).toBe(true);
  });
});

describe("seed administrator password", () => {
  it("refuses the committed default password in production", () => {
    expect(seedAdminPasswordAllowed("production", DEFAULT_SEED_ADMIN_PASSWORD)).toBe(false);
  });

  it("refuses a short password in production", () => {
    expect(seedAdminPasswordAllowed("production", "Short!1")).toBe(false);
  });

  it("accepts a private password of 12+ characters in production", () => {
    expect(seedAdminPasswordAllowed("production", "a-Private!Passw0rd")).toBe(true);
  });

  it("keeps the default usable in development and test", () => {
    expect(seedAdminPasswordAllowed("development", DEFAULT_SEED_ADMIN_PASSWORD)).toBe(true);
    expect(seedAdminPasswordAllowed("test", DEFAULT_SEED_ADMIN_PASSWORD)).toBe(true);
  });
});

describe("database connection encryption", () => {
  it("keeps encrypting Aiven automatically", () => {
    expect(databaseSslOptions("mysql://u:p@x.aivencloud.com:1/db", undefined)).toEqual({ rejectUnauthorized: false });
  });

  it("encrypts a self-hosted database when DATABASE_SSL=true", () => {
    expect(databaseSslOptions("mysql://u:p@203.0.113.5:3306/checkiq", true)).toEqual({ rejectUnauthorized: false });
  });

  it("leaves a local database unencrypted unless asked", () => {
    expect(databaseSslOptions("mysql://u:p@127.0.0.1:3306/checkiq", undefined)).toBeUndefined();
  });

  it("reads DATABASE_SSL from the environment", () => {
    const base = { DATABASE_URL: "mysql://u:p@h:1/d", JWT_ACCESS_SECRET: "a".repeat(40), PII_ENCRYPTION_KEY: "b".repeat(40) };
    expect(parseEnvironment({ ...base, DATABASE_SSL: "true" }).DATABASE_SSL).toBe(true);
    expect(parseEnvironment(base).DATABASE_SSL).toBeUndefined();
  });
});

describe("reverse proxy trust", () => {
  it("trusts the proxy on Hostinger when TRUST_PROXY is unset", () => {
    expect(trustProxyEnabled(undefined, "/home/u123/domains/example.com/public_html")).toBe(true);
  });

  it("does not trust a proxy elsewhere when TRUST_PROXY is unset", () => {
    expect(trustProxyEnabled(undefined, undefined)).toBe(false);
  });

  it("lets an explicit TRUST_PROXY override the automatic choice", () => {
    expect(trustProxyEnabled(false, "/home/u123/domains/example.com/public_html")).toBe(false);
    expect(trustProxyEnabled(true, undefined)).toBe(true);
  });
});
