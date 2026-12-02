# I Have a Game Idea

Turn a messy game braindump into a full game design document, then grow it into a linked wiki for your game, right inside Obsidian.

![The interview in Obsidian's side panel, next to the game design document it writes](https://www.ihaveagameidea.com/img/workspace.png)

[Watch the intro video](https://www.ihaveagameidea.com/) · [Full docs](https://www.ihaveagameidea.com/docs/) · [Report a bug or request a feature](https://github.com/MDRNGameDev/IHAGI-Obsidian/issues/new)

## How to use it

### 1. Start with your idea

Click the gamepad icon in the left ribbon (or run **New idea** from the command palette). Give your game a working title and paste your braindump. Rough, out of order and contradictory is fine. Already have notes? Open the note and run **New idea from note**.

Then choose **Read my idea** (AI interview) or **Start interview** (no API key needed).

### 2. Answer the interview

The interview goes one section at a time: Overview, Core Gameplay & Mechanics, World, Story & Characters, Level Design & Content, Aesthetics, Audio & UI, and Technical & Production.

- **Skip** a question you're not sure about. It goes in the GDD as `[O]`, so you can see what's still open.
- **You decide** hands the choice to the AI. It's marked `[A]`.
- **Back** reopens the previous question so you can change your answer.
- Close Obsidian whenever you like. **Resume** picks up where you stopped.

When it's done you see a preview of `GDD.md`. Nothing is written until you approve it.

### 3. Grow it into a wiki

- **Extract:** right-click inside a section and choose **Extract**. It moves to its own doc (`CHARACTERS.md`, then `characters/KAEL_VARN.md` for one character), and the GDD keeps a short summary and a link.
- **Merge back:** changed your mind? Right-click the extracted doc and choose **Merge this doc back into its parent**.
- **Deepen:** a short interview on any extracted doc that only asks about what's missing.
- **Regenerate GDD:** after you edit extracted docs, rewrites only the summaries whose doc changed.
- **Update idea:** describe a change ("the city is now underwater") and every doc it touches is updated. AI interview only.

Characters, places, factions and items link themselves, and **Check relationships** finds facts only one side mentions. Every change shows a before and after preview first.

### 4. Cover art and the games gallery

Give each game a cover (a landscape image, like a Steam capsule) and browse all your games in `Games.base`.

### Using it with AI coding agents

Everything is plain markdown in your vault, so coding agents like Claude Code or Cursor can read your design before they build a feature. Point them at the game's folder.

## Free and Pro

- **Free:** the interview with no API key or account, or the full AI interview with your own key (Anthropic, OpenAI, Google Gemini, OpenRouter, Ollama, LM Studio or any OpenAI-compatible API).
- **Pro** ($9.99 a month or $96 a year): the AI interview with no key needed. 4 new game interviews and 20 Deepen or Update idea runs a month; Extract and Regenerate are unlimited. Subscribe in the plugin's settings.

## Feedback and support

- **Bugs and feature requests:** [open an issue on GitHub](https://github.com/MDRNGameDev/IHAGI-Obsidian/issues/new). You can also use **Report an issue** at the bottom of the plugin's settings, which fills in your plugin and Obsidian versions for you.
- **Questions, billing and anything else:** [themoderngamedev@gmail.com](mailto:themoderngamedev@gmail.com)

## Disclosures

- **Payment:** the plugin is free. Pro is an optional subscription, paid through Stripe in your browser.
- **Account:** none for Free. Pro needs sign-in with Google or GitHub.
- **Network use:** only for the AI features you choose. With your own key, your braindump, answers and that game's docs go to the AI provider you picked. With Pro, they go to our server, which passes them to Anthropic and doesn't store them. The static interview uses no network at all.
- **No telemetry or ads,** and no files outside your vault.

Details: [privacy policy](https://www.ihaveagameidea.com/privacy/) · [terms](https://www.ihaveagameidea.com/terms/)

## License

[MIT](LICENSE). Building or contributing? See [DEVELOPMENT.md](DEVELOPMENT.md).
