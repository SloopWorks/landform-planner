import type { ARLayer, ARPath } from "../shared/ar-contract.ts";
import { lineMeasurements } from "./ar-math.ts";

interface Context {
  name: string;
  line: string;
  count: number;
  field: boolean;
  proposedGrade?: boolean;
  spatial: boolean;
  credit: string;
}
interface Lesson {
  title: string;
  text(context: Context): string;
  action?: ["details" | "layers" | "flags" | "spatial" | "view", string];
}

// Add feature lessons here. Use the live study and capability checks instead of
// hard-coded sample counts. Actions only open a panel, never request a sensor.
const lessons: Lesson[] = [
  {
    title: "Find your bearings",
    text: ({ name, line }) =>
      "Explore " +
      name +
      " in preview without a camera. Drag to look around or use the arrow keys. The locator points north. Use the crosshair button beside " +
      line +
      " to bring it back into view.",
    action: ["details", "Inspect line"],
  },
  {
    title: "Read the land",
    text: ({ count }) =>
      "Use the arrows to change lines. Tap the distance for length, relief and sources. Choose from " +
      count +
      " groups for this study. Compare one ground surface with any number of lines. Read its color key under Layers or open Legend on the tabletop. Missing data stays unknown. Use Edit on the map to choose project layers and inspect notes. Capture opens a separate camera for photos or short clips. GPS and direction are optional. Review the flag before sharing.",
    action: ["layers", "Choose layers"],
  },
  {
    title: "Check two flags",
    text: ({ field, proposedGrade }) =>
      proposedGrade
        ? "The preview follows a proposed grade. Clear the proposal in Edit before using the original survey for field placement."
        : field
        ? "Set A and B at known ground marks at least 3 m apart. In Camera, stand at A and sight the base of B. Check another landmark, then turn in place. Recheck after moving. Never rely on this overlay for staking or digging."
        : "This terrain supports overview only. Try the preview from A to rehearse a sight line. Use a fine bare-earth survey for field placement.",
    action: ["flags", "Review flags"],
  },
  {
    title: "Place a tabletop",
    text: ({ spatial }) =>
      spatial
        ? "Open Low tabletop and look down, or choose Place on surface and select the steady ring. Select clear space for the headset menu. Hold Move or Size to adjust a panel, then release to save. Reset layout restores the panels. Reset places the study again."
        : "Spatial AR needs a compatible browser with positional tracking. On supported devices you can look down at a miniature terrain model or place it on a desk. This device can explore the preview.",
    action: ["spatial", "Spatial AR"],
  },
  {
    title: "Turn and inspect",
    text: ({ spatial }) =>
      spatial
        ? "Pinch with both hands outside the panels. Twist to turn, spread to zoom and push or pull to move the tabletop. On a phone, drag two fingers up to push away or down to bring it closer. Turn & zoom has buttons too. Look for the gold highlight and select a line or pin. Keep details open while moving the model or selecting another feature. Choose Legend, then Pin legend to keep the movable key beside the model."
        : "In preview, use the line arrows to choose a feature and tap its distance for details. Open Layers to read the key. A spatial browser also supports tabletop rotation, zoom and a movable legend.",
    action: ["spatial", "Spatial AR"],
  },
  {
    title: "About Field AR",
    text: ({ credit }) =>
      "Landform combines your plan with mapped terrain. Controls in this view leave the planner’s layer settings alone. Close Field AR to return to the map. Camera frames and positions stay on this device." +
      (credit ? " Terrain and imagery · " + credit : ""),
    action: ["view", "View settings"],
  },
];

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text: string) {
  const n = document.createElement(tag);
  n.textContent = text;
  return n;
}

export function fieldGuide(root: HTMLDialogElement, context: () => Context) {
  const get = (selector: string) => root.querySelector<HTMLElement>(selector)!;
  const intro = get("#far-intro");
  const version = "landform.field-guide.1";
  try {
    intro.hidden = localStorage.getItem(version) === "seen";
  } catch {
    intro.hidden = false;
  }
  function dismiss() {
    if (intro.hidden) return;
    intro.hidden = true;
    try {
      localStorage.setItem(version, "seen");
    } catch {
      // Private browsing may not offer storage. Keep the guide available.
    }
  }
  let index = 0;
  const topics = lessons.map((lesson, i) => {
    const button = node("button", lesson.title);
    button.onclick = () => show(i);
    return button;
  });
  get("#far-topics").replaceChildren(...topics);
  function show(i = 0) {
    index = i;
    const item = lessons[i],
      region = get("#far-lesson");
    region.replaceChildren(
      node("small", "Field AR  ·  " + (index + 1) + " of " + lessons.length),
      node("h3", item.title),
      node("p", item.text(context())),
    );
    if (item.action) {
      const jump = node("button", item.action[1]);
      jump.dataset.act = "visit-" + item.action[0];
      region.append(jump);
    }
    topics.forEach((el, n) => el.setAttribute("aria-current", n === i ? "step" : "false"));
    (get('[data-act="prior"]') as HTMLButtonElement).disabled = !i;
    get('[data-act="advance"]').textContent = i === lessons.length - 1 ? "Explore study" : "Next";
    get(".far-body").scrollTop = 0;
  }
  return {
    show,
    dismiss,
    update() {
      show(index);
    },
    step(dir: number) {
      if (!lessons[index + dir]) return false;
      show(index + dir);
      return true;
    },
  };
}

export function lineSummary(
  root: HTMLDialogElement,
  selected: ARPath,
  title: string,
  layer: ARLayer | undefined,
  visible: boolean,
  format: (ft: number) => string,
  credit: string,
) {
  const measured = lineMeasurements(selected.points);
  const stats = node("dl", "");
  for (const [label, value] of [
    ["Horizontal length", measured ? format(measured.length) : "Unavailable"],
    ["Ground elevation", measured ? format(measured.low) + " – " + format(measured.high) : "Unavailable"],
    ["Relief along line", measured ? format(measured.relief) : "Unavailable"],
  ])
    stats.append(node("dt", label), node("dd", value));
  root
    .querySelector("#far-summary")!
    .replaceChildren(
      node("small", (layer?.title ?? "Line") + (visible ? " · On" : " · Hidden")),
      node("h3", title),
      stats,
      node("p", layer?.note || "Mapped line on the terrain."),
      node("p", "Values follow the displayed segment of the ground model. Confirm positions on site."),
      node("p", credit),
    );
  root.querySelector('[data-act="reveal"]')!.textContent = visible ? "Return to line" : "Show line";
}
