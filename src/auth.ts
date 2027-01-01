import { getSetting, setSetting, removeSetting } from "./storage";

export const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
].join(" ");

declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            callback: (resp: { access_token?: string; error?: string; expires_in?: number }) => void;
            error_callback?: (err: unknown) => void;
          }) => { requestAccessToken: (opts?: { prompt?: string }) => void };
          revoke: (token: string, done: () => void) => void;
        };
      };
    };
  }
}

export const ALLOWED_EMAIL = "jhs10038@nyu.edu";

export function emailMatchesJohn(email: string | null | undefined): boolean {
  return (email || "").trim().toLowerCase() === ALLOWED_EMAIL;
}

export type AuthState = {
  accessToken: string | null;
  email: string | null;
  name: string | null;
  expiresAt: number | null;
  testMode: boolean;
};

let state: AuthState = {
  accessToken: getSetting<string | null>("accessToken", null),
  email: getSetting<string | null>("email", null),
  name: getSetting<string | null>("name", null),
  expiresAt: getSetting<number | null>("expiresAt", null),
  testMode: getSetting<boolean>("testMode", false) && emailMatchesJohn(getSetting<string | null>("email", null)),
};

// Drop a stored Google session if it is not John's account.
if (state.accessToken && !emailMatchesJohn(state.email)) {
  state = { accessToken: null, email: null, name: null, expiresAt: null, testMode: false };
  removeSetting("accessToken");
  removeSetting("email");
  removeSetting("name");
  removeSetting("expiresAt");
  removeSetting("testMode");
}

const listeners = new Set<() => void>();

export function getAuth(): AuthState {
  return state;
}

export function getClientId(): string {
  return getSetting<string>("googleClientId", "").trim();
}

export function setClientId(id: string): void {
  setSetting("googleClientId", id.trim());
}

export function onAuthChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit() {
  for (const fn of listeners) fn();
}

function persist() {
  if (state.accessToken) setSetting("accessToken", state.accessToken);
  else removeSetting("accessToken");
  if (state.email) setSetting("email", state.email);
  else removeSetting("email");
  if (state.name) setSetting("name", state.name);
  else removeSetting("name");
  if (state.expiresAt) setSetting("expiresAt", state.expiresAt);
  else removeSetting("expiresAt");
  if (state.testMode) setSetting("testMode", true);
  else removeSetting("testMode");
}

/** Real Gmail connection. Test mode is not a Gmail connection. */
export function isSignedIn(): boolean {
  if (state.testMode) return false;
  if (!state.accessToken) return false;
  if (state.expiresAt && Date.now() > state.expiresAt - 60_000) return false;
  return emailMatchesJohn(state.email);
}

export function isTestMode(): boolean {
  return state.testMode && emailMatchesJohn(state.email);
}

/** Signed-in layout: real Gmail session or testing sign-in. */
export function isInApp(): boolean {
  return isSignedIn() || isTestMode();
}

export function signInForTesting(rawEmail: string): { ok: true } | { ok: false; message: string } {
  const email = rawEmail.trim();
  if (!emailMatchesJohn(email)) {
    return { ok: false, message: "This test sign-in only works for John's email." };
  }
  state = {
    accessToken: null,
    email: ALLOWED_EMAIL,
    name: "John",
    expiresAt: null,
    testMode: true,
  };
  persist();
  emit();
  return { ok: true };
}

async function fetchProfile(token: string) {
  const res = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error("Could not load Google profile");
  return (await res.json()) as { email?: string; name?: string };
}

export function signIn(): Promise<void> {
  const clientId = getClientId();
  if (!clientId) {
    return Promise.reject(new Error("Add your Google Client ID in Settings first."));
  }
  if (!window.google?.accounts?.oauth2) {
    return Promise.reject(new Error("Google sign-in is still loading. Wait a moment and try again."));
  }

  return new Promise((resolve, reject) => {
    const client = window.google!.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: GMAIL_SCOPES,
      callback: async (resp) => {
        if (resp.error || !resp.access_token) {
          reject(new Error(resp.error || "Sign-in was cancelled"));
          return;
        }
        try {
          const profile = await fetchProfile(resp.access_token);
          if (!emailMatchesJohn(profile.email)) {
            try {
              window.google?.accounts?.oauth2.revoke(resp.access_token, () => undefined);
            } catch {
              /* ignore */
            }
            reject(new Error("This sign-in only works for John's email."));
            return;
          }
          state = {
            accessToken: resp.access_token,
            email: profile.email || null,
            name: profile.name || null,
            expiresAt: Date.now() + (resp.expires_in ? resp.expires_in * 1000 : 3600_000),
            testMode: false,
          };
          persist();
          emit();
          resolve();
        } catch (e) {
          reject(e);
        }
      },
      error_callback: (err) => reject(err instanceof Error ? err : new Error(String(err))),
    });
    client.requestAccessToken({ prompt: "" });
  });
}

export function signOut(): void {
  const token = state.accessToken;
  state = { accessToken: null, email: null, name: null, expiresAt: null, testMode: false };
  persist();
  emit();
  if (token && window.google?.accounts?.oauth2) {
    try {
      window.google.accounts.oauth2.revoke(token, () => undefined);
    } catch {
      /* ignore */
    }
  }
}

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  if (!isSignedIn() || !state.accessToken) {
    throw new Error(isTestMode() ? "Testing mode: real Gmail is not connected." : "Not signed in");
  }
  const headers = new Headers(init.headers || {});
  headers.set("Authorization", `Bearer ${state.accessToken}`);
  const res = await fetch(input, { ...init, headers });
  if (res.status === 401) {
    state.accessToken = null;
    state.expiresAt = null;
    persist();
    emit();
    throw new Error("Session expired. Sign in again.");
  }
  return res;
}
