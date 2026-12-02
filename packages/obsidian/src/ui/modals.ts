import { App, Modal, SuggestModal } from "obsidian";

/** Pick one string from a list. Resolves null if dismissed. */
export function pick(app: App, items: { label: string; value: string; note?: string }[], placeholder: string): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    class Picker extends SuggestModal<{ label: string; value: string; note?: string }> {
      getSuggestions(q: string) {
        const l = q.toLowerCase();
        return items.filter((i) => i.label.toLowerCase().includes(l));
      }
      renderSuggestion(i: { label: string; note?: string }, el: HTMLElement) {
        el.createDiv({ text: i.label });
        if (i.note) el.createEl("small", { text: i.note, cls: "ihagi-muted" });
      }
      onChooseSuggestion(i: { value: string }) { done = true; resolve(i.value); }
      onClose() { window.setTimeout(() => { if (!done) resolve(null); }, 0); }
    }
    const m = new Picker(app);
    m.setPlaceholder(placeholder);
    m.open();
  });
}

/** List both-sides mismatches. Resolves true if the developer wants the AI to fix them. */
export function showIssues(app: App, game: string, messages: string[], canFix = true): Promise<boolean> {
  return new Promise((resolve) => {
    let answered = false;
    new (class extends Modal {
      onOpen() {
        this.titleEl.setText(`${game}: ${messages.length} mismatch${messages.length === 1 ? "" : "es"}`);
        const ul = this.contentEl.createEl("ul");
        for (const m of messages) ul.createEl("li", { text: m });
        this.contentEl.createEl("p", {
          cls: "setting-item-description",
          text: canFix
            ? "Fixing opens an Update idea session: every change is previewed before anything is written."
            : "Edit the docs above so both sides match. (With the full AI interview and your own API key, the AI can fix these for you.)",
        });
        const row = this.contentEl.createDiv("modal-button-container");
        row.createEl("button", { text: "Close" }).onclick = () => this.close();
        if (canFix) {
          const ok = row.createEl("button", { text: "Fix with AI", cls: "mod-cta" });
          ok.onclick = () => { answered = true; resolve(true); this.close(); };
        }
      }
      onClose() { if (!answered) resolve(false); }
    })(app).open();
  });
}

/** Yes / no confirmation. */
export function confirm(app: App, title: string, body: string, yes: string): Promise<boolean> {
  return new Promise((resolve) => {
    let answered = false;
    const m = new (class extends Modal {
      onOpen() {
        this.titleEl.setText(title);
        this.contentEl.createEl("p", { text: body });
        const row = this.contentEl.createDiv("modal-button-container");
        row.createEl("button", { text: "Cancel" }).onclick = () => this.close();
        const ok = row.createEl("button", { text: yes, cls: "mod-cta" });
        ok.onclick = () => { answered = true; resolve(true); this.close(); };
      }
      onClose() { if (!answered) resolve(false); }
    })(app);
    m.open();
  });
}

const ACCEPT = "image/png,image/jpeg,image/webp,image/gif,image/avif,image/svg+xml";

/** A file input that works on desktop and mobile. Calls back with the chosen image. */
export function imageInput(parent: HTMLElement, label: string, onFile: (f: File) => void | Promise<void>): HTMLInputElement {
  const lab = parent.createEl("label", { cls: "ihagi-upload" });
  lab.createSpan({ text: label });
  const input = lab.createEl("input", { type: "file", attr: { accept: ACCEPT } });
  input.onchange = () => { const f = input.files?.[0]; if (f) void onFile(f); };
  return input;
}

export function extOf(f: File): string {
  const fromName = f.name.split(".").pop()?.toLowerCase();
  if (fromName && fromName !== f.name.toLowerCase()) return fromName === "jpeg" ? "jpg" : fromName;
  return (f.type.split("/")[1] ?? "png").replace("svg+xml", "svg").replace("jpeg", "jpg");
}

export interface CoverActions {
  title: string;
  /** Resource URL of the current cover, for the preview. */
  currentSrc: string | null;
  upload: (f: File) => Promise<void>;
  pickFromVault: () => Promise<void>;
  remove: () => Promise<void>;
}

/** Set, replace or remove a game's cover art. */
export class CoverModal extends Modal {
  constructor(app: App, private a: CoverActions) { super(app); }

  onOpen() {
    this.titleEl.setText(`Cover art · ${this.a.title}`);
    const el = this.contentEl;
    el.addClass("ihagi-cover-modal");
    if (this.a.currentSrc) el.createEl("img", { cls: "ihagi-cover-preview", attr: { src: this.a.currentSrc, alt: `Current cover for ${this.a.title}` } });
    else el.createEl("p", { cls: "setting-item-description", text: "No cover yet. It shows as the card image in your Games gallery." });
    el.createEl("p", { cls: "setting-item-description", text: "Covers show landscape, like a Steam header capsule. For the sharpest result use 920×430 (or any 460×215 shape)." });
    const row = el.createDiv("modal-button-container");
    imageInput(row, "Upload image", async (f) => { await this.a.upload(f); this.close(); });
    row.createEl("button", { text: "Choose from vault" }).onclick = async () => { this.close(); await this.a.pickFromVault(); };
    if (this.a.currentSrc) row.createEl("button", { text: "Remove", cls: "mod-warning" }).onclick = async () => { await this.a.remove(); this.close(); };
  }
}
