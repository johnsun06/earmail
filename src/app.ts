import "./styles/main.css";
import {
  getAuth,
  getClientId,
  isInApp,
  isSignedIn,
  isTestMode,
  onAuthChange,
  setClientId,
  signIn,
  signInForTesting,
  signOut,
} from "./auth";
import {
  batchModify,
  buildMime,
  createDraft,
  getAttachment,
  getMessage,
  listDrafts,
  listLabels,
  listMessages,
  looksLikeMissingAttachment,
  modifyMessage,
  sendDraft,
  sendRawMime,
  trashMessage,
  type MailListItem,
  type MailMessage,
} from "./gmail";
import { cacheBody, cacheList, readCachedBody, readCachedList } from "./cache";
import {
  SpeechQueue,
  getRate,
  getVoices,
  preferredVoiceURI,
  setPreferredVoiceURI,
  setRate,
  summarizeForSpeech,
  cleanForSpeech,
} from "./tts";
import { dueBatches, listBatches, removeBatch, upsertBatch, type ScheduledBatch } from "./schedule";
import { draftWithAi, getAiKey, setAiKey } from "./ai";
import { el, formatWhen, shortFrom, toast } from "./dom";
import { getSetting, setSetting } from "./storage";
import { COMMON_TIME_ZONES, isoToZonedParts, zonedWallTimeToIso } from "./timezone";

type View = "inbox" | "drafts" | "sent" | "trash" | "settings" | "compose";
type ComposeMode = "new" | "reply";
type PendingSend = { timer: number; cancel: () => void };
type BulkPanel = null | "label" | "move" | "snooze" | "schedule";

const speech = new SpeechQueue();
let view: View = "inbox";
let composeMode: ComposeMode = "new";
let messages: MailListItem[] = [];
let drafts: { id: string; message: MailListItem }[] = [];
let selectedIds = new Set<string>();
let activeId: string | null = null;
let activeMessage: MailMessage | null = null;
let labels: { id: string; name: string; type: string }[] = [];
let syncing = false;
let mobileShowList = true;
let composeAttach: { filename: string; mimeType: string; bytes: Uint8Array }[] = [];
let pendingSends: PendingSend[] = [];
let snoozed: { id: string; until: number }[] = getSetting("snoozed", []);
let scheduleTimer: number | null = null;
let bulkPanel: BulkPanel = null;
let scheduleEditId: string | null = null;
let sendingBatchIds = new Set<string>();

const root = document.getElementById("app")!;

function icon(name: string): HTMLElement {
  return el("i", { className: `ph ph-${name}` });
}

function userLabels() {
  return labels
    .filter((l) => l.type === "user")
    .sort((a, b) => a.name.localeCompare(b.name));
}

function setView(next: View) {
  view = next;
  if (next !== "compose") bulkPanel = null;
  render();
}

async function ensureVoices() {
  if (!("speechSynthesis" in window)) return;
  if (speechSynthesis.getVoices().length) return;
  await new Promise<void>((resolve) => {
    speechSynthesis.onvoiceschanged = () => resolve();
    setTimeout(resolve, 500);
  });
}

async function syncInbox(labelIds: string[] = ["INBOX"]) {
  if (!isSignedIn()) return;
  syncing = true;
  render();
  try {
    const { messages: remote } = await listMessages({ labelIds, maxResults: 40 });
    const now = Date.now();
    snoozed = snoozed.filter((s) => s.until > now);
    setSetting("snoozed", snoozed);
    const snoozeIds = new Set(snoozed.map((s) => s.id));
    messages = remote.filter((m) => !snoozeIds.has(m.id));
    await cacheList(messages);
    labels = await listLabels();
  } catch (e) {
    toast(e instanceof Error ? e.message : "Sync failed");
    messages = await readCachedList();
  } finally {
    syncing = false;
    render();
  }
}

async function syncDrafts() {
  if (!isSignedIn()) return;
  syncing = true;
  render();
  try {
    drafts = await listDrafts();
    labels = await listLabels();
  } catch (e) {
    toast(e instanceof Error ? e.message : "Could not load drafts");
  } finally {
    syncing = false;
    render();
  }
}

async function openMessage(id: string) {
  activeId = id;
  mobileShowList = false;
  render();
  const cached = await readCachedBody(id);
  if (cached) {
    activeMessage = cached;
    render();
  }
  try {
    const msg = await getMessage(id);
    activeMessage = msg;
    await cacheBody(msg);
    if (msg.unread) {
      await modifyMessage(id, [], ["UNREAD"]);
      msg.unread = false;
      messages = messages.map((m) => (m.id === id ? { ...m, unread: false } : m));
    }
  } catch (e) {
    if (!cached) toast(e instanceof Error ? e.message : "Could not open email");
  }
  render();
}

function startScheduleWatcher() {
  if (scheduleTimer != null) window.clearInterval(scheduleTimer);
  scheduleTimer = window.setInterval(async () => {
    if (!isSignedIn()) return;
    const due = dueBatches().filter((b) => !sendingBatchIds.has(b.id));
    for (const batch of due) {
      sendingBatchIds.add(batch.id);
      try {
        for (const draftId of batch.draftIds) {
          await sendDraft(draftId);
        }
        removeBatch(batch.id);
        toast(`Sent scheduled batch (${batch.draftIds.length})`);
        if (view === "drafts") await syncDrafts();
        render();
      } catch (e) {
        toast(e instanceof Error ? e.message : "Scheduled send failed — batch kept");
        render();
      } finally {
        sendingBatchIds.delete(batch.id);
      }
    }
    const now = Date.now();
    const wake = snoozed.filter((s) => s.until <= now);
    if (wake.length) {
      snoozed = snoozed.filter((s) => s.until > now);
      setSetting("snoozed", snoozed);
      if (view === "inbox") await syncInbox();
    }
  }, 15_000);
}

