// Pro sign-in through Supabase Auth, without the Supabase SDK.
//
// Flow (PKCE):
//   1. The plugin makes a random verifier and its SHA-256 challenge, and saves the verifier.
//   2. It opens the browser at Supabase's /authorize (Google or GitHub) or asks for an email link.
//   3. After sign-in, Supabase redirects to obsidian://i-have-a-game-idea-auth?code=...
//   4. The plugin swaps the code + verifier for a session (access and refresh tokens).
// The verifier never leaves this device until step 4, so a stolen code alone is useless.
//
// Only the public (publishable) key lives here. The service key belongs on the Pro server.

import type { HttpClient } from "../ai/types";

export const SUPABASE_URL = "https://kigbjqunjqhiiblnlkof.supabase.co";
export const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_N0nD4KcsvwGxanjzuGeHVA_NNJJ-nOZ";

/** The obsidian:// action the plugin listens for. Add it to Supabase's Redirect URLs. */
export const AUTH_ACTION = "i-have-a-game-idea-auth";

export type OAuthProvider = "google" | "github";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  avatarUrl: string;
  /** How they signed in: google, github or email */
  provider: string;
}

export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  /** Unix seconds */
  expiresAt: number;
  user: AuthUser;
}

/** A sign-in started on this device and not finished yet. */
export interface PendingSignIn {
  verifier: string;
  method: OAuthProvider | "email";
  /** Unix ms */
  startedAt: number;
  email?: string;
}

export class AuthError extends Error {}

/** Pending sign-ins older than this are dropped (an email link can sit in an inbox for a while). */
export const PENDING_TTL_MS = 60 * 60 * 1000;

// ---------------------------------------------------------------- PKCE

function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function createPkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(48)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)) };
}

// ---------------------------------------------------------------- URLs

/**
 * Where Supabase sends the browser back to. `vaultId` makes Obsidian open the right vault.
 * Use the vault's ID, not its name: Supabase rewrites spaces in the link as "+", which
 * Obsidian doesn't read back as spaces, so a name like "My Games" isn't found. IDs are plain hex.
 */
export function redirectUrl(vaultId?: string): string {
  const id = vaultId && /^[A-Za-z0-9_-]+$/.test(vaultId) ? vaultId : "";
  return `obsidian://${AUTH_ACTION}${id ? `?vault=${id}` : ""}`;
}

/** The page to open in the browser for Google or GitHub sign-in. */
export function authorizeUrl(provider: OAuthProvider, challenge: string, redirectTo: string): string {
  const q = new URLSearchParams({ provider, redirect_to: redirectTo, code_challenge: challenge, code_challenge_method: "s256" });
  return `${SUPABASE_URL}/auth/v1/authorize?${q.toString()}`;
}

// ---------------------------------------------------------------- API calls

const headers = (accessToken?: string): Record<string, string> => ({
  "content-type": "application/json",
  apikey: SUPABASE_PUBLISHABLE_KEY,
  ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
});

function errorText(json: unknown, fallback: string): string {
  const j = json as { error_description?: unknown; msg?: unknown; message?: unknown; error?: unknown } | undefined;
  const msg = j?.error_description ?? j?.msg ?? j?.message ?? j?.error;
  return typeof msg === "string" && msg ? msg : fallback;
}

async function post(http: HttpClient, path: string, body: unknown, accessToken?: string) {
  try {
    return await http.postJson(`${SUPABASE_URL}/auth/v1/${path}`, headers(accessToken), body);
  } catch (e) {
    throw new AuthError(`Couldn't reach the sign-in service. Check your internet connection. (${(e as Error).message})`);
  }
}

/** Supabase's session reply. Any field can be missing. */
interface SessionReply {
  access_token?: string; refresh_token?: string; expires_at?: unknown; expires_in?: unknown;
  user?: {
    id?: unknown; email?: string;
    user_metadata?: { email?: string; full_name?: string; name?: string; user_name?: string; avatar_url?: string; picture?: string };
    app_metadata?: { provider?: string };
  };
}

