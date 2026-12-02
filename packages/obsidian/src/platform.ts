// Obsidian's implementations of the core's Storage and HttpClient.

import { App, normalizePath, requestUrl, TFile, TFolder } from "obsidian";
import type { HttpClient, Storage } from "@ihagi/core";

export class ObsidianStorage implements Storage {
  constructor(private app: App) {}

  async listMarkdown(folder: string): Promise<string[]> {
    const root = this.app.vault.getAbstractFileByPath(normalizePath(folder));
    if (!(root instanceof TFolder)) return [];
    const out: string[] = [];
    const walk = (f: TFolder) => {
      for (const c of f.children) {
        if (c instanceof TFolder) { if (!c.name.startsWith(".")) walk(c); }
        else if (c instanceof TFile && c.extension === "md") out.push(c.path);
      }
    };
    walk(root);
    return out;
  }

  async listFiles(folder: string): Promise<string[]> {
    const root = this.app.vault.getAbstractFileByPath(normalizePath(folder));
    return root instanceof TFolder ? root.children.filter((c) => c instanceof TFile).map((c) => c.name) : [];
  }

  async read(path: string): Promise<string | null> {
    const f = this.app.vault.getAbstractFileByPath(normalizePath(path));
    return f instanceof TFile ? this.app.vault.read(f) : null;
  }

  async write(path: string, content: string): Promise<void> {
    const p = normalizePath(path);
    const f = this.app.vault.getAbstractFileByPath(p);
    if (f instanceof TFile) return this.app.vault.modify(f, content);
    await ensureFolders(this.app, p);
    await this.app.vault.create(p, content);
  }

  async remove(path: string): Promise<void> {
    const f = this.app.vault.getAbstractFileByPath(normalizePath(path));
    if (f instanceof TFile) await this.app.fileManager.trashFile(f);
  }

  async readData(path: string): Promise<string | null> {
    const p = normalizePath(path);
    return (await this.app.vault.adapter.exists(p)) ? this.app.vault.adapter.read(p) : null;
  }

  async writeData(path: string, content: string): Promise<void> {
    const p = normalizePath(path);
    const dir = p.slice(0, p.lastIndexOf("/"));
    if (dir && !(await this.app.vault.adapter.exists(dir))) await this.app.vault.adapter.mkdir(dir);
    await this.app.vault.adapter.write(p, content);
  }
}

export async function ensureFolders(app: App, filePath: string) {
  const parts = filePath.split("/").slice(0, -1);
  let cur = "";
  for (const part of parts) {
    cur = cur ? `${cur}/${part}` : part;
    if (!app.vault.getAbstractFileByPath(cur)) await app.vault.createFolder(cur);
  }
}

/** requestUrl goes through Obsidian, so it works on desktop and mobile without CORS problems. */
export const obsidianHttp: HttpClient = {
  async postJson(url, headers, body) {
    const res = await requestUrl({ url, method: "POST", throw: false, headers, body: JSON.stringify(body) });
    let json: unknown = null;
    try { json = res.json; } catch { /* not JSON */ }
    return { status: res.status, json };
  },
  async getJson(url, headers) {
    const res = await requestUrl({ url, method: "GET", throw: false, headers });
    let json: unknown = null;
    try { json = res.json; } catch { /* not JSON */ }
    return { status: res.status, json };
  },
};
