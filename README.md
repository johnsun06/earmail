# Earmail

A fast Gmail website for desktop and iPhone Safari. For John Sun. Mail stays in your Google account. Earmail never sends email on its own.

Live site: https://johnsun06.github.io/earmail/

## What works

- Sign in with Google (after you add a Client ID in Settings)
- Inbox with a local cache so mail opens quickly
- Listen with built-in browser text-to-speech (summary first; skips signatures and quoted replies)
- Drafts list, multi-select send with undo, and schedule-while-open
- Multi-select archive, read/unread, trash, Earmail snooze
- Reply / new email, attachment add (button + drag on desktop)
- Optional AI drafting if you paste an OpenAI key in Settings (stored only in your browser)

## Limits (plain language)

- **Scheduled send** only fires while Earmail is open in a browser. This is not Gmail’s own scheduled send.
- **Snooze** is Earmail’s own hide-until-time. It is not Gmail’s snooze.
- **AI drafting** needs an API key you add yourself. No key is stored in this repo.

## Setup: Google Client ID

1. Open Google Cloud Console and sign in with your Gmail account.
2. Create a project named Earmail (or pick an existing one).
3. Enable **Gmail API** (APIs & Services → Library).
4. Configure the **OAuth consent screen** (External). Add yourself as a test user.
5. Create credentials → **OAuth client ID** → type **Web application**.
6. Authorized JavaScript origins:
   - `https://johnsun06.github.io`
   - `http://localhost:5173` (optional, for local testing)
7. Authorized redirect URIs:
   - `https://johnsun06.github.io/earmail/`
   - `http://localhost:5173/earmail/`
8. Copy the Client ID.
9. Open Earmail → Settings → paste the Client ID → Save → Sign in with Google.

While the consent screen is in **Testing**, Google may ask you to sign in again about every 7 days. That is expected for a personal project.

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
