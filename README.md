# I Have a Game Idea

Turn a messy game braindump into a full Game Design Document, then grow it into a linked wiki for your game, right inside Obsidian.

Paste your idea however it comes to you. A guided interview walks through all six sections of a GDD, one at a time, and writes `GDD.md`. When a section gets big, **extract** it into its own linked doc (`CHARACTERS.md`, then `characters/WREN.md`), **deepen** it with a short interview, and **regenerate** the GDD's summaries when your docs change. The result is plain, linked markdown that you, your team and any AI coding agent can read.

Website and docs: [ihaveagameidea.com](https://www.ihaveagameidea.com) · [Docs](https://www.ihaveagameidea.com/docs/) · [Privacy](https://www.ihaveagameidea.com/privacy/) · [Terms](https://www.ihaveagameidea.com/terms/)

## Features

- **A full GDD from your braindump:** six sections and 19 subsections, written as `GDD.md`. Skipped questions are marked `[O]` so you can see what's still open.
- **Extract:** move any section into its own doc. The GDD keeps a short summary and a link.
- **Deepen:** a short interview on any extracted doc that only asks about what's missing.
- **Regenerate:** rewrites only the summaries whose doc changed.
- **Update idea:** describe a change and every affected doc is updated (AI interview only).
- **Automatic links** for characters, places, factions and items, and **relationship checks** that find facts only one side mentions.
- **Cover art and a games gallery** (an Obsidian Bases card view), and a home screen in the side panel.
- **A preview before every change.** Nothing is written to your vault until you approve it.

## Getting started

1. Install from Obsidian's Community plugins and enable it.
2. Click the gamepad icon in the left ribbon to open the home screen.
3. Choose **New idea**, give it a title and paste your braindump.

Full guide: [Docs](https://www.ihaveagameidea.com/docs/).

## Plans

| | Free | Pro |
|---|---|---|
| Price | $0 | $9.99 a month or $96 a year |
| Static interview (fixed questions) | Yes, no key or account | Yes |
| Full AI interview | With your own API key | Included, no key |
| Account | Not needed | Required |
| Limits | None | 4 new game interviews and 20 Deepen or Update idea runs a month; Extract and Regenerate unlimited |

## Disclosures

These are the things Obsidian asks plugins to state clearly.

**Payment.** The plugin is free. **Pro** is an optional paid subscription ($9.99 a month or $96 a year) that runs the AI interview for you. Payments are handled by Stripe in your browser; the plugin never sees card details. Everything else works without paying.

**Account.** Free needs no account. **Pro** requires signing in with Google or GitHub (through Supabase). Your sign-in token is stored in this plugin's settings file in your vault.

**Network use.** The plugin only connects to the internet for the AI features you choose:

| When | Connects to | What is sent | Why |
|---|---|---|---|
| Free, static interview | Nothing | Nothing | |
| Free, AI interview with your own key | The provider you pick: `api.anthropic.com` (Anthropic), `api.openai.com` (OpenAI), `generativelanguage.googleapis.com` (Google Gemini), `openrouter.ai` (OpenRouter), your own computer (Ollama, LM Studio), or an address you enter | Your braindump, your answers, and the docs in that game's folder when a task needs them | The AI asks the questions and writes the docs |
| Loading a provider's model list (settings) | That provider's `/models` address | Your API key, to authenticate | So you can pick a model |
| Pro | `kigbjqunjqhiiblnlkof.supabase.co` (our server and sign-in), which passes AI requests to Anthropic | The same game content as above, plus your sign-in token | To run the AI for you and track your monthly limits. Game content isn't stored. |
| Pro sign-in, subscribing, managing | Opens your browser at Google, GitHub, Supabase or Stripe | Nothing from your vault | Signing in and payments |

Nothing from your vault is sent except the game content listed above, and only when you start an AI task. See the [privacy policy](https://www.ihaveagameidea.com/privacy/).

**Telemetry and ads.** None. The plugin has no analytics, tracking or ads.

**Files outside your vault.** None. The plugin only reads and writes inside your vault (by default in the `Games` folder).

**Source code.** Fully open source under the [MIT license](LICENSE).

## Development

```bash
npm install          # once, at the repo root
npm test             # core tests
npm run build        # type check + build packages/obsidian/main.js
npm run dev          # watch build
npm run release      # build, then copy the release files to release/ and sync the root manifest
```

This is a monorepo: a platform-free core plus the Obsidian plugin, and the Pro server.

```
packages/
  core/       @ihagi/core: GDD layout, interview engine, doc tree, extract and regenerate,
              linking, both-sides checks, AI providers, Pro sign-in. No platform code.
  obsidian/   The Obsidian plugin: storage and HTTP adapters, side panel, commands, settings.
server/       The Pro server (Supabase Edge Functions + Postgres). See server/README.md.
```

`packages/obsidian/manifest.json` is the source of truth for the version. `npm run release` copies it (and `versions.json`) to the repo root, where Obsidian's directory reads them.

### Releasing a new version

1. Bump the version: `npm run release -- --bump 1.0.1` (updates both manifests, `versions.json` and the package versions).
2. Commit and push, then tag it with the exact version and no "v": `git tag 1.0.1 && git push --tags`.
3. The GitHub Action builds the plugin and creates a draft release with `main.js`, `manifest.json` and `styles.css` attached. Review it and publish.

   First time only, put the Action in place: `mkdir -p .github/workflows && mv scripts/github-release-workflow.yml .github/workflows/release.yml`

To test locally, copy `release/main.js`, `release/manifest.json` and `release/styles.css` into `<vault>/.obsidian/plugins/i-have-a-game-idea/`.

The interview follows `packages/core/src/spec/SKILL.md` and the layout in `gdd-v2.json`. To move to a new skill version, replace those two files and rebuild.
