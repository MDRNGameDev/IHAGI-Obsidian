import { App, Notice, Platform, PluginSettingTab, Setting } from "obsidian";
import type IHaveAGameIdeaPlugin from "../main";
import { PROVIDERS, emptyProUsage, fraction, listModels, providerModel, providerPreset, remaining, resetLabel, type ProviderId, type UsageMeter } from "@ihagi/core";
import { obsidianHttp } from "../platform";
import { pick } from "./modals";
import { DOCS_URL, issueDetails, issueUrl } from "../report";

export class SettingsTab extends PluginSettingTab {
  private fetchedUsage = false;

  constructor(app: App, private plugin: IHaveAGameIdeaPlugin) {
    super(app, plugin);
  }

  hide(): void {
    this.fetchedUsage = false;
  }

  display(): void {
    const { containerEl: el } = this;
    const s = this.plugin.settings;
    el.empty();
    el.addClass("ihagi-settings");
    el.createEl("p", { cls: "setting-item-description", text: "Interview settings for new and existing game projects." });

    // ---- Plan ----
    const plans = el.createDiv({ cls: "ihagi-plans", attr: { role: "radiogroup", "aria-label": "Plan" } });
    const card = (id: "free" | "pro", name: string, price: string, desc: string, note?: string) => {
      const c = plans.createEl("label", { cls: `ihagi-plan ${s.plan === id ? "selected" : ""}` });
      const top = c.createDiv("ihagi-row");
      const left = top.createDiv("ihagi-row");
      const r = left.createEl("input", { type: "radio", attr: { name: "ihagi-plan" } });
      r.checked = s.plan === id;
      r.onchange = async () => { s.plan = id; await this.plugin.saveSettings(); this.display(); };
      left.createEl("b", { text: name });
      top.createEl("b", { text: price });
      c.createDiv({ cls: "setting-item-description", text: desc });
      if (note) c.createDiv({ cls: "ihagi-badge", text: note });
    };
    card("free", "Free", "$0", "The static interview, no key needed. Or add your own AI key (Claude, OpenAI, Gemini and more) for the full AI interview.");
    card("pro", "Pro", "$9.99/mo", "The full AI interview with no key needed. Sign in and use our API, with monthly usage limits. Or $96 a year (save 20%).");

    if (s.plan === "free") {
      new Setting(el)
        .setName("Interview")
        .setDesc(s.freeMode === "static"
          ? "Static: a fixed list of questions for every GDD section, written straight into GDD.md. No key, no cost."
          : "Full AI interview: reads your braindump, asks follow-ups, drafts for you and writes a polished GDD. Uses your own API key.")
        .addDropdown((d) => {
          d.addOption("static", "Static interview (no key)");
          d.addOption("ai", "Full AI interview (your key)");
          d.setValue(s.freeMode).onChange(async (v) => { s.freeMode = v as "static" | "ai"; await this.plugin.saveSettings(); this.display(); });
        });
    }

    if (s.plan === "free" && s.freeMode === "ai") this.providerSettings(el);
    if (s.plan === "pro") {
      this.account(el);
      this.usageMeters(el);
      // Fresh numbers each time the settings open (once per open, then redraw).
      if (s.proAuth && !this.fetchedUsage) {
        this.fetchedUsage = true;
        void this.plugin.refreshProUsage().then((done) => { if (done && this.containerEl.isShown()) this.display(); });
      }
    }

    // ---- Projects ----
    new Setting(el)
      .setName("Projects folder")
      .setDesc("Each game gets its own subfolder here.")
      .addText((t) => t.setValue(s.projectsFolder).onChange(async (v) => { s.projectsFolder = v.trim().replace(/\/+$/, "") || "Games"; await this.plugin.saveSettings(); }));
    new Setting(el)
      .setName("Minimum questions per section")
      .setDesc("Full AI interview only. A floor, not a quota: follow-ups continue until each section is clear.")
      .addText((t) => {
        t.inputEl.type = "number";
        t.inputEl.min = "4";
        t.setValue(String(s.minQuestions)).onChange(async (v) => { s.minQuestions = Math.max(4, parseInt(v) || 4); await this.plugin.saveSettings(); });
      });
    new Setting(el)
      .setName("Preview every update")
      .setDesc("Always on. Every change shows a before → after preview of each affected doc before anything is written.")
      .addToggle((t) => t.setValue(true).setDisabled(true));

    // ---- Help ----
    new Setting(el).setName("Help").setHeading();
    const version = this.plugin.manifest.version;
    new Setting(el)
      .setName("Report an issue")
      .setDesc("Something broken or confusing? Your plugin version, Obsidian version, device and plan are filled in for you. Nothing from your vault, and no keys, is included.")
      .addButton((b) => b.setButtonText("Copy details").onClick(async () => {
        await navigator.clipboard.writeText(issueDetails(version, s));
        new Notice("Details copied.");
      }))
      .addButton((b) => b.setButtonText("Report an issue").setCta().onClick(() => window.open(issueUrl(version, s))));
    new Setting(el)
      .setName("Documentation")
      .setDesc("How the interview, extracting, regenerating and Pro work.")
      .addButton((b) => b.setButtonText("Open docs").onClick(() => window.open(DOCS_URL)));
  }

