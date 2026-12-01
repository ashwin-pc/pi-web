import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { AuthStore, bumpRevocationEpoch, hashSecret, isLegacySession, randomSecret } from "./kernel.js";
import { resolveAuthConfig } from "./config.js";
import { resolveWebHomePath } from "../shared/webHome.js";

const args = process.argv.slice(2);
const command = args.shift();
const store = new AuthStore(resolveWebHomePath("web/auth.json", join(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "web", "auth.json"), process.env.PI_WEB_AUTH_STORE));
const value = (flag: string, fallback = "") => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] || fallback : fallback; };
try {
if (command === "bootstrap" || command === "recover") {
  const token = randomSecret(), minutes = Math.max(1, Math.min(30, Number(value("--minutes", "10"))));
  await store.update(s => {
    const initial = resolveAuthConfig(process.env, s.config);
    const now = Date.now();
    const legacySessionHashes = new Set(
      s.sessions.filter(isLegacySession).map(session => session.hash),
    );
    for (const session of s.sessions) {
      if (isLegacySession(session)) session.revokedAt = now;
    }
    for (const grant of s.deviceGrants || []) {
      if (
        legacySessionHashes.has(grant.createdBySessionHash) ||
        grant.createdBy.id === "legacy:token"
      )
        grant.cancelledAt = now;
    }
    s.bootstrap = { hash: hashSecret(token), expiresAt: Date.now() + minutes * 60_000 };
    const saved = (s.config?.methods || initial.methods).filter(method => (method as string) !== "legacy");
    s.config = { policy: "authenticated", methods: saved };
    s.verifiedMethods = s.verifiedMethods?.filter(method => (method as string) !== "legacy");
  });
  const origin = process.env.PI_WEB_AUTH_ORIGIN || `http://localhost:${process.env.PORT || "8787"}`;
  const url = new URL("/api/auth/bootstrap", origin); url.searchParams.set("token", token);
  console.log(`${command === "recover" ? "Recovery" : "Enrollment"} URL (single-use, expires in ${minutes}m):\n${url}`);
} else if (command === "print-token") {
  const options = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i], entry = args[i + 1];
    if (!["--name", "--minutes"].includes(flag) || options.has(flag))
      throw new Error(`Unknown or duplicate option: ${flag}`);
    if (!entry || entry.startsWith("--")) throw new Error(`${flag} requires a value`);
    options.set(flag, entry);
  }
  const name = options.get("--name")?.trim();
  if (!name) throw new Error("--name is required");
  const minutesText = options.get("--minutes") ?? "60";
  const minutes = Number(minutesText);
  if (!/^\d+$/.test(minutesText) || !Number.isInteger(minutes) || minutes < 5 || minutes > 1440)
    throw new Error("--minutes must be an integer from 5 to 1440");
  const raw = `piw_${randomSecret()}`, id = randomUUID(), now = Date.now();
  await store.update(s => s.apiTokens.push({ id, name: name.slice(0, 80), hash: hashSecret(raw), createdAt: now, expiresAt: now + minutes * 60_000 }));
  console.log(raw);
} else if (command === "token-create") {
  const name = value("--name"); if (!name) throw new Error("--name is required");
  const days = Math.max(1, Math.min(365, Number(value("--days", "30")))), raw = `piw_${randomSecret()}`, id = randomUUID();
  await store.update(s => s.apiTokens.push({ id, name: name.slice(0, 80), hash: hashSecret(raw), createdAt: Date.now(), expiresAt: Date.now() + days * 86_400_000 }));
  console.log(`API token (shown once): ${raw}\nID: ${id}`);
} else if (command === "token-revoke") {
  const id = args[0]; await store.update(s => { const item = s.apiTokens.find(x => x.id === id); if (!item) throw new Error("Token not found"); item.revokedAt = Date.now(); }); console.log("Revoked.");
} else if (command === "list") {
  const s = await store.read(); console.log(JSON.stringify({ credentials: s.credentials.map(({ publicKey, ...x }) => x), sessions: s.sessions.map(({ hash, ...x }) => x), apiTokens: s.apiTokens.map(({ hash, ...x }) => x) }, null, 2));
} else if (command === "credential-revoke") {
  const id = args[0]; await store.update(s => { const item = s.credentials.find(x => x.id === id); if (!item) throw new Error("Credential not found"); item.revokedAt = Date.now(); bumpRevocationEpoch(s); s.sessions.forEach(x => { if (!x.revokedAt) x.revokedAt = Date.now(); }); }); console.log("Credential and all sessions revoked.");
} else if (command === "sessions-revoke-all") {
  await store.update(s => { bumpRevocationEpoch(s); s.sessions.forEach(x => { if (!x.revokedAt) x.revokedAt = Date.now(); }); }); console.log("All sessions revoked.");
} else {
  console.error("Usage: pi-web auth <bootstrap|recover|list|print-token|token-create|token-revoke|credential-revoke|sessions-revoke-all> [options]"); process.exitCode = 2;
}
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
