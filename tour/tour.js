const chapters = [
  "Property atlas",
  "Ponds and channels",
  "Field comparison",
  "Design storm",
  "Wildlife calendar",
  "Planting proposal",
  "AI change review",
  "Terrain in 3D",
  "Explore the study"
];
function times(seconds) {
  return chapters.map((label, index) => [seconds[index], label]);
}

const clips = {
  full: {
    title: "Landform Planner desktop atlas tour",
    source: "landform.mp4", poster: "poster.jpg", download: "Landform-Planner-Atlas.mp4",
    chapters: times([0, 5, 12.5, 20, 27.5, 35, 45, 52.5, 60])
  },
  mobile: {
    title: "Landform Planner mobile atlas tour",
    source: "mobile.mp4", poster: "portrait.jpg", download: "Landform-Planner-Atlas-Mobile.mp4",
    chapters: times([0, 2.5, 6.25, 10, 12.5, 16.25, 20, 23.75, 26.25])
  }
};

const video = document.querySelector("video");
const play = document.querySelector("#play");
const list = document.querySelector("ol");
const download = document.querySelector("#download");
const copy = document.querySelector("#copy");
let selected;
let current;

function markChapter() {
  const index = clips[selected].chapters.findLastIndex(([time]) => video.currentTime >= time);
  const button = list.children[index]?.firstElementChild;
  if (button === current) return;
  current?.removeAttribute("aria-current");
  current = button;
  current?.setAttribute("aria-current", "true");
}

function start(time) {
  if (!video.hasAttribute("src")) video.src = clips[selected].source;
  if (time !== undefined) video.currentTime = time;
  document.querySelector("#playback-error").hidden = true;
  play.hidden = true;
  video.controls = true;
  video.play().catch(error => {
    if (error.name !== "AbortError") document.querySelector("#playback-error").hidden = false;
  });
}

function chooseClip() {
  const key = location.hash === "#mobile" ? "mobile" : "full";
  if (key === selected) return;
  selected = key;
  const clip = clips[key];
  for (const link of document.querySelectorAll("nav a")) {
    if (link.hash === "#" + key) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  }
  video.pause();
  video.controls = false;
  // WebKit can leave the native poster blank after a previous clip has played.
  play.style.backgroundImage = "url(" + clip.poster + ")";
  video.poster = clip.poster;
  video.setAttribute("aria-label", clip.title);
  video.removeAttribute("src");
  video.load();
  video.parentElement.classList.toggle("portrait", key === "mobile");
  document.querySelector("#playback-error").hidden = true;
  play.hidden = false;
  download.href = clip.source;
  download.download = clip.download;
  list.replaceChildren();
  for (const [time, title] of clip.chapters) {
    const row = document.createElement("li");
    const button = document.createElement("button");
    const stamp = document.createElement("span");
    stamp.textContent = Math.floor(time / 60) + ":" + String(Math.floor(time % 60)).padStart(2, "0");
    button.append(stamp, title);
    button.addEventListener("click", () => {
      start(time);
      const bounds = video.getBoundingClientRect();
      if (bounds.top < 0 || bounds.bottom > innerHeight) video.scrollIntoView({ block: "center" });
    });
    row.append(button);
    list.append(row);
  }
  markChapter();
}

play.addEventListener("click", () => {
  start();
  video.focus();
});
video.addEventListener("timeupdate", markChapter);
window.addEventListener("hashchange", chooseClip);
chooseClip();
document.querySelector("nav").hidden = false;
document.querySelector("section").hidden = false;

if (navigator.clipboard?.writeText) {
  copy.hidden = false;
  const text = copy.querySelector("span");
  let reset;
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      text.textContent = "Link copied";
    } catch {
      text.textContent = "Copy the address bar";
    }
    clearTimeout(reset);
    reset = setTimeout(() => { text.textContent = "Copy link"; }, 2000);
  });
}