  /** Free + full AI interview: which AI, its key, its model and (for local or custom) its address. */
  private providerSettings(el: HTMLElement) {
    const s = this.plugin.settings;
    const p = providerPreset(s.provider);
    const save = () => this.plugin.saveSettings();

    new Setting(el)
      .setName("AI provider")
      .setDesc(p.note ?? "Uses your own API key with this provider.")
      .addDropdown((d) => {
        for (const o of PROVIDERS) d.addOption(o.id, o.label);
        d.setValue(p.id).onChange(async (v) => { s.provider = v as ProviderId; await save(); this.display(); });
      });

    if (p.local && Platform.isMobile) {
      el.createDiv({ cls: "setting-item-description mod-warning", text: `${p.label} runs on a computer, so it can't be used from mobile. Pick another provider here.` });
    }

    if (p.editableUrl) {
      new Setting(el)
        .setName("API address")
        .setDesc(p.id === "custom" ? "The base URL of an OpenAI-compatible API, ending before /chat/completions." : `Change this only if ${p.label} runs on another port or machine.`)
        .addText((t) => t
          .setPlaceholder(p.baseUrl || "https://example.com/v1")
          .setValue(s.baseUrls[p.id] ?? "")
          .onChange(async (v) => { s.baseUrls[p.id] = v.trim(); await save(); }));
    }

    if (p.keyRequired || p.id === "custom") {
      new Setting(el)
        .setName(p.keyRequired ? `${p.label.replace(/ \(.*\)$/, "")} API key` : "API key (optional)")
        .setDesc(createFragment((f) => {
          f.appendText("Stored in this vault's plugin data, never written into your notes. ");
          if (p.keyUrl) f.createEl("a", { text: p.keyUrlLabel ?? "Get a key", href: p.keyUrl });
        }))
        .addText((t) => {
          t.inputEl.type = "password";
          t.setPlaceholder(p.keyPlaceholder).setValue(s.apiKeys[p.id] ?? "").onChange(async (v) => { s.apiKeys[p.id] = v.trim(); await save(); });
        });
    } else if (p.keyUrl) {
      new Setting(el)
        .setName(`Set up ${p.label.replace(/ \(.*\)$/, "")}`)
        .setDesc("No key needed. Install it, download a model that supports tool calling, and keep it running while you use the interview.")
        .addButton((b) => b.setButtonText(p.keyUrlLabel ?? "Download").onClick(() => window.open(p.keyUrl)));
    }

    const model = new Setting(el)
      .setName("Model")
      .setDesc(p.models ? "Used for interviews, summaries and writing the GDD." : "Used for interviews, summaries and writing the GDD. The interview needs a model that supports tool calling.");
    if (p.models) {
      model.addDropdown((d) => {
        for (const m of p.models!) d.addOption(m.id, m.label);
        d.setValue(providerModel(s)).onChange(async (v) => { s.models[p.id] = v; await save(); });
      });
    } else {
      let input: { setValue(v: string): unknown } | null = null;
      model.addText((t) => {
        input = t;
        t.setPlaceholder(p.modelPlaceholder).setValue(s.models[p.id] ?? p.defaultModel).onChange(async (v) => { s.models[p.id] = v.trim(); await save(); });
      });
      model.addButton((b) => b.setButtonText("Load models").onClick(async () => {
        b.setDisabled(true).setButtonText("Loading…");
        try {
          const models = await listModels(obsidianHttp, s);
          const id = await pick(this.app, models.map((m) => ({ label: m.label, value: m.id })), `Search ${models.length} models`);
          if (id) { s.models[p.id] = id; input?.setValue(id); await save(); }
        } catch (e) {
          new Notice((e as Error).message);
        } finally {
          b.setDisabled(false).setButtonText("Load models");
        }
      }));
    }

    if (p.fastModel) {
      new Setting(el)
        .setName(`Use ${p.fastModel.label} for summaries`)
        .setDesc(`Extract and Regenerate write their short summaries with the faster, cheaper ${p.fastModel.label}. The interview and your GDD always use the model above.`)
        .addToggle((t) => t.setValue(s.fastSummaries !== false).onChange(async (v) => { s.fastSummaries = v; await save(); }));
    }

    if (p.id !== "anthropic") {
      el.createDiv({ cls: "setting-item-description ihagi-provider-note", text: "The interview is built and tested on Claude. Other models work, but quality varies: smaller models may skip questions or write messier docs." });
    }
  }

