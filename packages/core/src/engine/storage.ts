/**
 * Everything the core needs from a platform's file system. Paths are platform paths
 * (for Obsidian, vault-relative like "Games/Starfall/GDD.md"). Each platform supplies one.
 */
export interface Storage {
  /** Markdown files under a folder, recursively, skipping folders whose names start with "." */
  listMarkdown(folder: string): Promise<string[]>;
  /** Names of the files directly inside a folder (any type), or [] if it doesn't exist */
  listFiles(folder: string): Promise<string[]>;
  read(path: string): Promise<string | null>;
  /** Create or overwrite, creating parent folders as needed */
  write(path: string, content: string): Promise<void>;
  /** Move a doc to the trash (or delete it where there's no trash) */
  remove(path: string): Promise<void>;
  /** Plugin data files (sessions). May live in hidden folders the note APIs don't show. */
  readData(path: string): Promise<string | null>;
  writeData(path: string, content: string): Promise<void>;
}

/** An in-memory Storage, for tests and for platforms that sync docs some other way. */
export class MemoryStorage implements Storage {
  files = new Map<string, string>();
  async listMarkdown(folder: string) {
    return [...this.files.keys()].filter((p) => p.startsWith(folder + "/") && p.endsWith(".md") && !p.slice(folder.length + 1).split("/").some((seg) => seg.startsWith(".")));
  }
  async listFiles(folder: string) {
    return [...this.files.keys()].filter((p) => p.startsWith(folder + "/") && !p.slice(folder.length + 1).includes("/")).map((p) => p.split("/").pop()!);
  }
  async read(path: string) { return this.files.get(path) ?? null; }
  async write(path: string, content: string) { this.files.set(path, content); }
  async remove(path: string) { this.files.delete(path); }
  async readData(path: string) { return this.files.get(path) ?? null; }
  async writeData(path: string, content: string) { this.files.set(path, content); }
}
