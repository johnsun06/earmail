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

export type AuthState = {
  accessToken: string | null;
  email: string | null;
  name: string | null;
  expiresAt: number | null;
};

let state: AuthState = {
  accessToken: getSetting<string | null>("accessToken", null),
  email: getSetting<string | null>("email", null),
  name: getSetting<string | null>("name", null),
  expiresAt: getSetting<number | null>("expiresAt", null),
};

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
}

export function isSignedIn(): boolean {
  if (!state.accessToken) return false;
  if (state.expiresAt && Date.now() > state.expiresAt - 60_000) return false;
  return true;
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
          state = {
            accessToken: resp.access_token,
            email: profile.email || null,
            name: profile.name || null,
            expiresAt: Date.now() + (resp.expires_in ? resp.expires_in * 1000 : 3600_000),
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
  state = { accessToken: null, email: null, name: null, expiresAt: null };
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
    throw new Error("Not signed in");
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