export function parseSession(reply: unknown, now: number = Date.now()): AuthSession {
  const json = reply as SessionReply | undefined;
  if (!json?.access_token || !json?.refresh_token || !json?.user?.id) throw new AuthError("The sign-in service sent an incomplete reply. Try again.");
  const u = json.user;
  const meta = u.user_metadata ?? {};
  const expiresAt = Number(json.expires_at) || Math.floor(now / 1000) + (Number(json.expires_in) || 3600);
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    expiresAt,
    user: {
      id: String(u.id),
      email: String(u.email ?? meta.email ?? ""),
      name: String(meta.full_name ?? meta.name ?? meta.user_name ?? ""),
      avatarUrl: String(meta.avatar_url ?? meta.picture ?? ""),
      provider: String(u.app_metadata?.provider ?? "email"),
    },
  };
}

/** Email a sign-in link. The link comes back to Obsidian like the Google and GitHub flows. */
export async function requestEmailLink(http: HttpClient, email: string, challenge: string, redirectTo: string): Promise<void> {
  const clean = email.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) throw new AuthError("Enter a valid email address.");
  const res = await post(http, `otp?redirect_to=${encodeURIComponent(redirectTo)}`, {
    email: clean,
    create_user: true,
    code_challenge: challenge,
    code_challenge_method: "s256",
  });
  if (res.status === 429) throw new AuthError("Too many sign-in emails. Wait a minute, then try again.");
  if (res.status >= 400) throw new AuthError(errorText(res.json, `Couldn't send the sign-in email (error ${res.status}).`));
}

/** Swap the code from the redirect, plus the saved verifier, for a session. */
export async function exchangeCode(http: HttpClient, code: string, verifier: string): Promise<AuthSession> {
  const res = await post(http, "token?grant_type=pkce", { auth_code: code, code_verifier: verifier });
  if (res.status >= 400) throw new AuthError(`Sign-in didn't finish: ${errorText(res.json, `error ${res.status}`)}. Try again.`);
  return parseSession(res.json);
}

export async function refreshSession(http: HttpClient, refreshToken: string): Promise<AuthSession> {
  const res = await post(http, "token?grant_type=refresh_token", { refresh_token: refreshToken });
  if (res.status === 400 || res.status === 401) throw new AuthError("Your sign-in has expired. Sign in again.");
  if (res.status >= 400) throw new AuthError(errorText(res.json, `Couldn't refresh your sign-in (error ${res.status}).`));
  return parseSession(res.json);
}

/** A session that's good for at least another minute, refreshing it if needed. */
export async function freshSession(http: HttpClient, s: AuthSession, now: number = Date.now()): Promise<AuthSession> {
  return s.expiresAt * 1000 - now > 60_000 ? s : refreshSession(http, s.refreshToken);
}

/** Ends the session on the server. Signing out locally still works if this fails. */
export async function signOutRemote(http: HttpClient, accessToken: string): Promise<void> {
  try {
    await http.postJson(`${SUPABASE_URL}/auth/v1/logout?scope=local`, headers(accessToken), {});
  } catch {
    /* offline: the local sign-out is what matters */
  }
}

/**
 * The obsidian:// redirect's parameters → what to do.
 * Supabase puts errors in the query (and sometimes the fragment) as error / error_description.
 */
export function readRedirect(params: Record<string, string | undefined>): { code: string } | { error: string } {
  if (params.error || params.error_description || params.error_code) {
    const why = (params.error_description ?? params.error ?? params.error_code ?? "").replace(/\+/g, " ");
    return { error: why ? `Sign-in was cancelled or failed: ${why}` : "Sign-in was cancelled or failed." };
  }
  if (params.code) return { code: params.code };
  return { error: "The sign-in link was missing its code. Try signing in again." };
}

export function pendingExpired(p: PendingSignIn, now: number = Date.now()): boolean {
  return now - p.startedAt > PENDING_TTL_MS;
}
