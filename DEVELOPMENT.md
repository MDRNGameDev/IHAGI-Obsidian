# Development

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

## Releasing a new version

1. Bump the version: `npm run release -- --bump 1.0.1` (updates both manifests, `versions.json` and the package versions).
2. Commit and push, then tag it with the exact version and no "v": `git tag 1.0.1 && git push --tags`.
3. The GitHub Action builds the plugin and creates a draft release with `main.js`, `manifest.json` and `styles.css` attached. Review it and publish.

To test locally, copy `release/main.js`, `release/manifest.json` and `release/styles.css` into `<vault>/.obsidian/plugins/i-have-a-game-idea/`.

The interview follows `packages/core/src/spec/SKILL.md` and the layout in `gdd-v2.json`. To move to a new skill version, replace those two files and rebuild.

## Linting

`npm run lint` runs Obsidian's ESLint rules (the same checks as the community directory's automated review). Run it before every release.
