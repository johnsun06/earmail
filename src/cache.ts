import type { MailListItem, MailMessage } from "./gmail";

const DB_NAME = "earmail-cache";
const DB_VERSION = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("messages")) {
        db.createObjectStore("messages", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("bodies")) {
        db.createObjectStore("bodies", { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("meta")) {
        db.createObjectStore("meta", { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function cacheList(items: MailListItem[]): Promise<void> {
  const db = await openDb();
  const tx = db.transaction("messages", "readwrite");
  const store = tx.objectStore("messages");
  for (const item of items) store.put(item);
  await txDone(tx);
}

export async function readCachedList(): Promise<MailListItem[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("messages", "readonly");
    const req = tx.objectStore("messages").getAll();
    req.onsuccess = () => {
      const rows = (req.result as MailListItem[]) || [];
      rows.sort((a, b) => Number(b.internalDate) - Number(a.internalDate));
      resolve(rows);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function cacheBody(msg: MailMessage): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(["bodies", "messages"], "readwrite");
  tx.objectStore("bodies").put(msg);
  tx.objectStore("messages").put({
    id: msg.id,
    threadId: msg.threadId,
    labelIds: msg.labelIds,
    snippet: msg.snippet,
    internalDate: msg.internalDate,
    from: msg.from,
    to: msg.to,
    subject: msg.subject,
    unread: msg.unread,
    hasAttachment: msg.hasAttachment,
  } satisfies MailListItem);
  await txDone(tx);
}

export async function readCachedBody(id: string): Promise<MailMessage | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction("bodies", "readonly").objectStore("bodies").get(id);
    req.onsuccess = () => resolve((req.result as MailMessage) || null);
    req.onerror = () => reject(req.error);
  });
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  const db = await openDb();
  const tx = db.transaction("meta", "readwrite");
  tx.objectStore("meta").put({ key, value });
  await txDone(tx);
}

export async function getMeta<T>(key: string, fallback: T): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction("meta", "readonly").objectStore("meta").get(key);
    req.onsuccess = () => {
      const row = req.result as { value?: T } | undefined;
      resolve(row?.value ?? fallback);
    };
    req.onerror = () => reject(req.error);
  });
}