function queueUndoSend(run: () => Promise<void>, label: string) {
  let cancelled = false;
  const timer = window.setTimeout(async () => {
    pendingSends = pendingSends.filter((p) => p.timer !== timer);
    if (cancelled) return;
    try {
      await run();
      toast(label);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Send failed");
    }
    render();
  }, 5000);
  const pending: PendingSend = {
    timer,
    cancel: () => {
      cancelled = true;
      window.clearTimeout(timer);
      pendingSends = pendingSends.filter((p) => p.timer !== timer);
      toast("Send undone");
      render();
    },
  };
  pendingSends.push(pending);
  toast("Sending in 5 seconds…", { label: "Undo", onClick: () => pending.cancel() });
}

function defaultScheduleParts() {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai";
  const iso = new Date(Date.now() + 3600_000).toISOString();
  return { ...isoToZonedParts(iso, tz), tz };
}

function renderLanding() {
  root.replaceChildren(
    el("div", { className: "landing" }, [
      el("section", { className: "landing-hero" }, [
        el("div", {}, [
          el("div", { className: "eyebrow", text: "For John · Gmail in the browser" }),
          el("h1", {}, ["Listen to your inbox.", el("span", { text: " Send drafts in batches." })]),
          el("p", {
            text: "Earmail is a fast Gmail website for your Mac and iPhone. Mail stays on your Google account. Nothing is sent unless you press send.",
          }),
        ]),
        el("div", { className: "hint", style: "color:#A8A29E", text: "Built for one person. No sample inbox." }),
      ]),
      el("section", { className: "landing-panel" }, [
        el("div", { className: "landing-card" }, [
          el("h2", { text: "Connect Gmail" }),
          el("p", {
            className: "hint",
            text: getClientId()
              ? "Your Google Client ID is saved in this browser. Sign in when you are ready."
              : "First, paste the Google Client ID from Settings steps below. It stays on this device only.",
          }),
          getClientId()
            ? el("button", { className: "btn btn-accent", type: "button", id: "sign-in-btn" }, [
                icon("google-logo"),
                "Sign in with Google",
              ])
            : el("button", { className: "btn btn-accent", type: "button", id: "go-settings-btn" }, [
                "Open setup steps",
              ]),
          el("button", { className: "btn btn-ghost", type: "button", id: "landing-settings" }, [
            icon("gear"),
            "Settings",
          ]),
        ]),
        el("div", { className: "landing-card test-signin" }, [
          el("h2", { text: "Testing sign-in" }),
          el("p", {
            className: "hint",
            text: "For testing only. Enter John's email. No password. This does not connect real Gmail.",
          }),
          el("div", { className: "field" }, [
            el("label", { for: "test-email", text: "Email" }),
            el("input", {
              id: "test-email",
              type: "email",
              autocomplete: "email",
              placeholder: "Your email",
              inputmode: "email",
            }),
          ]),
          el("button", { className: "btn btn-accent", type: "button", id: "test-signin-btn" }, ["Sign in for testing"]),
          el("p", { className: "test-error", id: "test-signin-error", role: "alert" }),
        ]),
        el("ul", { className: "feature-list" }, [
          el("li", {}, [icon("speaker-high"), "Offline-friendly browser voices, summary first, then the full email"]),
          el("li", {}, [icon("paper-plane-tilt"), "Bulk send or schedule Gmail drafts while Earmail stays open"]),
          el("li", {}, [icon("lightning"), "Local cache so opening mail feels instant"]),
        ]),
      ]),
    ])
  );

  document.getElementById("sign-in-btn")?.addEventListener("click", async () => {
    try {
      await signIn();
      toast("Signed in");
      await syncInbox();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Sign-in failed");
    }
  });
  document.getElementById("go-settings-btn")?.addEventListener("click", () => setView("settings"));
  document.getElementById("landing-settings")?.addEventListener("click", () => setView("settings"));

  const tryTestSignIn = () => {
    const input = document.getElementById("test-email") as HTMLInputElement | null;
    const err = document.getElementById("test-signin-error");
    const result = signInForTesting(input?.value || "");
    if (!result.ok) {
      if (err) err.textContent = result.message;
      return;
    }
    messages = [];
    drafts = [];
    activeMessage = null;
    view = "inbox";
    render();
  };
  document.getElementById("test-signin-btn")?.addEventListener("click", tryTestSignIn);
  document.getElementById("test-email")?.addEventListener("keydown", (ev) => {
    if ((ev as KeyboardEvent).key === "Enter") {
      ev.preventDefault();
      tryTestSignIn();
    }
  });
}

function renderSettingsOnly() {
  root.replaceChildren(settingsPanel(true));
}

