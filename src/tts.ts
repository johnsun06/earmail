import { getSetting, setSetting } from "./storage";

export type VoiceChoice = {
  name: string;
  lang: string;
  localService: boolean;
  voiceURI: string;
};

function cleanForSpeech(text: string): string {
  let t = text;
  // Drop quoted reply blocks
  t = t.replace(/^>+.*$/gm, "");
  t = t.replace(/\nOn .* wrote:\n[\s\S]*$/i, "");
  t = t.replace(/\nFrom: .*\nSent: .*\n[\s\S]*$/i, "");
  // Common signature / disclaimer markers
  t = t.replace(/\n--\s*\n[\s\S]*$/m, "");
  t = t.replace(/\n_{3,}[\s\S]*$/m, "");
  t = t.replace(/\nDisclaimer:[\s\S]*$/i, "");
  t = t.replace(/\nThis (e-?mail|message) (and any attachments )?(is|are) confidential[\s\S]*$/i, "");
  t = t.replace(/\nSent from my iPhone[\s\S]*$/i, "");
  t = t.replace(/\s+/g, " ").trim();
  return t;
}

export function summarizeForSpeech(text: string, subject: string, from: string): string {
  const clean = cleanForSpeech(text);
  const first = clean.slice(0, 220).trim();
  const who = from.replace(/<.*>/, "").trim() || "Unknown sender";
  return `Summary. From ${who}. Subject: ${subject || "no subject"}. ${first}${clean.length > 220 ? "…" : ""}`;
}

export function getVoices(): VoiceChoice[] {
  if (!("speechSynthesis" in window)) return [];
  return speechSynthesis.getVoices().map((v) => ({
    name: v.name,
    lang: v.lang,
    localService: v.localService,
    voiceURI: v.voiceURI,
  }));
}

export function preferredVoiceURI(): string {
  return getSetting<string>("ttsVoiceURI", "");
}

export function setPreferredVoiceURI(uri: string): void {
  setSetting("ttsVoiceURI", uri);
}

export function getRate(): number {
  return getSetting<number>("ttsRate", 1);
}

export function setRate(rate: number): void {
  setSetting("ttsRate", rate);
}

type QueueItem = { id: string; summary: string; body: string };

export class SpeechQueue {
  private queue: QueueItem[] = [];
  private index = -1;
  private speaking = false;
  private phase: "idle" | "summary" | "body" = "idle";
  onChange: (() => void) | null = null;

  status() {
    return {
      speaking: this.speaking,
      phase: this.phase,
      index: this.index,
      total: this.queue.length,
      currentId: this.index >= 0 ? this.queue[this.index]?.id : null,
    };
  }

  private emit() {
    this.onChange?.();
  }

  clear() {
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    this.queue = [];
    this.index = -1;
    this.speaking = false;
    this.phase = "idle";
    this.emit();
  }

  enqueue(items: QueueItem[], start = true) {
    this.queue.push(...items);
    this.emit();
    if (start && !this.speaking) this.playFrom(this.queue.length === items.length ? 0 : this.index + 1);
  }

  playFrom(index: number) {
    if (!("speechSynthesis" in window)) return;
    if (index < 0 || index >= this.queue.length) return;
    speechSynthesis.cancel();
    this.index = index;
    this.speakSummary();
  }

  skip() {
    if (!this.queue.length) return;
    if (this.phase === "summary") {
      this.speakBody();
      return;
    }
    const next = this.index + 1;
    if (next < this.queue.length) this.playFrom(next);
    else this.clear();
  }

  stop() {
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    this.speaking = false;
    this.phase = "idle";
    this.emit();
  }

  private pickVoice(): SpeechSynthesisVoice | null {
    const voices = speechSynthesis.getVoices();
    const pref = preferredVoiceURI();
    if (pref) {
      const hit = voices.find((v) => v.voiceURI === pref);
      if (hit) return hit;
    }
    const localEn = voices.find((v) => v.localService && /^en/i.test(v.lang));
    if (localEn) return localEn;
    return voices.find((v) => /^en/i.test(v.lang)) || voices[0] || null;
  }

  private utter(text: string, onend: () => void) {
    const u = new SpeechSynthesisUtterance(text);
    const voice = this.pickVoice();
    if (voice) u.voice = voice;
    u.rate = getRate();
    u.onend = () => onend();
    u.onerror = () => {
      this.speaking = false;
      this.phase = "idle";
      this.emit();
    };
    this.speaking = true;
    this.emit();
    speechSynthesis.speak(u);
  }

  private speakSummary() {
    const item = this.queue[this.index];
    if (!item) return;
    this.phase = "summary";
    this.utter(item.summary, () => this.speakBody());
  }

  private speakBody() {
    const item = this.queue[this.index];
    if (!item) return;
    this.phase = "body";
    const body = cleanForSpeech(item.body) || "No readable text in this email.";
    this.utter(body, () => {
      const next = this.index + 1;
      if (next < this.queue.length) this.playFrom(next);
      else {
        this.speaking = false;
        this.phase = "idle";
        this.emit();
      }
    });
  }
}

export { cleanForSpeech };
