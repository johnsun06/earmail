# Earmail

A fast Gmail website for desktop and iPhone Safari. For John Sun. Mail stays in your Google account. Earmail never sends email on its own.

Live site: https://johnsun06.github.io/earmail/

## What works

- Sign in with Google (after you add a Client ID in Settings)
- Inbox with a local cache so mail opens quickly
- Listen with built-in browser text-to-speech (summary first; skips signatures and quoted replies)
- Drafts list, multi-select send with undo, and schedule-while-open (timezone-aware form)
- Multi-select archive, read/unread, label, move, Earmail snooze, trash
- Reply vs New email (separate), attachment add (button + drag), attachments included when saving a Gmail draft
- Optional AI drafting with a clear choice: reply in thread, or new email using thread as context (stored API key in browser only)

## Limits (plain language)

- **Scheduled send** only fires while Earmail is open in a browser. This is not Gmail’s own scheduled send.
- **Snooze** is Earmail’s own hide-until-time. It is not Gmail’s snooze.
- **AI drafting** needs an API key you add yourself. No key is stored in this repo.

## Setup: Google Client ID

1. Open Google Cloud Console with your Gmail account.
2. Prefer **Personal mode** if Earmail is only for you. Google’s docs call this “Quick setup for personal use (Personal mode)” on the Personal mode onboarding page. Personal mode avoids the 7-day test-user login expiration. It is a one-time choice for a new app.
3. Choose Application type **Web application**. Authorized JavaScript origin: `https://johnsun06.github.io`. Redirect URI: `https://johnsun06.github.io/earmail/`. Optionally add `http://localhost:5173` and `http://localhost:5173/earmail/` for local testing. Copy the Client ID only — Earmail does not need a client secret in the site.
4. Enable the **Gmail API** for the project if it is not already on.
5. If Personal mode is not available, or you already use an External app in Testing, add yourself as a test user and expect Google may ask you to sign in again about every 7 days.
6. Open Earmail → Settings → paste the Client ID → Save → Sign in with Google.

## Develop locally

```bash
npm install
npm run dev
```

## Build for GitHub Pages

The production build writes to `docs/` (used by GitHub Pages).

```bash
npm run build
```

## Privacy

- No OAuth client secrets belong in this repository.
- Client IDs and optional AI keys are stored in your browser’s local storage only.