function settingsPanel(standalone = false): HTMLElement {
  const clientId = getClientId();
  const wrap = el("div", {
    className: "settings-wrap",
    style: standalone ? "margin:0 auto;max-width:720px;padding-top:calc(24px + var(--safe-top))" : undefined,
  }, [
    standalone
      ? el("button", { className: "btn btn-ghost", type: "button", id: "back-landing" }, [icon("arrow-left"), "Back"])
      : null,
    el("h2", { text: "Settings" }),
    el("div", { className: "settings-block" }, [
      el("h3", { text: "Google Client ID" }),
      el("p", {
        className: "hint",
        text: "Earmail talks to Gmail from your browser. Google needs a Client ID that lists this website as allowed. The ID is saved only in this browser, never in the GitHub repo.",
      }),
      el("div", { className: "field" }, [
        el("label", { text: "Client ID" }),
        el("input", {
          id: "client-id-input",
          value: clientId,
          placeholder: "Paste your Client ID here",
          autocomplete: "off",
        }),
      ]),
      el("button", { className: "btn btn-accent", type: "button", id: "save-client-id" }, ["Save Client ID"]),
      el("h3", { text: "Plain-language setup" }),
      el("ol", { className: "steps" }, [
        el("li", {
          text: "Open Google Cloud Console and sign in with the same Google account you use for Gmail.",
        }),
        el("li", {
          text: "Prefer Personal mode if this project is only for you. Google’s docs call this “Quick setup for personal use (Personal mode)” on the Personal mode onboarding page. Personal mode apps are not subject to the 7-day test-user login expiration. Personal mode is a one-time choice for a new app and cannot be switched later.",
        }),
        el("li", {
          text: "On that onboarding page, choose Application type: Web application. Add authorized JavaScript origin https://johnsun06.github.io and redirect URI https://johnsun06.github.io/earmail/ (and optionally http://localhost:5173 and http://localhost:5173/earmail/ for local testing). Continue, then copy only the Client ID — you do not need to put a client secret in Earmail.",
        }),
        el("li", {
          text: "Turn on the Gmail API for the project (APIs & Services → Library → Gmail API → Enable) if it is not already on.",
        }),
        el("li", {
          text: "If Personal mode is not available to you, or you already created an External app: on the Audience / OAuth consent screen choose External, add yourself as a test user, and know that while it stays in Testing, Google may ask you to sign in again about every 7 days.",
        }),
        el("li", { text: "Paste the Client ID above, Save, then sign in with Google." }),
      ]),
    ]),
    el("div", { className: "settings-block" }, [
      el("h3", { text: "Listening" }),
      el("div", { className: "field" }, [
        el("label", { text: "Voice" }),
        el("select", { id: "voice-select" }),
      ]),
      el("p", {
        className: "hint",
        text: "Voices marked “Works offline” are stored on this device. Others need a network connection.",
      }),
      el("div", { className: "field" }, [
        el("label", { id: "rate-label", text: `Playback speed: ${getRate().toFixed(1)}x` }),
        el("input", {
          id: "rate-range",
          className: "range-accent",
          type: "range",
          min: "0.7",
          max: "1.8",
          step: "0.1",
          value: String(getRate()),
        }),
      ]),
    ]),
    el("div", { className: "settings-block" }, [
      el("h3", { text: "AI drafting (optional)" }),
      el("p", {
        className: "hint",
        text: "Paste an OpenAI API key if you want AI reply drafts. The key stays in this browser only and is never committed to GitHub. Earmail always shows the draft for you to edit and never sends on its own.",
      }),
      el("div", { className: "field" }, [
        el("label", { text: "OpenAI API key" }),
        el("input", {
          id: "ai-key-input",
          type: "password",
          value: getAiKey(),
          placeholder: "Paste your API key",
          autocomplete: "off",
        }),
      ]),
      el("button", { className: "btn btn-ghost", type: "button", id: "save-ai-key" }, ["Save AI key"]),
    ]),
    isInApp()
      ? el("button", { className: "btn btn-danger", type: "button", id: "sign-out-btn" }, ["Sign out"])
      : null,
  ]);

  queueMicrotask(async () => {
    await ensureVoices();
    const select = wrap.querySelector("#voice-select") as HTMLSelectElement | null;
    if (select) {
      const voices = getVoices().sort((a, b) => Number(b.localService) - Number(a.localService));
      select.replaceChildren(
        el("option", { value: "", text: "Automatic (prefer a voice that works offline)" }),
        ...voices.map((v) =>
          el("option", {
            value: v.voiceURI,
            text: `${v.name} · ${v.lang}${v.localService ? " · Works offline" : " · Needs internet"}`,
            selected: preferredVoiceURI() === v.voiceURI ? true : undefined,
          })
        )
      );
      select.addEventListener("change", () => setPreferredVoiceURI(select.value));
    }
    wrap.querySelector("#rate-range")?.addEventListener("input", (ev) => {
      const v = Number((ev.target as HTMLInputElement).value);
      setRate(v);
      const fieldLabel = wrap.querySelector("#rate-label");
      if (fieldLabel) fieldLabel.textContent = `Playback speed: ${v.toFixed(1)}x`;
    });
  });

  wrap.querySelector("#save-client-id")?.addEventListener("click", () => {
    const v = (wrap.querySelector("#client-id-input") as HTMLInputElement).value;
    setClientId(v);
    toast("Client ID saved on this device");
    render();
  });
  wrap.querySelector("#save-ai-key")?.addEventListener("click", () => {
    setAiKey((wrap.querySelector("#ai-key-input") as HTMLInputElement).value);
    toast("AI key saved on this device");
  });
  wrap.querySelector("#sign-out-btn")?.addEventListener("click", () => {
    signOut();
    messages = [];
    drafts = [];
    activeMessage = null;
    toast("Signed out");
    render();
  });
  wrap.querySelector("#back-landing")?.addEventListener("click", () => {
    view = "inbox";
    render();
  });

  return wrap;
}


function testBanner(): HTMLElement | null {
  if (!isTestMode()) return null;
  return el("div", { className: "test-banner", role: "status" }, [
    el("strong", { text: "Testing mode" }),
    el("span", {
      text: " Real Gmail is not connected, so the inbox cannot load your mail yet. Nothing here is your real mail.",
    }),
  ]);
}

