"use strict";

const uniformReplays = (() => {
  const root = "/rollout-replays/uniform";
  let pending;
  function load() {
    pending ??= fetch(root + "/index.json").then(response => {
      if (!response.ok) throw Error("The uniform replay archive is unavailable.");
      return response.json();
    }).catch(error => {
      pending = undefined;
      throw error;
    });
    return pending;
  }

  function signed(value, digits) {
    return value.toFixed(digits).replace("-", "−");
  }

  function show(player, entry, autoplay) {
    const video = player.querySelector("video");
    const [x, y, yaw] = entry.pose;
    const result = entry.success ? "Success" : "Failure";
    player.querySelector(".uniform-replay-caption").textContent =
      `Seed ${entry.seed}, rollout ${entry.episode}. ${result}. The nut starts at world X ${signed(x, 3)} m and Y ${signed(y, 3)} m, with a heading of ${signed(yaw, 2)}°.`;
    const note = player.querySelector(".uniform-replay-note");
    note.textContent = entry.outcome_matches
      ? entry.corrections ? "Reconstructed from saved controls and aligned to recorded poses." : "Replayed from saved controls."
      : "The reconstruction ends at the last logged observation. The outcome above comes from the archived rollout.";
    video.onerror = () => { note.textContent = "This replay could not be loaded."; };
    player.hidden = false;
    const file = root + `/seed${entry.seed}-episode${String(entry.episode).padStart(3, "0")}.mp4`;
    if (video.getAttribute("src") !== file) video.src = file;
    if (autoplay) {
      video.currentTime = 0;
      video.play().catch(() => {});
    }
  }

  return {load, show, signed};
})();