  /** Pro: this month's usage, one bar per limit. */
  private usageMeters(el: HTMLElement) {
    const live = this.plugin.settings.proUsage;
    const usage = live ?? emptyProUsage();
    const box = el.createDiv({ cls: `ihagi-usage${live ? "" : " is-preview"}` });

    const head = box.createDiv("ihagi-usage-head");
    head.createEl("b", { text: "Usage this month" });
    const reset = resetLabel(usage.resetsAt);
    if (reset) head.createSpan({ cls: "ihagi-muted ihagi-small", text: reset });

    const meter = (label: string, m: UsageMeter) => {
      const row = box.createDiv("ihagi-meter");
      const top = row.createDiv("ihagi-meter-top");
      top.createSpan({ text: label });
      top.createSpan({ cls: "ihagi-meter-count", text: `${m.used} of ${m.limit}` });
      const f = fraction(m);
      const bar = row.createDiv({
        cls: `ihagi-meter-bar${f >= 1 ? " is-full" : f >= 0.8 ? " is-low" : ""}`,
        attr: { role: "progressbar", "aria-label": label, "aria-valuemin": "0", "aria-valuemax": String(m.limit), "aria-valuenow": String(m.used) },
      });
      bar.createDiv({ cls: "ihagi-meter-fill" }).style.width = `${Math.round(f * 100)}%`;
      const left = remaining(m);
      row.createDiv({ cls: "ihagi-muted ihagi-small", text: left === 0 ? "None left this month" : `${left} left` });
    };
    meter("New game interviews", usage.interviews);
    meter("Deepen and Update idea", usage.aiRuns);

    const unl = box.createDiv("ihagi-meter-top ihagi-meter-unlimited");
    unl.createSpan({ text: "Extract and Regenerate" });
    unl.createSpan({ cls: "ihagi-meter-count", text: "Unlimited" });

    const signedIn = !!this.plugin.settings.proAuth;
    const err = this.plugin.proUsageError;
    if (signedIn && err) box.createEl("p", { cls: "ihagi-usage-error ihagi-small", text: `Couldn't load your usage: ${err}` });
    box.createEl("p", {
      cls: "ihagi-muted ihagi-small",
      text: live || signedIn
        ? "An interview counts once, when it starts. Resuming is free."
        : "Sign in to see your usage. An interview counts once, when it starts; resuming is free.",
    });
  }

  /** Pro: sign in with Google or GitHub, or show who's signed in. */
  private account(el: HTMLElement) {
    const s = this.plugin.settings;
    const auth = s.proAuth;

    if (auth) {
      const u = auth.user;
      const how = u.provider === "github" ? "GitHub" : u.provider === "google" ? "Google" : "your account";
      new Setting(el)
        .setName("Account")
        .setDesc(`Signed in as ${u.email || u.name}${u.name && u.email ? ` (${u.name})` : ""}, with ${how}.`)
        .addButton((b) => b.setButtonText("Sign out").onClick(async () => {
          b.setDisabled(true);
          await this.plugin.signOut();
        }));
      this.subscription(el);
      return;
    }

    const pending = s.pendingSignIn;
    if (pending) {
      new Setting(el)
        .setName("Finish signing in")
        .setDesc("Finish in your browser. When it asks to open Obsidian, allow it.")
        .addButton((b) => b.setButtonText("Cancel").onClick(() => void this.plugin.cancelSignIn()));
    }

    const box = el.createDiv("ihagi-signin");
    box.createEl("b", { text: pending ? "Or start again" : "Sign in to Pro" });
    box.createEl("p", { cls: "ihagi-muted ihagi-small", text: "Free needs no account. Pro uses one so we can run the AI for you and track your monthly limits." });

    const buttons = box.createDiv("ihagi-signin-buttons");
    const go = (method: "google" | "github", label: string) => {
      const b = buttons.createEl("button", { text: `Continue with ${label}` });
      b.onclick = async () => {
        const done = busy(b, "Opening your browser…");
        if (await this.plugin.startSignIn(method)) this.display();
        else done();
      };
    };
    go("google", "Google");
    go("github", "GitHub");

    box.createEl("p", {
      cls: "ihagi-muted ihagi-small",
      text: Platform.isMobile ? "Sign-in opens in your browser, then comes back to Obsidian." : "Sign-in opens in your browser, then asks to come back to Obsidian.",
    });
  }