function renderShell() {
  const auth = getAuth();
  const showingList = mobileShowList || view === "settings" || view === "compose";
  const shell = el("div", { className: "shell" });

  const side = el("aside", { className: "sidebar", id: "sidebar" }, [
    el("div", { className: "brand" }, ["Ear", el("span", { text: "mail" })]),
    navBtn("inbox", "tray", "Inbox"),
    navBtn("drafts", "note-pencil", "Drafts"),
    navBtn("compose", "pencil-simple", "New email", () => {
      composeMode = "new";
      composeAttach = [];
    }),
    navBtn("settings", "gear", "Settings"),
    el("div", { className: "sidebar-foot" }, [
      el("div", { text: auth.email || "" }),
      el("div", { text: isTestMode() ? "Testing — Gmail not connected" : syncing ? "Syncing…" : "Cache ready" }),
    ]),
  ]);

  const mobileTop = el("div", { className: "mobile-top" }, [
    el("button", { className: "btn-icon", type: "button", id: "menu-btn", "aria-label": "Menu" }, [icon("list")]),
    el("strong", {
      text:
        view === "settings"
          ? "Settings"
          : view === "compose"
            ? composeMode === "reply"
              ? "Reply"
              : "New email"
            : view === "drafts"
              ? "Drafts"
              : "Inbox",
    }),
    el("button", { className: "btn-icon", type: "button", id: "sync-btn", "aria-label": "Refresh" }, [
      icon("arrows-clockwise"),
    ]),
  ]);

  const listPane = el(
    "section",
    { className: `list-pane${showingList && view !== "settings" && view !== "compose" ? " show" : ""}` },
    [mobileTop.cloneNode(true) as HTMLElement, testBanner(), listToolbar(), bulkPanelEl(), mailListEl()]
  );

  let main: HTMLElement;
  if (view === "settings") {
    main = el("section", { className: "reader show" }, [mobileTop, testBanner(), settingsPanel()]);
  } else if (view === "compose") {
    main = el("section", { className: "reader show" }, [mobileTop, testBanner(), composePanel()]);
  } else {
    main = el("section", { className: `reader${!mobileShowList ? " show" : ""}` }, [
      testBanner(),
      readerToolbar(),
      readerBody(),
      ttsBar(),
    ]);
  }

  shell.append(side, listPane, main);
  root.replaceChildren(shell);

  root.querySelectorAll("#menu-btn").forEach((btn) =>
    btn.addEventListener("click", () => {
      document.getElementById("sidebar")?.classList.toggle("open");
    })
  );
  root.querySelectorAll("#sync-btn").forEach((btn) =>
    btn.addEventListener("click", () => {
      if (view === "drafts") void syncDrafts();
      else void syncInbox();
    })
  );
  side.querySelectorAll(".nav-btn").forEach((b) =>
    b.addEventListener("click", () => side.classList.remove("open"))
  );
}

function navBtn(id: View, ph: string, label: string, before?: () => void) {
  const b = el("button", { className: `nav-btn${view === id ? " active" : ""}`, type: "button" }, [
    icon(ph),
    label,
  ]);
  b.addEventListener("click", () => {
    before?.();
    setView(id);
    if (id === "inbox") void syncInbox(["INBOX"]);
    if (id === "drafts") void syncDrafts();
  });
  return b;
}

function listToolbar() {
  const title = view === "drafts" ? "Drafts" : "Inbox";
  const bar = el("div", { className: "list-toolbar" }, [
    el("h2", { text: title }),
    el("button", { className: "btn-icon", type: "button", title: "Refresh", id: "list-refresh" }, [
      icon("arrows-clockwise"),
    ]),
  ]);
  if (selectedIds.size) {
    bar.append(el("span", { className: "badge", text: String(selectedIds.size) }));
    if (view !== "drafts") {
      bar.append(
        actionBtn("Archive", async () => {
          await batchModify([...selectedIds], [], ["INBOX"]);
          selectedIds.clear();
          bulkPanel = null;
          await syncInbox();
        }),
        actionBtn("Read", async () => {
          await batchModify([...selectedIds], [], ["UNREAD"]);
          selectedIds.clear();
          await syncInbox();
        }),
        actionBtn("Unread", async () => {
          await batchModify([...selectedIds], ["UNREAD"], []);
          selectedIds.clear();
          await syncInbox();
        }),
        actionBtn("Label", () => {
          bulkPanel = bulkPanel === "label" ? null : "label";
          render();
        }),
        actionBtn("Move", () => {
          bulkPanel = bulkPanel === "move" ? null : "move";
          render();
        }),
        actionBtn("Snooze", () => {
          bulkPanel = bulkPanel === "snooze" ? null : "snooze";
          render();
        }),
        actionBtn("Trash", async () => {
          for (const id of selectedIds) await trashMessage(id);
          selectedIds.clear();
          bulkPanel = null;
          await syncInbox();
        })
      );
    } else {
      bar.append(
        actionBtn("Send now", () => sendSelectedDrafts()),
        actionBtn("Schedule", () => {
          scheduleEditId = null;
          bulkPanel = bulkPanel === "schedule" ? null : "schedule";
          render();
        })
      );
    }
  }
  bar.querySelector("#list-refresh")?.addEventListener("click", () => {
    if (view === "drafts") void syncDrafts();
    else void syncInbox();
  });
  return bar;
}

