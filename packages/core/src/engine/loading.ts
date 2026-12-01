// Loading lines shown while the AI works, picked by what the interview is on.
// The side panel cycles through them every few seconds.

const LINES: Record<string, string[]> = {
  reading: [
    "Reading your braindump…",
    "Sorting ideas into sections…",
    "Spotting the fun parts…",
    "Looking for loose threads…",
    "Taking notes in the margins…",
  ],
  "1": [
    "Polishing the elevator pitch…",
    "Sharpening your three pillars…",
    "Picturing your players…",
    "Drawing the scope line…",
    "Finding what makes it yours…",
  ],
  "2": [
    "Tightening the core loop…",
    "Mapping buttons to fun…",
    "Balancing win and loss…",
    "Wiring up the systems…",
    "Placing the save points…",
  ],
  "3": [
    "Building the world…",
    "Writing the lore…",
    "Plotting the story beats…",
    "Casting your characters…",
    "Giving the villain a motive…",
  ],
  "4": [
    "Sketching the world map…",
    "Pacing the difficulty curve…",
    "Hiding secrets in the levels…",
    "Stocking the item shop…",
    "Rolling for loot…",
  ],
  "5": [
    "Mixing the color palette…",
    "Tuning the soundtrack…",
    "Laying out the HUD…",
    "Checking every button is readable…",
    "Picking the sound of a footstep…",
  ],
  "6": [
    "Choosing the right engine…",
    "Setting the frame rate target…",
    "Counting the assets…",
    "Planning the milestones…",
    "Estimating the build size…",
  ],
  gdd: [
    "Writing your GDD…",
    "Filling in the tables…",
    "Adding the color swatches…",
    "Double-checking every section…",
    "Linking the names together…",
  ],
  character: ["Getting to know them…", "Writing their backstory…", "Checking who they know…", "Picking their outfit…"],
  location: ["Walking the streets…", "Mapping the landmarks…", "Asking who lives here…", "Lighting the scene…"],
  faction: ["Reading their charter…", "Counting their members…", "Finding their rivals…"],
  item: ["Polishing the gear…", "Balancing the stats…", "Writing the item card…"],
  deepen: ["Reading the doc…", "Finding what's missing…", "Thinking of good questions…"],
  update: ["Tracing the change through your docs…", "Checking what else it touches…", "Updating the links…"],
};

/**
 * The loading lines for what the session is on.
 * `current` is the tracker's current round, e.g. "3 World, Story & Characters" or "Deepen · CHARACTERS".
 */
export function loadingLines(o: { current?: string; kind?: string; docType?: string }): string[] {
  const cur = (o.current ?? "").trim();
  if (o.kind === "update") return LINES.update;
  if (o.kind === "deepen" || /^deepen\b/i.test(cur)) return LINES[o.docType ?? ""] ?? LINES.deepen;
  if (!cur) return LINES.reading;
  if (/gdd|writing|wrap/i.test(cur)) return LINES.gdd;
  const n = cur.match(/^(\d)/)?.[1];
  if (n && LINES[n]) return LINES[n];
  const byWord: [RegExp, string][] = [
    [/overview|pitch|pillar/i, "1"], [/gameplay|mechanic|loop|control/i, "2"], [/world|story|character|lore/i, "3"],
    [/level|content|item/i, "4"], [/aesthetic|audio|art|ui\b/i, "5"], [/technical|production|milestone/i, "6"],
  ];
  for (const [re, key] of byWord) if (re.test(cur)) return LINES[key];
  return LINES.reading;
}
