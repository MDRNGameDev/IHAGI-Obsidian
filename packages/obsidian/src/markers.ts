// Hides the summary block markers in Live Preview:
//
//   <!-- ihagi:extract src="characters/HARRY.md" hash="…" -->   ← hidden
//   **Full details:** [[characters/HARRY|Harry]]
//   …summary…
//   <!-- /ihagi:extract -->                                       ← hidden
//
// They stay in the file as plain HTML comments (the plugin needs them to regenerate summaries,
// and any markdown tool ignores them). Reading view already hides HTML comments; in Live Preview
// a marker line shows again while the cursor is on it, so it can still be edited or deleted.
// Source mode shows everything.

import { RangeSetBuilder } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { editorLivePreviewField } from "obsidian";

const MARKER = /^\s*<!--\s*\/?ihagi:(?:extract|cover)\b[^>]*-->\s*$/;
const hidden = Decoration.line({ class: "ihagi-marker-hidden" });

function isLivePreview(view: EditorView): boolean {
  return view.state.field(editorLivePreviewField, false) === true;
}

function build(view: EditorView): DecorationSet {
  const out = new RangeSetBuilder<Decoration>();
  if (!isLivePreview(view)) return out.finish();
  const { doc, selection } = view.state;
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = doc.lineAt(pos);
      const cursorHere = selection.ranges.some((r) => r.from <= line.to && r.to >= line.from);
      if (!cursorHere && MARKER.test(line.text)) out.add(line.from, line.from, hidden);
      pos = line.to + 1;
    }
  }
  return out.finish();
}

export const hideExtractMarkers = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = build(view);
    }
    update(u: ViewUpdate) {
      const modeChanged = isLivePreview(u.view) !== (u.startState.field(editorLivePreviewField, false) === true);
      if (u.docChanged || u.viewportChanged || u.selectionSet || modeChanged) this.decorations = build(u.view);
    }
  },
  { decorations: (v) => v.decorations },
);