function bulkPanelEl(): HTMLElement | null {
  if (!bulkPanel || !selectedIds.size) {
    if (bulkPanel === "schedule" && scheduleEditId) {
      /* keep schedule edit even if selection cleared */
    } else if (bulkPanel !== "schedule" || !scheduleEditId) {
      return null;
    }
  }

  if (bulkPanel === "label" || bulkPanel === "move") {
    const users = userLabels();
    const panel = el("div", { className: "bulk-panel" }, [
      el("p", {
        className: "hint",
        text:
          bulkPanel === "move"
            ? "Move applies a Gmail label and removes the mail from Inbox."
            : "Add a Gmail label to the selected messages.",
      }),
      users.length
        ? el("div", { className: "field" }, [
            el("label", { text: "Label" }),
            el(
              "select",
              { id: "bulk-label" },
              users.map((l) => el("option", { value: l.id, text: l.name }))
            ),
          ])
        : el("p", {
            className: "hint",
            text: "No custom labels yet. Create one in Gmail, then refresh Earmail.",
          }),
      el("div", { className: "compose-actions" }, [
        el("button", { className: "btn btn-accent", type: "button", id: "bulk-apply", text: bulkPanel === "move" ? "Move" : "Apply label" }),
        el("button", { className: "btn btn-ghost", type: "button", id: "bulk-cancel", text: "Cancel" }),
      ]),
    ]);
    panel.querySelector("#bulk-cancel")?.addEventListener("click", () => {
      bulkPanel = null;
      render();
    });
    panel.querySelector("#bulk-apply")?.addEventListener("click", async () => {
      const sel = panel.querySelector("#bulk-label") as HTMLSelectElement | null;
      if (!sel?.value) {
        toast("Pick a label");
        return;
      }
      const ids = [...selectedIds];
      const moving = bulkPanel === "move";
      if (moving) await batchModify(ids, [sel.value], ["INBOX"]);
      else await batchModify(ids, [sel.value], []);
      selectedIds.clear();
      bulkPanel = null;
      toast(moving ? "Moved" : "Label applied");
      await syncInbox();
    });
    return panel;
  }

  if (bulkPanel === "snooze") {
    const panel = el("div", { className: "bulk-panel" }, [
      el("p", {
        className: "warn",
        text: "Earmail snooze only works while this site is open in a browser. It is not Gmail’s built-in snooze.",
      }),
      el("div", { className: "field" }, [
        el("label", { text: "Hide for how many hours?" }),
        el("input", { id: "snooze-hours", type: "number", min: "1", step: "1", value: "4" }),
      ]),
      el("div", { className: "compose-actions" }, [
        el("button", { className: "btn btn-accent", type: "button", id: "snooze-go", text: "Snooze selected" }),
        el("button", { className: "btn btn-ghost", type: "button", id: "snooze-cancel", text: "Cancel" }),
      ]),
    ]);
    panel.querySelector("#snooze-cancel")?.addEventListener("click", () => {
      bulkPanel = null;
      render();
    });
    panel.querySelector("#snooze-go")?.addEventListener("click", () => {
      const hours = Number((panel.querySelector("#snooze-hours") as HTMLInputElement).value);
      if (!hours || hours < 0) {
        toast("Enter a positive number of hours");
        return;
      }
      const until = Date.now() + hours * 3600_000;
      for (const id of selectedIds) {
        snoozed = snoozed.filter((s) => s.id !== id);
        snoozed.push({ id, until });
      }
      setSetting("snoozed", snoozed);
      selectedIds.clear();
      bulkPanel = null;
      toast("Snoozed in Earmail. Only works while the site is open.");
      void syncInbox();
    });
    return panel;
  }

  if (bulkPanel === "schedule") {
    return scheduleFormPanel();
  }

  return null;
}

function scheduleFormPanel(): HTMLElement {
  const editing = scheduleEditId ? listBatches().find((b) => b.id === scheduleEditId) : null;
  const defaults = editing
    ? { ...isoToZonedParts(editing.whenIso, editing.timeZone), tz: editing.timeZone }
    : defaultScheduleParts();
  const zones = Array.from(new Set([defaults.tz, ...COMMON_TIME_ZONES]));

  const panel = el("div", { className: "bulk-panel" }, [
    el("h3", { text: editing ? "Edit scheduled batch" : "Schedule selected drafts" }),
    el("p", {
      className: "warn",
      text: "This is not Gmail’s scheduled send. The batch only sends while Earmail stays open in a browser.",
    }),
    el("div", { className: "field-row" }, [
      el("div", { className: "field" }, [
        el("label", { text: "Date" }),
        el("input", { id: "sched-date", type: "date", value: defaults.date }),
      ]),
      el("div", { className: "field" }, [
        el("label", { text: "Time" }),
        el("input", { id: "sched-time", type: "time", value: defaults.time }),
      ]),
    ]),
    el("div", { className: "field" }, [
      el("label", { text: "Time zone" }),
      el(
        "select",
        { id: "sched-tz" },
        zones.map((z) => el("option", { value: z, text: z, selected: z === defaults.tz ? true : undefined }))
      ),
    ]),
    el("div", { className: "compose-actions" }, [
      el("button", {
        className: "btn btn-accent",
        type: "button",
        id: "sched-save",
        text: editing ? "Save changes" : "Save schedule",
      }),
      el("button", { className: "btn btn-ghost", type: "button", id: "sched-cancel", text: "Cancel" }),
    ]),
  ]);

  panel.querySelector("#sched-cancel")?.addEventListener("click", () => {
    bulkPanel = null;
    scheduleEditId = null;
    render();
  });
  panel.querySelector("#sched-save")?.addEventListener("click", () => {
    const date = (panel.querySelector("#sched-date") as HTMLInputElement).value;
    const time = (panel.querySelector("#sched-time") as HTMLInputElement).value;
    const tz = (panel.querySelector("#sched-tz") as HTMLSelectElement).value;
    try {
      const iso = zonedWallTimeToIso(date, time, tz);
      if (editing) {
        upsertBatch({ ...editing, whenIso: iso, timeZone: tz });
        toast("Batch updated");
      } else {
        const ids = [...selectedIds];
        if (!ids.length) {
          toast("Select drafts first");
          return;
        }
        upsertBatch({
          id: crypto.randomUUID(),
          draftIds: ids,
          whenIso: iso,
          timeZone: tz,
          label: `${ids.length} drafts`,
          createdAt: new Date().toISOString(),
        });
        selectedIds.clear();
        toast("Batch saved. It sends only while Earmail is open.");
      }
      bulkPanel = null;
      scheduleEditId = null;
      render();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not save schedule");
    }
  });
  return panel;
}

function actionBtn(label: string, fn: () => void | Promise<void>) {
  const b = el("button", { className: "btn btn-ghost", type: "button", text: label });
  b.style.minHeight = "36px";
  b.style.padding = "0 10px";
  b.addEventListener("click", () =>
    void Promise.resolve(fn()).catch((e) => toast(e instanceof Error ? e.message : "Action failed"))
  );
  return b;
}

