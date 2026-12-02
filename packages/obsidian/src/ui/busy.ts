// A spinner on a button while something loads; shared by the panel and the settings.

export /**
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