  /** Pro, signed in: choose a plan, or see yours and manage it in Stripe. */
  private subscription(el: HTMLElement) {
    const info = this.plugin.proPlan;
    if (!info) return; // still loading; the tab redraws when the server answers
    const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" }) : "");
    const manage = (b: { setButtonText(t: string): any; setDisabled(d: boolean): any; onClick(f: () => unknown): any }, label = "Manage subscription") =>
      b.setButtonText(label).onClick(async () => {
        const done = busy((b as unknown as { buttonEl: HTMLButtonElement }).buttonEl, "Opening…");
        await this.plugin.openBilling({ portal: true });
        done();
      });

    if (info.active) {
      const plan = info.plan === "yearly" ? "yearly ($96 a year)" : info.plan === "monthly" ? "monthly ($9.99 a month)" : "active";
      const when = day(info.renewsAt);
      new Setting(el)
        .setName("Plan")
        .setDesc(`Pro, ${plan}. ${info.cancelAtPeriodEnd ? `Cancelled: you keep Pro until ${when}.` : when ? `Renews on ${when}.` : ""}`.trim())
        .addButton((b) => manage(b));
      return;
    }

    if (info.status === "past_due") {
      new Setting(el)
        .setName("Payment problem")
        .setDesc("Your last payment didn't go through. Update your card to keep Pro.")
        .addButton((b) => manage(b, "Update payment").setCta());
      return;
    }

    const box = el.createDiv("ihagi-signin");
    box.createEl("b", { text: "Choose a plan" });
    box.createEl("p", { cls: "ihagi-muted ihagi-small", text: "Payment opens in your browser with Stripe. Cancel any time." });
    const buttons = box.createDiv("ihagi-signin-buttons");
    buttons.addClass("ihagi-plan-buttons");
    const plan = (which: "monthly" | "yearly", label: string, note: string, best = false) => {
      const b = buttons.createEl("button", { cls: `ihagi-plan-btn${best ? " is-best" : ""}` });
      b.createSpan({ cls: "ihagi-plan-price", text: label });
      b.createSpan({ cls: "ihagi-plan-note", text: note });
      b.onclick = async () => {
        const done = busy(b, "Opening Stripe…");
        await this.plugin.openBilling({ checkout: which });
        done();
      };
    };
    plan("monthly", "$9.99 a month", "Cancel any time");
    plan("yearly", "$96 a year", "Save 20%", true);
    box.createEl("p", { cls: "ihagi-muted ihagi-small", text: "After paying, choose Back to Obsidian, or reopen these settings." });
    if (info.status === "canceled") {
      new Setting(el).setName("Past subscription").setDesc("Your earlier Pro subscription has ended.").addButton((b) => manage(b, "Billing history"));
    }
  }
}

/**
 * Shows a spinner and a short label on a button while something loads (and stops double clicks).
 * Returns a function that puts the button back as it was.
 */
function busy(b: HTMLButtonElement, label: string): () => void {
  const before = Array.from(b.childNodes);
  b.disabled = true;
  b.addClass("is-busy");
  b.setAttr("aria-busy", "true");
  b.empty();
  b.createSpan({ cls: "ihagi-btn-spinner", attr: { "aria-hidden": "true" } });
  b.createSpan({ text: label });
  return () => {
    b.empty();
    b.append(...before);
    b.disabled = false;
    b.removeClass("is-busy");
    b.removeAttribute("aria-busy");
  };
}