function mailListEl() {
  const list = el("div", { className: "mail-list" });

  if (view === "drafts") {
    const batches = listBatches();
    if (batches.length) {
      list.append(
        el("div", { className: "banner", style: "margin:12px" }, [
          el("strong", { text: "Scheduled batches (only while Earmail is open)" }),
          ...batches.map((b) => {
            let whenLabel = b.whenIso;
            try {
              whenLabel = new Date(b.whenIso).toLocaleString([], { timeZone: b.timeZone });
            } catch {
              /* keep iso */
            }
            return el("div", {
              style: "margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;align-items:center",
            }, [
              el("span", { text: `${b.draftIds.length} drafts · ${whenLabel} (${b.timeZone})` }),
              actionBtn("Edit", () => {
                scheduleEditId = b.id;
                bulkPanel = "schedule";
                render();
              }),
              actionBtn("Cancel", () => {
                removeBatch(b.id);
                toast("Batch cancelled");
                render();
              }),
            ]);
          }),
        ])
      );
    }
  }

  const rowsEmpty = view === "drafts" ? !drafts.length : !messages.length;
  if (rowsEmpty) {
    list.append(
      el("div", { className: "empty-state" }, [
        el("h3", { text: view === "drafts" ? "No drafts" : "Inbox is empty here" }),
        el("p", {
          text: syncing
            ? "Loading from Gmail…"
            : view === "drafts"
              ? "When Claude (or you) saves drafts in Gmail, they show up here."
              : isTestMode()
              ? "Testing mode. Real Gmail is not connected, so your inbox cannot load yet."
              : "Refresh after you sign in.",
        }),
      ])
    );
    return list;
  }

  if (view === "drafts") {
    for (const d of drafts) list.append(rowEl(d.message, d.id, true));
  } else {
    for (const m of messages) list.append(rowEl(m, m.id, false));
  }
  return list;
}

function rowEl(m: MailListItem, selectKey: string, isDraft: boolean) {
  const checked = selectedIds.has(isDraft ? selectKey : m.id);
  const row = el("div", {
    className: `mail-row${m.unread ? " unread" : ""}${m.id === activeId ? " selected" : ""}`,
  }, [
    el("input", { type: "checkbox", checked: checked ? true : undefined, "aria-label": "Select" }),
    el("div", { style: "min-width:0" }, [
      el("div", { className: "from", text: shortFrom(m.from) || (isDraft ? "Draft" : "") }),
      el("div", { className: "subject", text: m.subject }),
      el("div", { className: "snippet", text: m.snippet }),
    ]),
    el("div", { className: "meta", text: formatWhen(m.internalDate) }),
  ]);
  const box = row.querySelector("input")!;
  box.addEventListener("click", (e) => e.stopPropagation());
  box.addEventListener("change", () => {
    const key = isDraft ? selectKey : m.id;
    if (box.checked) selectedIds.add(key);
    else selectedIds.delete(key);
    render();
  });
  row.addEventListener("click", () => {
    void openMessage(m.id);
  });
  return row;
}

function readerToolbar() {
  const bar = el("div", { className: "reader-toolbar" }, [
    el("button", { className: "btn-icon mobile-top", type: "button", id: "back-list", style: "display:none" }, [
      icon("arrow-left"),
    ]),
    el("button", { className: "btn-icon", type: "button", title: "Archive", id: "arch" }, [icon("archive")]),
    el("button", { className: "btn-icon", type: "button", title: "Trash", id: "tr" }, [icon("trash")]),
    el("button", { className: "btn-icon", type: "button", title: "Snooze", id: "sn" }, [icon("clock")]),
    el("button", { className: "btn-icon", type: "button", title: "Reply", id: "re" }, [icon("arrow-bend-up-left")]),
    el("button", { className: "btn btn-ghost", type: "button", id: "listen-one" }, [icon("speaker-high"), "Listen"]),
  ]);
  queueMicrotask(() => {
    const back = bar.querySelector("#back-list") as HTMLElement;
    if (window.matchMedia("(max-width: 960px)").matches) back.style.display = "inline-flex";
    back.addEventListener("click", () => {
      mobileShowList = true;
      render();
    });
  });
  bar.querySelector("#arch")?.addEventListener("click", async () => {
    if (!activeId) return;
    await batchModify([activeId], [], ["INBOX"]);
    toast("Archived");
    await syncInbox();
  });
  bar.querySelector("#tr")?.addEventListener("click", async () => {
    if (!activeId) return;
    await trashMessage(activeId);
    toast("Moved to Trash");
    activeMessage = null;
    activeId = null;
    await syncInbox();
  });
  bar.querySelector("#sn")?.addEventListener("click", () => {
    if (!activeId) return;
    selectedIds = new Set([activeId]);
    bulkPanel = "snooze";
    mobileShowList = true;
    render();
  });
  bar.querySelector("#re")?.addEventListener("click", () => {
    composeMode = "reply";
    setView("compose");
  });
  bar.querySelector("#listen-one")?.addEventListener("click", () => {
    if (!activeMessage) return;
    const text = activeMessage.bodyText || cleanForSpeech(stripHtml(activeMessage.bodyHtml));
    speech.clear();
    speech.enqueue([
      {
        id: activeMessage.id,
        summary: summarizeForSpeech(text, activeMessage.subject, activeMessage.from),
        body: text,
      },
    ]);
  });
  return bar;
}

function stripHtml(html: string): string {
  const d = document.createElement("div");
  d.innerHTML = html;
  return d.textContent || "";
}

