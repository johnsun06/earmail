import { getSetting, setSetting } from "./storage";

export function getAiKey(): string {
  return getSetting<string>("openaiApiKey", "");
}

export function setAiKey(key: string): void {
  setSetting("openaiApiKey", key.trim());
}

export async function draftWithAi(opts: {
  mode: "reply" | "new";
  threadText: string;
  instruction: string;
}): Promise<string> {
  const key = getAiKey();
  if (!key) {
    throw new Error("AI drafting needs an API key. Add one in Settings. It stays in this browser only.");
  }
  const system =
    opts.mode === "reply"
      ? "You write email replies for John Sun. Keep a natural, clear tone. Return only the email body text, no subject line."
      : "You write new emails for John Sun. Keep a natural, clear tone. Return only the email body text, no subject line.";
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: "gpt-4o-mini",
      temperature: 0.5,
      messages: [
        { role: "system", content: system },
        {
          role: "user",
          content: `Instruction: ${opts.instruction}\n\nThread context:\n${opts.threadText.slice(0, 12000)}`,
        },
      ],
    }),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`AI draft failed (${res.status}). ${err.slice(0, 180)}`);
  }
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const text = data.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error("AI returned an empty draft.");
  return text;
}
