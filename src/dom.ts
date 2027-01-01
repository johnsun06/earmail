export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | boolean | number | undefined | null> = {},
  children: (Node | string | null | undefined)[] = []
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "className") node.setAttribute("class", String(v));
    else if (k === "text") node.textContent = String(v);
    else if (k.startsWith("on") && typeof v === "string") continue;
    else if (v === true) node.setAttribute(k, "");
    else node.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (child == null) continue;
    node.append(child instanceof Node ? child : document.createTextNode(child));
  }
  return node;
}

export function formatWhen(ms: number | string): string {
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function shortFrom(from: string): string {
  const m = from.match(/^"?([^"<]+)"?\s*</);
  if (m) return m[1].trim();
  return from.split("@")[0] || from;
}

export function toast(message: string, action?: { label: string; onClick: () => void }) {
  let stack = document.querySelector(".toast-stack") as HTMLDivElement | null;
  if (!stack) {
    stack = el("div", { className: "toast-stack" });
    document.body.append(stack);
  }
  const t = el("div", { className: "toast" }, [message]);
  if (action) {
    const b = el("button", { type: "button", text: action.label });
    b.addEventListener("click", () => {
      action.onClick();
      t.remove();
    });
    t.append(b);
  }
  stack.append(t);
  setTimeout(() => t.remove(), action ? 8000 : 4000);
}