function readerBody() {
  const body = el("div", { className: "reader-body" });
  if (!activeMessage) {
    body.append(
      el("div", { className: "empty-state" }, [
        el("h3", { text: "Pick an email" }),
        el("p", { text: "Your cached mail opens instantly. Sync runs in the background." }),
      ])
    );
    return body;
  }
  const m = activeMessage;
  body.append(
    el("h1", { className: "subject-line", text: m.subject }),
    el("div", { className: "reader-meta", text: `${m.from} · ${formatWhen(m.internalDate)}` })
  );
  if (m.attachments.length) {
    const row = el("div", { className: "attachments" });
    for (const a of m.attachments) {
      const chip = el("div", { className: "attach-chip" }, [
        icon("paperclip"),
        el("span", { text: a.filename || "attachment" }),
        el("button", { className: "btn btn-ghost", type: "button", text: "Add to draft" }),
      ]);
      chip.querySelector("button")!.addEventListener("click", async () => {
        try {
          const bytes = await getAttachment(m.id, a.attachmentId);
          composeAttach.push({ filename: a.filename || "attachment", mimeType: a.mimeType, bytes });
          toast("Attachment queued for your draft");
          composeMode = "reply";
          setView("compose");
        } catch (e) {
          toast(e instanceof Error ? e.message : "Could not fetch attachment");
        }
      });
      chip.draggable = true;
      chip.addEventListener("dragstart", (ev) => {
        ev.dataTransfer?.setData(
          "text/earmail-attach",
          JSON.stringify({
            messageId: m.id,
            attachmentId: a.attachmentId,
            filename: a.filename,
            mimeType: a.mimeType,
          })
        );
      });
      row.append(chip);
    }
    body.append(row);
  }
  if (m.bodyHtml) {
    const frame = el("div", { className: "reader-html" });
    frame.innerHTML = m.bodyHtml;
    body.append(frame);
  } else {
    body.append(el("pre", { style: "white-space:pre-wrap;font-family:var(--font-body)", text: m.bodyText }));
  }
  return body;
}

function ttsBar() {
  const st = speech.status();
  const bar = el("div", { className: "tts-bar" }, [
    el("button", { className: "btn btn-ghost", type: "button", id: "tts-stop" }, [icon("stop"), "Stop"]),
    el("button", { className: "btn btn-ghost", type: "button", id: "tts-skip" }, [icon("skip-forward"), "Skip"]),
    el("button", { className: "btn btn-accent", type: "button", id: "tts-queue" }, [icon("playlist"), "Queue selected"]),
    el("span", {
      className: "hint",
      text: st.speaking
        ? `Playing ${st.phase} · ${st.index + 1}/${st.total}`
        : "Summary first, then the email. Signatures and quoted replies are skipped.",
    }),
  ]);
  bar.querySelector("#tts-stop")?.addEventListener("click", () => speech.stop());
  bar.querySelector("#tts-skip")?.addEventListener("click", () => speech.skip());
  bar.querySelector("#tts-queue")?.addEventListener("click", async () => {
    const ids = selectedIds.size ? [...selectedIds] : activeId ? [activeId] : [];
    if (!ids.length) {
      toast("Select emails to queue");
      return;
    }
    const items = [];
    for (const id of ids) {
      const msg = id === activeMessage?.id ? activeMessage! : await getMessage(id);
      const text = msg.bodyText || cleanForSpeech(stripHtml(msg.bodyHtml));
      items.push({ id, summary: summarizeForSpeech(text, msg.subject, msg.from), body: text });
    }
    speech.enqueue(items);
  });
  return bar;
}

