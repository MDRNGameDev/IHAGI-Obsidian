import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createPkce, authorizeUrl, redirectUrl, requestEmailLink, exchangeCode, freshSession, readRedirect, parseSession, pendingExpired,
  AuthError, SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, AUTH_ACTION, type AuthSession,
} from "../src/auth/supabase.ts";
import type { HttpClient } from "../src/ai/types.ts";

function fakeHttp(reply: { status: number; json: any }) {
  const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
  const http: HttpClient = { async postJson(url, headers, body) { calls.push({ url, headers, body }); return reply; } };
  return { http, calls };
}

const sessionJson = {
  access_token: "at", refresh_token: "rt", expires_in: 3600, expires_at: 2_000_000_000,
  user: { id: "u1", email: "dev@example.com", app_metadata: { provider: "github" }, user_metadata: { user_name: "devgal", avatar_url: "https://a/x.png" } },
};

test("PKCE: verifier and SHA-256 challenge, base64url", async () => {
  const { verifier, challenge } = await createPkce();
  assert.match(verifier, /^[A-Za-z0-9_-]{43,128}$/);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  assert.equal(challenge, Buffer.from(digest).toString("base64url"));
  assert.notEqual((await createPkce()).verifier, verifier);
});

test("authorize and redirect URLs", () => {
  assert.equal(redirectUrl(), `obsidian://${AUTH_ACTION}`);
  assert.equal(redirectUrl("8f3c2a1b9d0e4f56"), `obsidian://${AUTH_ACTION}?vault=8f3c2a1b9d0e4f56`);
  // Anything that isn't a plain ID (like a vault name with spaces) is left out: Obsidian then uses the open vault.
  assert.equal(redirectUrl("MDRN_ Game Studio"), `obsidian://${AUTH_ACTION}`);
  const u = new URL(authorizeUrl("google", "CH", redirectUrl("V")));
  assert.equal(u.origin + u.pathname, `${SUPABASE_URL}/auth/v1/authorize`);
  assert.equal(u.searchParams.get("provider"), "google");
  assert.equal(u.searchParams.get("code_challenge"), "CH");
  assert.equal(u.searchParams.get("code_challenge_method"), "s256");
  assert.equal(u.searchParams.get("redirect_to"), "obsidian://i-have-a-game-idea-auth?vault=V");
});

test("email link request", async () => {
  const { http, calls } = fakeHttp({ status: 200, json: {} });
  await requestEmailLink(http, " dev@example.com ", "CH", "obsidian://x");
  assert.equal(calls[0].url, `${SUPABASE_URL}/auth/v1/otp?redirect_to=obsidian%3A%2F%2Fx`);
  assert.equal(calls[0].headers.apikey, SUPABASE_PUBLISHABLE_KEY);
  assert.deepEqual(calls[0].body, { email: "dev@example.com", create_user: true, code_challenge: "CH", code_challenge_method: "s256" });
  await assert.rejects(requestEmailLink(http, "not-an-email", "CH", "x"), /valid email/);
  await assert.rejects(requestEmailLink(fakeHttp({ status: 429, json: {} }).http, "a@b.co", "CH", "x"), /Too many/);
});

test("code exchange → session", async () => {
  const { http, calls } = fakeHttp({ status: 200, json: sessionJson });
  const s = await exchangeCode(http, "CODE", "VER");
  assert.equal(calls[0].url, `${SUPABASE_URL}/auth/v1/token?grant_type=pkce`);
  assert.deepEqual(calls[0].body, { auth_code: "CODE", code_verifier: "VER" });
  assert.equal(calls[0].headers.authorization, undefined); // only the apikey; the publishable key isn't a JWT
  assert.deepEqual(s.user, { id: "u1", email: "dev@example.com", name: "devgal", avatarUrl: "https://a/x.png", provider: "github" });
  assert.equal(s.expiresAt, 2_000_000_000);
  await assert.rejects(exchangeCode(fakeHttp({ status: 400, json: { error_description: "invalid flow state" } }).http, "C", "V"), /invalid flow state/);
  assert.throws(() => parseSession({ access_token: "x" }), AuthError);
});

test("sessions refresh shortly before they expire", async () => {
  const now = 1_700_000_000_000;
  const s: AuthSession = { accessToken: "old", refreshToken: "rt", expiresAt: now / 1000 + 3600, user: { id: "u", email: "", name: "", avatarUrl: "", provider: "email" } };
  const { http, calls } = fakeHttp({ status: 200, json: sessionJson });
  assert.equal(await freshSession(http, s, now), s);
  assert.equal(calls.length, 0);
  const refreshed = await freshSession(http, { ...s, expiresAt: now / 1000 + 30 }, now);
  assert.equal(refreshed.accessToken, "at");
  assert.deepEqual(calls[0].body, { refresh_token: "rt" });
  await assert.rejects(freshSession(fakeHttp({ status: 400, json: {} }).http, { ...s, expiresAt: 0 }, now), /expired/);
});

test("reading the obsidian:// redirect", () => {
  assert.deepEqual(readRedirect({ action: AUTH_ACTION, code: "abc" }), { code: "abc" });
  assert.match((readRedirect({ error: "access_denied", error_description: "User+cancelled" }) as any).error, /User cancelled/);
  assert.match((readRedirect({}) as any).error, /missing its code/);
  assert.equal(pendingExpired({ verifier: "v", method: "google", startedAt: 0 }, 2 * 60 * 60 * 1000), true);
  assert.equal(pendingExpired({ verifier: "v", method: "google", startedAt: 0 }, 60_000), false);
});
