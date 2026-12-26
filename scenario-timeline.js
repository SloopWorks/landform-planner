"use strict";

window.LandformScenarioTimeline = (() => {
  const digits = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

  function elapsed(minutes) {
    if (minutes === 0) return "0 min";
    if (minutes < 1) return digits.format(minutes * 60) + " s";
    const days = Math.floor(minutes / 1440);
    const hours = Math.floor((minutes - days * 1440) / 60);
    const remainder = minutes - days * 1440 - hours * 60;
    const parts = [];
    if (days) parts.push(days + " d");
    if (hours) parts.push(hours + " h");
    if (remainder) parts.push(digits.format(remainder) + " min");
    return parts.join(" ");
  }

  const icons = {
    play: '<path d="M7 4v16l13-8z" fill="currentColor" stroke="none"/>',
    pause: '<path d="M7 5v14m10-14v14" fill="none" stroke="currentColor" stroke-width="4.5"/>',
    replay: '<path d="M5 9a7 7 0 1 1-.2 5M5 3v6h6" fill="none" stroke="currentColor" stroke-width="2"/>',
    previous: '<path d="M5 5v14m13-13-9 6 9 6z" stroke="currentColor" fill="currentColor" stroke-width="2"/>',
    next: '<path d="M19 5v14M6 6l9 6-9 6z" stroke="currentColor" fill="currentColor" stroke-width="2"/>'
  };

  function icon(name) {
    return '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">' + icons[name] + "</svg>";
  }

  function mount(host) {
    host.classList.add("scenario-timeline");
    host.hidden = true;
    host.setAttribute("aria-label", "Scenario timeline");
    host.innerHTML =
      '<div class="scenario-transport">' +
      '<button type="button" class="scenario-play" data-play><span data-play-icon></span><span data-play-label></span></button>' +
      '<span class="scenario-name"></span><output class="scenario-time" aria-live="off"></output>' +
      '<input class="scenario-seek" type="range" min="0" step="any" aria-label="Simulated time">' +
      '<div class="scenario-steps"><button type="button" data-step="-1" aria-label="Previous time step">' +
      icon("previous") +
      "</button>" +
      '<button type="button" data-step="1" aria-label="Next time step">' +
      icon("next") +
      "</button></div></div>";
    const playButton = host.querySelector("[data-play]");
    const playIcon = host.querySelector("[data-play-icon]");
    const playLabel = host.querySelector("[data-play-label]");
    const title = host.querySelector(".scenario-name");
    const readout = host.querySelector(".scenario-time");
    const seek = host.querySelector(".scenario-seek");
    const previous = host.querySelector('[data-step="-1"]');
    const next = host.querySelector('[data-step="1"]');
    const workspace = host.closest("#workspace");
    let scenario = null;
    let playing = false;
    let timer;
    let lifecycle = 0;
    let paintedIcon = "";

    function format(value) {
      return scenario.formatTime ? String(scenario.formatTime(value)) : elapsed(value);
    }

    function render() {
      if (!scenario) return;
      const atEnd = scenario.time >= scenario.duration;
      seek.max = scenario.duration;
      seek.value = scenario.time;
      const current = format(scenario.time);
      const total = format(scenario.duration);
      const description = current + " of " + total;
      readout.title =
        digits.format(scenario.time) + " / " + digits.format(scenario.duration) + " simulated minutes";
      seek.setAttribute("aria-label", scenario.label + " simulated time");
      seek.setAttribute("aria-valuetext", description);
      readout.textContent = current + " / " + total;
      readout.setAttribute("aria-label", "Simulated time: " + description);
      title.textContent = scenario.label;
      title.title = scenario.label;
      previous.disabled = scenario.time === 0;
      next.disabled = atEnd;
      previous.title = "Previous time step";
      next.title = "Next time step";
      const action = playing ? "Pause" : atEnd ? "Replay" : "Play";
      const shape = action.toLowerCase();
      if (paintedIcon !== shape) {
        playIcon.innerHTML = icon(shape);
        paintedIcon = shape;
      }
      playLabel.textContent = action;
      playButton.setAttribute("aria-label", action + " " + scenario.label);
      playButton.title = action + " " + scenario.label;
    }

    function pause() {
      clearTimeout(timer);
      timer = undefined;
      if (!playing) return;
      playing = false;
      lifecycle++;
      render();
      scenario?.onPlayingChange?.(false);
    }

    function setTime(value) {
      if (!scenario || !Number.isFinite(value)) return;
      const time = Math.min(scenario.duration, Math.max(0, Number(value.toPrecision(12))));
      if (time === scenario.time) return;
      scenario.time = time;
      render();
      return scenario.onSeek(time);
    }

    function adjacent(direction, count = 1) {
      const { time, step } = scenario;
      const rawTick = time / step;
      const nearestTick = Math.round(rawTick);
      const quotient = Math.abs(time - nearestTick * step) < 1e-6 ? nearestTick : rawTick;
      // The final frame can be a partial step after the last regular tick.
      const tick = direction > 0 ? Math.floor(quotient + 1e-9) + count : Math.ceil(quotient - 1e-9) - count;
      return tick * step;
    }

    function visible() {
      return !document.hidden && !host.hidden && !host.closest("[hidden]");
    }

    function schedule() {
      if (!playing || !scenario) return;
      const version = lifecycle;
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (version !== lifecycle || !playing || !scenario) return;
        if (!visible()) {
          pause();
          return;
        }
        try {
          // Schedule from completion so expensive terrain frames cannot queue up.
          await setTime(adjacent(1));
        } catch (error) {
          if (version === lifecycle) pause();
          console.error("Could not update scenario frame", error);
          return;
        }
        if (version !== lifecycle || !playing || !scenario) return;
        if (scenario.time >= scenario.duration) pause();
        else schedule();
      }, scenario.tickMs);
    }

    function play(id) {
      if (!scenario || (id != null && id !== scenario.id) || !visible() || playing) return;
      const version = lifecycle;
      if (scenario.time >= scenario.duration) setTime(0);
      if (version !== lifecycle || !scenario) return;
      playing = true;
      render();
      scenario.onPlayingChange?.(true);
      schedule();
    }

    function toggle(id) {
      if (!scenario || (id != null && id !== scenario.id)) return;
      if (playing) pause();
      else play(id);
    }

    function hide(id) {
      if (!scenario || (id != null && id !== scenario.id)) return;
      pause();
      lifecycle++;
      scenario = null;
      const heldFocus = host.contains(document.activeElement);
      host.hidden = true;
      if (heldFocus && workspace && !workspace.hidden) {
        const target = workspace.querySelector('.atlas-tabs [aria-selected="true"]');
        if (target?.getClientRects().length) target.focus({ preventScroll: true });
        else
          workspace
            .querySelector("#map:not([hidden]), #terrain-3d:not([hidden])")
            ?.focus({ preventScroll: true });
      }
    }

    function show(id, options) {
      if (
        !options ||
        !Number.isFinite(options.duration) ||
        options.duration <= 0 ||
        !Number.isFinite(options.time) ||
        !Number.isFinite(options.step) ||
        options.step <= 0 ||
        typeof options.onSeek !== "function"
      ) {
        hide();
        return;
      }
      const changed = !scenario || id !== scenario.id || options.revision !== scenario.revision;
      if (changed) {
        pause();
        lifecycle++;
      }
      scenario = {
        ...options,
        id,
        label: String(options.label || "Scenario"),
        time: Math.max(0, Math.min(options.duration, options.time)),
        tickMs: Number.isFinite(options.tickMs) ? Math.max(16, options.tickMs) : 250
      };
      host.hidden = false;
      render();
      if (playing && scenario.time >= scenario.duration) pause();
    }

    function manualSeek(time) {
      pause();
      setTime(time);
    }

    playButton.addEventListener("click", () => toggle());
    previous.addEventListener("click", () => {
      if (scenario) manualSeek(adjacent(-1));
    });
    next.addEventListener("click", () => {
      if (scenario) manualSeek(adjacent(1));
    });
    seek.addEventListener("pointerdown", pause);
    seek.addEventListener("input", () => {
      if (!scenario) return;
      const requested = seek.valueAsNumber;
      const regular = Math.round(requested / scenario.step) * scenario.step;
      const nearest =
        Math.abs(requested - regular) < scenario.duration - requested ? regular : scenario.duration;
      manualSeek(nearest);
      seek.value = scenario.time;
    });
    seek.addEventListener("keydown", (event) => {
      if (!scenario) return;
      let target;
      switch (event.key) {
        case "ArrowRight":
        case "ArrowUp":
          target = adjacent(1);
          break;
        case "ArrowLeft":
        case "ArrowDown":
          target = adjacent(-1);
          break;
        case "PageUp":
          target = adjacent(1, 10);
          break;
        case "PageDown":
          target = adjacent(-1, 10);
          break;
        case "Home":
          target = 0;
          break;
        case "End":
          target = scenario.duration;
          break;
        default:
          return;
      }
      event.preventDefault();
      manualSeek(target);
    });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) pause();
    });
    window.addEventListener("beforeprint", pause);
    window.addEventListener("pagehide", pause);
    if (workspace) {
      new MutationObserver(() => {
        if (workspace.hidden) pause();
      }).observe(workspace, {
        attributes: true,
        attributeFilter: ["hidden"]
      });
      new ResizeObserver(() => {
        workspace.style.setProperty("--scenario-strip-height", host.offsetHeight + "px");
      }).observe(host);
    }
    return {
      show,
      hide,
      play,
      pause,
      toggle,
      isPlaying: (id) => playing && (id == null || id === scenario?.id)
    };
  }

  return { mount };
})();