function composePanel(): HTMLElement {
  const reply = composeMode === "reply";
  const m = reply ? activeMessage : null;
  const toDefault = m ? m.from.match(/<([^>]+)>/)?.[1] || m.from : "";
  const subjDefault = m
    ? m.subject.toLowerCase().startsWith("re:")
      ? m.subject
      : `Re: ${m.subject}`
    : "";

  const panel = el("div", { className: "compose-panel" }, [
    el("h2", { text: reply ? "Reply draft" : "New email" }),
    el("div", { className: "banner" }, [
      "AI can help draft text, but Earmail never sends on its own. Review everything before send.",
    ]),
    el("div", { className: "field" }, [el("label", { text: "To" }), el("input", { id: "c-to", value: toDefault })]),
    el("div", { className: "field" }, [
      el("label", { text: "Subject" }),
      el("input", { id: "c-subj", value: subjDefault }),
    ]),
    el("div", { className: "field" }, [
      el("label", { text: "Message" }),
      el("textarea", { id: "c-body", placeholder: "Write your email…" }),
    ]),
    el("div", { className: "field" }, [
      el("label", { text: "AI instruction (optional)" }),
      el("input", { id: "c-ai", placeholder: "e.g. polite follow-up asking for next week" }),
    ]),
    el("div", { className: "compose-actions" }, [
      el("button", { className: "btn btn-ghost", type: "button", id: "c-ai-reply", disabled: m ? undefined : true }, [
        icon("arrow-bend-up-left"),
        "Draft a reply",
      ]),
      el("button", { className: "btn btn-ghost", type: "button", id: "c-ai-new" }, [
        icon("sparkle"),
        activeMessage
          ? "Draft a new email (use this thread as context)"
          : "Draft a new email with AI",
      ]),
    ]),
    el("p", {
      className: "hint",
      text: m
        ? "Choose reply to stay in this thread, or new email to start fresh wording while still using this thread as context. The result always appears above for you to edit."
        : getAiKey()
          ? "No open thread — AI will draft a new email from your instruction only."
          : "AI drafting needs an API key in Settings. The draft always appears here for editing and is never sent on its own.",
    }),
    el("div", { className: "drop-zone", id: "drop" }, [
      "Drag an attachment chip from an open email here. On iPhone, use Add to draft on the attachment.",
    ]),
    el("div", { className: "attachments", id: "c-atts" }),
    el("div", { className: "compose-actions" }, [
      el("button", { className: "btn btn-ghost", type: "button", id: "c-save" }, ["Save Gmail draft"]),
      el("button", { className: "btn btn-accent", type: "button", id: "c-send" }, [
        icon("paper-plane-tilt"),
        "Send (with undo)",
      ]),
    ]),
    el("div", { id: "c-warn" }),
  ]);

  const refreshAtts = () => {
    const box = panel.querySelector("#c-atts")!;
    box.replaceChildren(
      ...composeAttach.map((a, idx) => {
        const chip = el("div", { className: "attach-chip" }, [
          icon("paperclip"),
          a.filename,
          el("button", { className: "btn-icon", type: "button", text: "×" }),
        ]);
        chip.querySelector("button")!.addEventListener("click", () => {
          composeAttach.splice(idx, 1);
          refreshAtts();
        });
        return chip;
      })
    );
  };
  refreshAtts();

  const drop = panel.querySelector("#drop") as HTMLElement;
  drop.addEventListener("dragover", (e) => {
    e.preventDefault();
    drop.classList.add("active");
  });
  drop.addEventListener("dragleave", () => drop.classList.remove("active"));
  drop.addEventListener("drop", async (e) => {
    e.preventDefault();
    drop.classList.remove("active");
    const raw = e.dataTransfer?.getData("text/earmail-attach");
    if (!raw) return;
    try {
      const meta = JSON.parse(raw) as {
        messageId: string;
        attachmentId: string;
        filename: string;
        mimeType: string;
      };
      const bytes = await getAttachment(meta.messageId, meta.attachmentId);
      composeAttach.push({ filename: meta.filename || "attachment", mimeType: meta.mimeType, bytes });
      refreshAtts();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Drop failed");
    }
  });

  const warnEl = panel.querySelector("#c-warn")!;
  const bodyInput = panel.querySelector("#c-body") as HTMLTextAreaElement;
  const updateWarn = () => {
    if (looksLikeMissingAttachment(bodyInput.value, composeAttach.length)) {
      warnEl.replaceChildren(
        el("div", {
          className: "warn",
          text: "Your text mentions an attachment, but nothing is attached yet.",
        })
      );
    } else warnEl.replaceChildren();
  };
  bodyInput.addEventListener("input", updateWarn);

  const runAi = async (mode: "reply" | "new") => {
    try {
      const instruction =
        (panel.querySelector("#c-ai") as HTMLInputElement).value ||
        (mode === "reply" ? "Write a clear reply." : "Write a clear new email.");
      const threadText = activeMessage
        ? `From: ${activeMessage.from}\nSubject: ${activeMessage.subject}\n\n${
            activeMessage.bodyText || stripHtml(activeMessage.bodyHtml)
          }`
        : "";
      if (mode === "reply" && !activeMessage) {
        toast("Open an email first to draft a reply.");
        return;
      }
      const text = await draftWithAi({ mode, threadText, instruction });
      bodyInput.value = text;
      if (mode === "reply") {
        composeMode = "reply";
      } else if (composeMode === "reply") {
        // Keep reply headers unless user asked for a brand-new email from New email screen.
        // For "new email with thread context" while in reply view, clear reply threading fields visually:
        (panel.querySelector("#c-to") as HTMLInputElement).value = "";
        (panel.querySelector("#c-subj") as HTMLInputElement).value = activeMessage
          ? activeMessage.subject.replace(/^(re:\s*)+/i, "")
          : "";
        composeMode = "new";
        panel.querySelector("h2")!.textContent = "New email";
      }
      updateWarn();
      toast("AI draft ready — edit before sending. Nothing was sent.");
    } catch (e) {
      toast(e instanceof Error ? e.message : "AI drafting unavailable");
    }
  };

  panel.querySelector("#c-ai-reply")?.addEventListener("click", () => void runAi("reply"));
  panel.querySelector("#c-ai-new")?.addEventListener("click", () => void runAi("new"));

  panel.querySelector("#c-save")?.addEventListener("click", async () => {
    const to = (panel.querySelector("#c-to") as HTMLInputElement).value;
    const subject = (panel.querySelector("#c-subj") as HTMLInputElement).value;
    const body = bodyInput.value;
    if (isTestMode()) {
      toast("Testing mode: real Gmail is not connected, so drafts cannot be saved yet.");
      return;
    }
    try {
      await createDraft({
        to,
        subject,
        body,
        threadId: composeMode === "reply" ? m?.threadId : undefined,
        attachments: [...composeAttach],
      });
      toast("Saved to Gmail Drafts");
      composeAttach = [];
      await syncDrafts();
      setView("drafts");
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not save draft");
    }
  });

  panel.querySelector("#c-send")?.addEventListener("click", () => {
    const to = (panel.querySelector("#c-to") as HTMLInputElement).value;
    const subject = (panel.querySelector("#c-subj") as HTMLInputElement).value;
    const body = bodyInput.value;
    if (looksLikeMissingAttachment(body, composeAttach.length)) {
      if (!confirm("Your text mentions an attachment, but nothing is attached. Send anyway?")) return;
    }
    if (isTestMode()) {
      toast("Testing mode: real Gmail is not connected, so nothing can be sent.");
      return;
    }
    const atts = [...composeAttach];
    queueUndoSend(async () => {
      const mime = buildMime({ to, subject, body, attachments: atts });
      await sendRawMime(mime);
      composeAttach = [];
    }, "Sent");
  });

  return panel;
}

function sendSelectedDrafts() {
  if (isTestMode()) {
    toast("Testing mode: real Gmail is not connected, so nothing can be sent.");
    return;
  }
  const ids = [...selectedIds];
  if (!ids.length) {
    toast("Select drafts first");
    return;
  }
  queueUndoSend(async () => {
    for (const id of ids) await sendDraft(id);
    selectedIds.clear();
    await syncDrafts();
  }, `Sent ${ids.length} draft(s)`);
}

export function render() {
  if (view === "settings" && !isInApp()) {
    renderSettingsOnly();
    return;
  }
  if (!isInApp()) {
    if (view === "settings") renderSettingsOnly();
    else renderLanding();
    return;
  }
  renderShell();
}

export async function start() {
  speech.onChange = () => {
    if (isInApp() && view !== "settings" && view !== "compose") render();
  };
  onAuthChange(() => {
    render();
    if (isSignedIn()) void syncInbox();
  });
  await ensureVoices();
  startScheduleWatcher();
  if (isSignedIn()) {
    messages = await readCachedList();
    render();
    await syncInbox();
  } else {
    messages = [];
    drafts = [];
    render();
  }
}
