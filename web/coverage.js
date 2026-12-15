"use strict";

(() => {
  const colors = {
    target: "rgba(190, 48, 60, .6)",
    source: "rgba(35, 104, 202, .6)",
    validation: "rgba(100, 112, 126, .55)",
    success: "rgba(38, 139, 85, .8)",
    failure: "rgba(222, 126, 38, .85)"
  };
  const mode = $("coverage-mode");
  const graspProjection = $("grasp-projection");
  const graspAxes = ["Δx", "Δy", "Δz"];
  const projectionAxes = {xy:[0, 1], xz:[0, 2], yz:[1, 2]};
  const graspFigure = $("coverage-grasp-figure");
  const seed = $("coverage-seed");
  const evaluation = $("rollout-evaluation");
  const recordedOption = evaluation.querySelector('[value="recorded"]');
  const sampling = $("coverage-sampling");
  const position = $("coverage-position");
  const heading = $("coverage-heading-plot");
  const positionBand = $("rollout-y-band");
  const bandWidth = 0.02;
  const positionHint = "Point to a pose to see its coordinates.";
  const headingHint = "Each demo has equal weight within its group.";
  const legend = $("coverage-legend");
  const replays = $("rollout-replays");
  const uniformGallery = $("uniform-replays");
  const uniformPlayer = $("uniform-replay-player");
  const uniformList = $("uniform-replay-list");
  const uniformStatus = $("uniform-replay-status");
  const dataModes = {coverage: "all", rollout: "holes"};
  const poseKey = point => point.reset_seed ?? point.pose.join();
  const viewingRollouts = () => location.hash === "#base-policy-rollout";
  const viewingMixRollouts = () => location.hash === "#mix-policy-rollout";
  const mixMethod = $("mix-method"), mixBudget = $("mix-budget"), mixSeed = $("mix-seed");
  let dataset, domains, state, initialization, galleryReady;
  let mixReport, mixReady, metaWorldReady, metaWorldRefresh, metaWorldTask = null;
  let liberoRefresh, liberoRequest;
  let inspectorMode = "single";
  let coverageDataset = "square";
  let baseDataset = "square";
  let mixDataset = "square";
  const inspectorDatasetButtons = [...$("inspector-datasets").querySelectorAll("button")];
  const coverageDatasetButtons = [...$("coverage-datasets").querySelectorAll("button")];
  const baseDatasetButtons = [...$("base-datasets").querySelectorAll("button")];
  const mixDatasetButtons = [...$("mix-datasets").querySelectorAll("button")];
  const viewingMetaWorld = () => viewingMixRollouts() && (mixDataset === "metaworld" || mixDataset === "metaworld_door_open");
  const activeMetaWorldMixTask = () => mixDataset === "metaworld_door_open" ? "door-open" : "pick-place-wall";
  const viewingMetaWorldCoverage = () => currentSectionName() === "distribution-coverage" && coverageDataset === "metaworld";
  const viewingMultiTaskBase = () => viewingRollouts() && baseDataset === "multitask";
  const viewingMultiTaskMix = () => viewingMixRollouts() && mixDataset === "multitask";
  let graspReport, graspReady;
  let plotted = [], headingChart, positionChart, hoveredY = null;
  const degreesPerBin = 15;
  const headingGapColor = "#be303c";
  const rolloutHeadingGaps = () => state?.rollouts ? state.holes?.heading_gaps_deg ?? [] : [];

  function syncTabButtons(buttons, value) {
    buttons.forEach(btn => btn.setAttribute("aria-pressed", String(btn.value === value)));
  }

  function currentSectionName() {
    if (location.hash === "#behavior-graph") return "behavior-graph";
    if (location.hash === "#film-visualization") return "film-visualization";
    if (viewingMixRollouts()) return "mix-policy-rollout";
    if (viewingRollouts()) return "base-policy-rollout";
    if (location.hash === "#distribution-coverage") return "distribution-coverage";
    return "inspector";
  }

  function isMultiTaskActive() {
    const sec = currentSectionName();
    return (sec === "inspector" && inspectorMode === "multitask")
      || (sec === "base-policy-rollout" && baseDataset === "multitask")
      || (sec === "mix-policy-rollout" && mixDataset === "multitask");
  }

  function chooseSection() {
    if (location.hash === "#object-centric-holes") {
      dataModes.coverage = "grasp";
      history.replaceState(history.state, "", "#distribution-coverage");
    }
    const rollout = viewingRollouts();
    const mix = viewingMixRollouts();
    const metaworld = viewingMetaWorld();
    const mtBase = viewingMultiTaskBase();
    const mtMix = viewingMultiTaskMix();
    const squareMix = mix && mixDataset === "square";
    const squareBase = rollout && baseDataset === "square";
    const film = location.hash === "#film-visualization";
    const section = currentSectionName();
    const inInspector = section === "inspector";
    const mtInspector = inInspector && inspectorMode === "multitask";
    const mtActive = mtInspector || mtBase || mtMix;
    const mwCov = section === "distribution-coverage" && coverageDataset === "metaworld";
    const fpCov = section === "distribution-coverage" && coverageDataset === "fp_validation";
    const coverageOpen = mix || rollout || section === "distribution-coverage";
    const showSquareCoverage = (section === "distribution-coverage" && coverageDataset === "square") || squareBase || squareMix;

    $("inspector").hidden = !inInspector;
    $("orig-inspector-body").hidden = mtInspector;
    $("mt-inspector-body").hidden = !mtInspector;
    $("context").hidden = mtInspector;
    $("mt-context").hidden = !mtInspector;
    $("details").hidden = !inInspector && !mtActive;

    $("distribution-coverage").hidden = !coverageOpen;
    $("film-visualization").hidden = !film;
    $("behavior-graph").hidden = section !== "behavior-graph";
    $("coverage-heading").textContent = mix ? "Mix Policy Rollout"
      : rollout ? "Base Policy Rollout" : "Data Distribution Coverage Check";
    $("coverage-dataset").hidden = true;
    $("coverage-datasets").hidden = section !== "distribution-coverage";
    $("mw-door-coverage-panel").hidden = !mwCov;
    $("fp-coverage-panel").hidden = !fpCov;
    $("base-datasets").hidden = !rollout;
    $("mix-datasets").hidden = !mix;
    $("mt-base-panel").hidden = !mtBase;
    $("mt-mix-panel").hidden = !mtMix;
    $("coverage-status").hidden = !showSquareCoverage || Boolean(dataset);
    $("coverage-content").hidden = !showSquareCoverage || !dataset;
    $("mix-metaworld").hidden = !metaworld;
    const libero = mix && mixDataset === "libero";
    $("mix-libero").hidden = !libero;
    clearTimeout(liberoRefresh);
    if (libero) loadLiberoMix();
    else liberoRequest?.abort();
    $("coverage-filters").hidden = !showSquareCoverage || squareMix;
    $("mix-overview").hidden = !squareMix;
    $("mix-holes").hidden = $("mix-filters").hidden = !squareMix || !mixReport;

    syncTabButtons(inspectorDatasetButtons, inspectorMode);
    syncTabButtons(coverageDatasetButtons, coverageDataset);
    syncTabButtons(baseDatasetButtons, baseDataset);
    syncTabButtons(mixDatasetButtons, mixDataset);

    if (squareMix) mixReady ??= loadMixReport();
    if (metaworld) {
      const wantedTask = activeMetaWorldMixTask();
      if (!metaWorldReady || metaWorldTask !== wantedTask) {
        if (metaWorldRefresh) {
          clearTimeout(metaWorldRefresh);
          metaWorldRefresh = undefined;
        }
        metaWorldTask = wantedTask;
        metaWorldReady = loadMetaWorldReport(wantedTask);
      }
    } else if (metaWorldRefresh) {
      clearTimeout(metaWorldRefresh);
      metaWorldRefresh = undefined;
      metaWorldReady = undefined;
      metaWorldTask = null;
    }
    mode.value = dataModes[rollout ? "rollout" : "coverage"];
    graspFigure.hidden = section !== "distribution-coverage" || mode.value !== "grasp";
    updateReplayVisibility();
    $("coverage-sampling-label").hidden = rollout;
    $("rollout-evaluation-label").hidden = !rollout || mode.value === "grasp";
    $("coverage-seed-label").hidden = rollout;
    document.querySelectorAll(".section-nav a").forEach(link => {
      if (link.dataset.section === section) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
    if (!inInspector || mtInspector) window.demoScopeSingle?.stopPlayback();
    if (!mtInspector) window.demoScopeMultiTask?.stopPlayback();
    if (!mwCov) window.demoScopeDoorOpen?.stopPlayback();
    if (inInspector && !mtInspector) requestAnimationFrame(() => window.demoScopeSingle?.redrawPlots());
    if (showSquareCoverage) {
      if (dataset) update();
      else initialization ??= initialize();
    }
    window.dispatchEvent(new CustomEvent("demoscope-view-change", {
      detail: { section, inspectorMode, coverageDataset, baseDataset, mixDataset, mtActive, mwCov, fpCov },
    }));
  }

  async function loadLiberoMix() {
    liberoRequest?.abort();
    const request = new AbortController();
    liberoRequest = request;
    const status = $("mix-libero-status");
    if ($("mix-libero-table").hidden) status.textContent = "Loading rollout results…";
    try {
      const response = await fetch("/api/mix-rollouts/libero", {signal: request.signal, cache: "no-cache"});
      if (!response.ok) throw new Error("Could not load LIBERO rollout results.");
      const report = await response.json();
      if (!report.baseline) throw new Error("No completed book-caddy result is available.");
      const count = report.selected_segments.toLocaleString();
      $("mix-libero-protocol").textContent = "Five book-caddy demos + " + count
        + " LIBERO-90 segments per policy · 1:1 co-training · 10,000 updates × five seeds · 50 rollouts per seed";
      const rows = [
        ["DataMIL · Top 10%", "datamil", report.baseline],
        ["Random · 10%", "random", report.random],
      ].map(([label, model, result]) => {
        const tr = document.createElement("tr");
        const title = node("th", "", label);
        title.scope = "row";
        tr.append(title);
        const replay = document.createElement("a");
        replay.href = "#behavior-graph";
        replay.textContent = "Behavior Graph";
        replay.addEventListener("click", () => window.demoScopeBehavior?.selectLibero(model));
        if (result) {
          const cell = document.createElement("td");
          cell.append(replay);
          const total = result.rollouts_per_seed * Object.keys(result.checkpoints).length;
          const successes = Math.round(result.mean_success_rate * total);
          tr.append(node("td", "", (result.mean_success_rate * 100).toFixed(1) + "% (" + successes + " / " + total + ")"));
          for (let seed = 0; seed < 5; seed++) {
            const entry = Object.entries(result?.checkpoints ?? {}).find(([key]) => key.startsWith("seed" + seed + "_"));
            tr.append(node("td", "", entry ? Math.round(entry[1] * result.rollouts_per_seed) + " / " + result.rollouts_per_seed : "—"));
          }
          tr.append(cell);
        } else {
          const pending = node("td", "", "Training and evaluation pending");
          pending.colSpan = 7;
          tr.append(pending);
        }
        return tr;
      });
      $("mix-libero-rows").replaceChildren(...rows);
      $("mix-libero-table").hidden = false;
      status.hidden = Boolean(report.random);
      status.textContent = report.random ? "" : "The matched random run will appear when its evaluation finishes.";
      if (!report.random) liberoRefresh = setTimeout(loadLiberoMix, 30_000);
    } catch (error) {
      if (request.signal.aborted) return;
      status.hidden = false;
      status.textContent = error.message;
    }
  }

  function updateReplayVisibility() {
    const combined = viewingRollouts() && baseDataset === "square" && mode.value === "holes";
    replays.hidden = !combined || evaluation.value !== "gap";
    if (replays.hidden) replays.querySelectorAll("video").forEach(video => video.pause());
    uniformGallery.hidden = !combined || evaluation.value !== "uniform";
    if (uniformGallery.hidden) uniformPlayer.querySelector("video").pause();
    else if (dataset?.holes && !galleryReady) galleryReady = loadUniformGallery();
  }

  async function loadUniformGallery() {
    uniformStatus.textContent = "Loading uniform-pose replays…";
    try {
      const archive = await uniformReplays.load();
      const rows = Object.values(archive).flat();
      let total = 0;
      let active;
      let first;
      const sections = dataset.holes.heading_gaps_deg.map(([lo, hi]) => {
        const entries = rows.filter(({pose}) => lo <= pose[2] && pose[2] < hi)
          .sort((a, b) => a.pose[2] - b.pose[2] || a.seed - b.seed);
        total += entries.length;
        const label = `${uniformReplays.signed(lo, 0)}° to ${uniformReplays.signed(hi, 0)}°`;
        const section = node("section", "", "");
        const list = node("ul", "", "");
        list.setAttribute("aria-label", `Rollouts from ${label}`);
        entries.forEach(entry => {
          const item = node("li", "", "");
          const button = node("button", "uniform-replay-choice", "");
          button.type = "button";
          button.setAttribute("aria-pressed", "false");
          button.append(node("strong", "", `${uniformReplays.signed(entry.pose[2], 2)}° · Seed ${entry.seed}`),
            node("span", entry.success ? "rollout-replay-success" : "rollout-replay-failure",
              entry.success ? "Success" : "Failure"));
          const select = autoplay => {
            active?.setAttribute("aria-pressed", "false");
            active = button;
            active.setAttribute("aria-pressed", "true");
            uniformReplays.show(uniformPlayer, entry, autoplay);
            if (autoplay) uniformPlayer.scrollIntoView({block: "nearest"});
          };
          button.onclick = () => select(true);
          first ??= select;
          item.append(button);
          list.append(item);
        });
        section.append(node("h3", "", `${label} · ${entries.length} rollouts`), list);
        return section;
      });
      uniformList.replaceChildren(...sections);
      uniformStatus.textContent = `${total} archived rollouts across ${Object.keys(archive).length} checkpoint seeds.`;
      first?.(false);
    } catch (error) {
      uniformStatus.textContent = error.message;
      galleryReady = undefined;
    }
  }

  async function initialize() {
    try {
      const response = await fetch("/api/coverage/square_mh");
      if (!response.ok) throw Error("Square MH coverage data is unavailable.");
      dataset = await response.json();
      const episodes = Object.values(dataset.poses);
      domains = {
        initial: positionDomain(episodes.map(poses => poses[0]), .05, .05),
        episode: positionDomain(episodes.flat(), .1, 0)
      };
      $("coverage-status").hidden = true;
      const sec = currentSectionName();
      const showSq = (sec === "distribution-coverage" && coverageDataset === "square")
        || (sec === "base-policy-rollout" && baseDataset === "square")
        || (sec === "mix-policy-rollout" && mixDataset === "square");
      if (showSq) {
        $("coverage-content").hidden = false;
        update();
      }
    } catch (error) {
      $("coverage-status").textContent = error.message;
    }
  }

  function positionDomain(poses, grid, padding) {
    const bounds = axis => {
      const values = poses.map(pose => pose[axis]);
      return [Math.floor((Math.min(...values)-padding)/grid)*grid,
              Math.ceil((Math.max(...values)+padding)/grid)*grid];
    };
    return {x:bounds(0), y:bounds(1), grid};
  }

  function update() {
    if (viewingMetaWorld() || viewingMetaWorldCoverage() || viewingMultiTaskBase() || viewingMultiTaskMix()) return;
    if (viewingMixRollouts()) {
      showMixRollouts();
      return;
    }
    if (viewingRollouts()) {
      showRollouts();
      return;
    }
    $("rollout-summary").hidden = true;
    const original = mode.value === "all";
    const grasp = mode.value === "grasp";
    graspFigure.hidden = !grasp;
    const holes = original ? null : dataset[mode.value];
    const folds = original ? dataset.splits : holes?.folds ?? {};
    const seeds = Object.keys(folds);
    options(seed.id, seeds.map(value => [value, "Seed " + value]), seed.value);
    seed.disabled = seeds.length === 0;
    state = null;
    const fold = folds[seed.value];
    if (fold) {
      const groups = [
        {name:"validation", ids:original ? fold.validation : fold.validation_ids, label:"Held-out validation"},
        {name:"source", ids:original ? fold.source : holes.source, label:"Source demos"},
        {name:"target", ids:original ? fold.target : fold.anchor_ids, label:"Target anchors"}
      ].filter(group => group.ids.length > 0);
      const across = sampling.value === "episode";
      state = {groups, across, holes:grasp ? null : holes};
      const description = original
        ? "The original TUCO split includes target anchors, held-out validation, and source demos."
        : grasp
          ? "The world plots show the object-centric split. The 48 targets comprise 36 anchors and 12 held-out demos. The relative position and heading gaps are marked in the grasp figure below."
          : "The target pool contains 36 anchors and 12 held-out validation demos for this split seed. Shaded bands mark the initial pose gaps.";
      $("coverage-note").textContent = description + (across
        ? " Each demo contributes up to 24 evenly spaced frames."
        : " Each point is the first recorded nut pose.");
    } else {
      $("coverage-note").textContent = "This data split is unavailable.";
    }
    renderPlots();
  }

  function showRollouts() {
    const variant = mode.value;
    $("rollout-evaluation-label").hidden = variant === "grasp";
    if (variant === "grasp") {
      updateReplayVisibility();
      showGraspRollouts();
      return;
    }
    const original = variant === "all";
    recordedOption.hidden = recordedOption.disabled = !original;
    if (!original && evaluation.value === "recorded") evaluation.value = "uniform";
    updateReplayVisibility();
    const balanced = evaluation.value === "gap";
    const recorded = evaluation.value === "recorded";
    const overallOnly = original && !balanced;
    const experiment = variant === "holes" ? holesReport : marginalReports[original ? "original" : variant] ?? {};
    const report = recorded ? experiment.recorded ?? {} : balanced ? experiment.gap_balanced ?? {} : experiment;
    const entries = Object.values(report.rollouts ?? {});
    const points = entries.flat();
    const holes = original ? null : dataset[balanced ? "holes" : variant];
    const summary = (report.base_summary?.all ?? []).filter(result => !overallOnly || result.region === "All");
    setRolloutPoints(points, holes);
    renderRolloutSummary(summary, overallOnly ? "Rollout outcomes" : "Success and failure by initial pose");
    const status = report.status;
    if (points.length) {
      const seedCount = entries.length;
      const expected = report.expected_rollouts ?? (status?.total_bases ?? seedCount) * 120;
      const progress = points.length < expected
        ? `In-progress preview · ${points.length} of ${expected} rollouts saved across ${seedCount} ${seedCount === 1 ? "seed" : "seeds"}.`
        : `Showing ${points.length} completed rollouts across ${seedCount} ${seedCount === 1 ? "seed" : "seeds"}.`;
      const context = recorded ? " Saved TUCO rollouts use the original simulator resets."
        : original ? ""
        : " Shaded bands mark the evaluation gaps.";
      $("coverage-note").textContent = progress + context;
    } else if (recorded) {
      $("coverage-note").textContent = "Importing saved rollout poses from the original TUCO checkpoints.";
    } else if (balanced) {
      $("coverage-note").textContent = report.expected_rollouts
        ? `Gap-balanced evaluation · 0 of ${report.expected_rollouts} rollouts saved.`
        : "Gap-balanced rollout results are waiting for the first evaluation report.";
    } else {
      $("coverage-note").textContent = status?.error ? "Experiment stopped. " + status.error
        : status ? `Waiting for rollout results · ${status.completed_bases}/${status.total_bases ?? 3} base policies trained · ${status.phase}.`
        : "Base policy rollout results are waiting for the experiment report.";
    }
    renderPlots();
  }

  async function loadGraspRollouts() {
    try {
      const response = await fetch("/api/square-holes/grasp");
      if (!response.ok) throw Error("Object-centric base rollouts are unavailable.");
      graspReport = await response.json();
    } catch (error) {
      graspReady = undefined;
      if (viewingRollouts() && mode.value === "grasp") $("coverage-note").textContent = error.message;
      return;
    }
    if (viewingRollouts() && mode.value === "grasp") showGraspRollouts();
  }

  function showGraspRollouts() {
    if (!graspReport) {
      setRolloutPoints([], null);
      renderRolloutSummary([]);
      $("coverage-note").textContent = "Loading object-centric base rollouts…";
      graspReady ??= loadGraspRollouts();
      renderPlots();
      return;
    }

    const report = graspReport;
    const axes = projectionAxes[graspProjection.value];
    const [horizontal, vertical] = axes;
    const points = report.episodes.map(row => ({
      ...row, pose:[row.grasp_pose[horizontal], row.grasp_pose[vertical], row.grasp_pose[3]]
    }));
    const fit = report.position_gaussian;
    const centers = axes.map(axis => fit.mean_m[axis]);
    const radius = axes.map(axis => Math.sqrt(fit.covariance_m2[axis][axis] * fit.max_mahalanobis_squared));
    const bounds = [centers.map((center, axis) => center - radius[axis]),
                    centers.map((center, axis) => center + radius[axis])];
    const domain = positionDomain([...points.map(point => point.pose), ...bounds], .02, .01);
    setRolloutPoints(points, {position_gaps_m:[], heading_gaps_deg:report.heading_gaps_deg});
    state.grasp = {axes, labels:axes.map(axis => graspAxes[axis]), fit, domain};

    const summary = [
      ["All starts", report.all], ["Outside both gaps", report.outside_both],
      ["Position tail only", report.position_only], ["Heading gap only", report.heading_only],
      ["Both gaps", report.both_gaps], ["Position tail (all headings)", report.position_tail]
    ].map(([region, counts]) => ({region, ...counts}));
    for (const [lo, hi] of report.heading_gaps_deg) {
      const region = `Heading [${lo}°, ${hi}°)`;
      const bins = report.heading_bins.filter(bin => lo <= bin.lo && bin.hi <= hi);
      const total = bins.reduce((sum, bin) => sum + bin.total, 0);
      const successes = bins.reduce((sum, bin) => sum + bin.successes, 0);
      summary.push({region, total, successes, failures:total-successes});
    }
    renderRolloutSummary(summary);
    const rate = (100 * report.all.success_rate).toFixed(1);
    $("coverage-note").textContent =
      `Seed ${report.policy_seed} · ${points.length} completed rollouts · ${rate}% success. Ten starts per 15° heading bin. The dashed ellipse projects the 3D cutoff. The table classifies the position tail using all three offsets.`;
    renderPlots();
  }

  function setRolloutPoints(points, holes, showOutcomeShare = false) {
    state = null;
    hoveredY = null;
    if (!points.length) return;
    const groups = [{name:"success", label:"Success", ids:[]}, {name:"failure", label:"Failure", ids:[]}];
    const counts = new Map();
    points.forEach((point, id) => {
      groups[point.success ? 0 : 1].ids.push(id);
      const key = poseKey(point);
      const count = counts.get(key) ?? {successes:0, failures:0};
      if (point.success) count.successes++;
      else count.failures++;
      counts.set(key, count);
    });
    const mixed = new Map([...counts].filter(([, count]) => count.successes && count.failures)
      .map(([key, count]) => [key, showOutcomeShare ? count.successes / (count.successes + count.failures) : .5]));
    state = {groups, across:false, holes, rollouts:points, mixed};
  }

  function renderRolloutSummary(summary, title = "Success and failure by initial pose") {
    $("rollout-summary").hidden = !state?.rollouts.length;
    $("rollout-summary-heading").textContent = title;
    $("rollout-results").replaceChildren(...summary.map(result => {
      const tr = document.createElement("tr");
      const label = node("th", "", result.region);
      label.scope = "row";
      tr.append(label, node("td", "", result.successes), node("td", "", result.failures),
        node("td", "", result.total ? (100 * result.failures / result.total).toFixed(1) + "%" : "—"));
      return tr;
    }));
  }

  async function loadMixReport() {
    try {
      const response = await fetch("/api/mix-rollouts");
      if (!response.ok) throw Error("Curated rollout results are unavailable.");
      mixReport = await response.json();
      options(mixMethod.id, Object.entries(mixReport.methods), mixMethod.value);
      options(mixBudget.id, mixReport.budgets.map(value => [value, "+" + value + " demos"]), mixBudget.value);
      options(mixSeed.id, [["average", "Average"], ...mixReport.seeds.map(value => [value, "Seed " + value])], mixSeed.value);
      renderMixOverview();
      if (viewingMixRollouts() && mixDataset === "square") {
        $("mix-holes").hidden = $("mix-filters").hidden = false;
        if (dataset) showMixRollouts();
      }
    } catch (error) {
      $("mix-overview-note").textContent = error.message;
      mixReady = undefined;
    }
  }

  async function loadMetaWorldReport(task = activeMetaWorldMixTask()) {
    const status = $("mix-metaworld-status");
    status.hidden = false;
    status.textContent = task === "door-open"
      ? "Loading MetaWorld door-open rollout results…"
      : "Loading MetaWorld rollout results…";
    $("mix-metaworld-mlp").hidden = true;
    $("mix-metaworld-diffusion").hidden = true;
    $("mix-metaworld-analysis").hidden = true;
    $("mix-metaworld-run-progress").hidden = true;
    try {
      const url = task === "door-open" ? "/api/mix-rollouts/metaworld/door-open" : "/api/mix-rollouts/metaworld";
      const response = await fetch(url);
      if (!response.ok) throw Error("MetaWorld rollout results are unavailable.");
      const {evaluation, methods, diffusion, analysis, reranking} = await response.json();
      if (task !== metaWorldTask) return;
      const {rollouts_per_seed, max_steps, seeds} = evaluation;
      $("mix-metaworld-protocol").textContent =
        (task === "door-open" ? "door-open · " : "pick-place-wall · ") +
        seeds.length + " seeds · " + rollouts_per_seed + " rollouts per seed · up to " + max_steps + " steps per rollout";
      renderMetaWorldTable($("mix-metaworld-mlp"), methods, evaluation);
      if (diffusion) {
        const {prediction_horizon, execution_horizon, ddim_steps} = diffusion.config;
        $("mix-metaworld-diffusion-config").textContent =
          (diffusion.ranking ? diffusion.ranking + " · " : "") +
          "Predicts " + prediction_horizon + " actions · executes " + execution_horizon + " per plan · " + ddim_steps + " DDIM steps";
        renderMetaWorldTable($("mix-metaworld-diffusion"), diffusion.methods, evaluation);
      } else {
        $("mix-metaworld-diffusion").hidden = true;
      }
      const progress = $("mix-metaworld-run-progress");
      if (reranking) {
        const {rounds, diffusion_policies, tuco, long_steps_complete} = reranking;
        const complete = Boolean(long_steps_complete) || (diffusion_policies === 25 && Object.values(tuco).every(
          row => row.scored_policies === 5 && row.controls === row.eligible_controls));
        progress.hidden = complete;
        progress.textContent = "Diffusion DataMIL " + rounds + "/50 ranking rounds · " + diffusion_policies +
          "/25 policy evaluations. TUCO mixed policies " + tuco.gaussian_mlp.scored_policies +
          "/5 G-MLP · " + tuco.diffusion_unet.scored_policies + "/5 Diffusion U-Net.";
        metaWorldRefresh = !complete && viewingMetaWorld() && metaWorldTask === task ? setTimeout(() => {
          metaWorldRefresh = undefined;
          metaWorldReady = loadMetaWorldReport(task);
        }, 60000) : undefined;
        if (!complete && !viewingMetaWorld()) metaWorldReady = undefined;
      } else {
        progress.hidden = true;
      }
      const analysisPanel = $("mix-metaworld-analysis");
      analysisPanel.querySelector("ul").replaceChildren(...(analysis || []).map(text => node("li", "", text)));
      analysisPanel.hidden = !(analysis && analysis.length);
      status.hidden = true;
    } catch (error) {
      if (task !== metaWorldTask) return;
      status.textContent = error.message;
      metaWorldReady = undefined;
    }
  }

  function renderMetaWorldTable(panel, methods, {rollouts_per_seed, seeds}) {
    const table = $("mix-metaworld-table").content.firstElementChild.cloneNode(true);
    const percent = value => (100 * value).toFixed(1) + "%";
    table.querySelector("[data-seeds]").textContent = "Success by seed (" + seeds.join(", ") + ")";
    table.querySelector("tbody").replaceChildren(...methods.map(method => {
      const row = document.createElement("tr");
      const name = node("th", "", method.label);
      name.scope = "row";
      const outcome = document.createElement("td");
      const successes = method.runs.reduce((total, run) => total + run.successes, 0);
      const count = method.runs.length * rollouts_per_seed;
      if (count) {
        const share = percent(successes / count);
        const bar = node("div", "mix-outcome-bar", "");
        bar.style.setProperty("--success-share", share);
        bar.setAttribute("aria-hidden", "true");
        outcome.append(node("strong", "", share), bar,
          node("span", "mix-outcome-counts", successes + "/" + count + " successes" +
            (method.runs.length < seeds.length ? " · " + method.runs.length + "/" + seeds.length + " seeds" : "")));
      } else {
        outcome.textContent = "Pending";
      }
      const seedResults = new Map(method.runs.map(run => [run.seed, percent(run.successes / rollouts_per_seed)]));
      row.append(name, node("td", "", method.source_trajectories.toLocaleString()),
        node("td", "", method.target_trajectories.toLocaleString()), outcome,
        node("td", "", seeds.map(seed => seedResults.get(seed) ?? "—").join(" · ")));
      return row;
    }));
    panel.querySelector(".mix-comparison-table")?.remove();
    panel.append(table);
    panel.hidden = false;
  }

  function poolRolloutRegions(policies) {
    const regions = new Map();
    for (const policy of policies) {
      for (const region of policy.regions) {
        const sum = regions.get(region.region) ?? {region:region.region, successes:0, failures:0, total:0};
        sum.successes += region.successes;
        sum.failures += region.failures;
        sum.total += region.total;
        regions.set(region.region, sum);
      }
    }
    return [...regions.values()];
  }

  function renderMixOverview() {
    const {seeds, policies, ranking_count, baseline} = mixReport;
    const total = policies.reduce((sum, policy) => sum + policy.episodes.length, 0);
    $("mix-overview-counts").textContent =
      `${ranking_count} rankings · ${policies.length} policy evaluations · ${total.toLocaleString()} rollouts`;
    $("mix-overview-note").textContent =
      `Success rates and selected demo counts are averaged across seeds ${seeds.join(", ")}. Each seed uses the same 72 gap-balanced poses.`;
    renderMixComparison("mix-overview", "All");
    renderMixComparison("mix-holes", "Both gaps");
    const base = poolRolloutRegions(baseline ?? []).find(region => region.region === "Both gaps");
    $("mix-holes-baseline").textContent = base?.total
      ? `Target-only base · ${(100 * base.successes / base.total).toFixed(1)}% (${base.successes}/${base.total})` : "";
    $("mix-overview-table").hidden = false;
  }

  function renderMixComparison(section, region) {
    const {methods, budgets, policies, selections} = mixReport;
    const columns = ["Selector", ...budgets.map(budget => "+" + budget + " demos")];
    $(section + "-columns").replaceChildren(...columns.map(label => {
      const cell = node("th", "", label);
      cell.scope = "col";
      return cell;
    }));
    $(section + "-rows").replaceChildren(...Object.entries(methods).map(([method, label]) => {
      const row = document.createElement("tr");
      const title = node("th", "", label);
      title.scope = "row";
      row.append(title);
      for (const budget of budgets) {
        const matches = item => item.method === method && item.budget === budget;
        const outcome = poolRolloutRegions(policies.filter(matches)).find(row => row.region === region);
        const rate = 100 * outcome.successes / outcome.total;
        const bar = node("div", "mix-outcome-bar", "");
        bar.style.setProperty("--success-share", rate + "%");
        bar.setAttribute("aria-hidden", "true");
        const cell = document.createElement("td");
        cell.append(node("strong", "", rate.toFixed(1) + "% success"),
          node("span", "mix-outcome-counts", `${outcome.successes} success · ${outcome.failures} failure`), bar);
        if (region === "All") {
          const selected = selections.filter(matches);
          const mean = count => (selected.reduce((sum, entry) => sum + count(entry), 0) / selected.length).toFixed(1);
          cell.append(node("p", "", `In either gap ${mean(entry => budget - entry.gaps.Outside)} · In both ${mean(entry => entry.gaps.Both)}`),
            node("p", "", `Better ${mean(entry => entry.labels.better)} · Okay ${mean(entry => entry.labels.okay)} · Worse ${mean(entry => entry.labels.worse)}`));
        }
        row.append(cell);
      }
      return row;
    }));
  }

  function showMixRollouts() {
    const policies = mixReport?.policies.filter(policy => policy.method === mixMethod.value
      && policy.budget === Number(mixBudget.value)
      && (mixSeed.value === "average" || policy.seed === Number(mixSeed.value))) ?? [];
    const points = policies.flatMap(policy => policy.episodes);
    setRolloutPoints(points, dataset.holes, true);
    renderRolloutSummary(poolRolloutRegions(policies));
    const repeatNote = policies.length > 1 ? " When seeds share a reset, the colors show each outcome’s share." : "";
    $("coverage-note").textContent = points.length
      ? `${points.length} gap-balanced rollouts across ${policies.length} ${policies.length === 1 ? "seed" : "seeds"}.${repeatNote}`
      : "";
    renderPlots();
  }

  function renderPlots() {
    legend.replaceChildren(...(state ? [...state.groups].reverse().map(group => {
      const item = node("span", "coverage-key", group.label + " · " + group.ids.length + (state.rollouts ? " rollout" : " demo") + (group.ids.length === 1 ? "" : "s"));
      const swatch = node("i", "", "");
      swatch.style.background = colors[group.name];
      item.prepend(swatch);
      return item;
    }) : []));
    const grasp = state?.grasp;
    graspProjection.hidden = !grasp;
    $("coverage-position-title").textContent = grasp ? "Grasp position offset" : "Nut position";
    $("coverage-position-unit").textContent = grasp ? "Gripper frame · meters" : "World XY · meters";
    $("coverage-heading-title").textContent = grasp ? "Grasp heading offset" : "Nut heading";
    $("coverage-heading-unit").textContent = grasp ? "Folded heading · degrees" : "World yaw · degrees";
    position.setAttribute("aria-label", grasp
      ? `Success and failure by gripper-frame ${grasp.labels.join(" and ")} position offset`
      : "Equal-scale scatter plot of nut X and Y positions");
    $("position-note").textContent = currentPositionHint();
    $("heading-note").textContent = currentHeadingHint();
    const gaps = rolloutHeadingGaps();
    $("heading-gap-key").hidden = !gaps.length;
    const gapLabel = gaps.length
      ? ". Red bars below the axis mark heading gaps " + gaps.map(([lo, hi]) => `${lo}° to ${hi}°`).join(" and ") + "."
      : "";
    const angle = grasp ? "folded heading" : "yaw";
    heading.setAttribute("aria-label", state?.rollouts ? `Success and failure counts by 15-degree ${angle} bin` + gapLabel
      : "Histogram of nut yaw in 15-degree bins, normalized within each group");
    draw();
  }

  function surface(canvas) {
    const width = canvas.clientWidth, height = canvas.clientHeight;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width*ratio);
    canvas.height = Math.round(height*ratio);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.font = "12px ui-monospace, monospace";
    return {ctx, width, height};
  }

  function gridLine(ctx, x1, y1, x2, y2) {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  function samples(id) {
    if (state.rollouts) return [state.rollouts[id].pose];
    const poses = dataset.poses[id];
    return state.across ? poses : [poses[0]];
  }

  function drawGraspCutoff(ctx, px, py, grasp) {
    const {axes:[x, y], fit} = grasp;
    const covariance = fit.covariance_m2;
    const width = Math.sqrt(covariance[x][x]);
    const shear = covariance[y][x] / width;
    const height = Math.sqrt(covariance[y][y] - shear * shear);
    const radius = Math.sqrt(fit.max_mahalanobis_squared);
    ctx.save();
    ctx.strokeStyle = "#64746c";
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    for (let i = 0; i <= 72; i++) {
      const theta = 2 * Math.PI * i / 72;
      const a = radius * Math.cos(theta), b = radius * Math.sin(theta);
      const cx = px(fit.mean_m[x] + width * a);
      const cy = py(fit.mean_m[y] + shear * a + height * b);
      if (i === 0) ctx.moveTo(cx, cy);
      else ctx.lineTo(cx, cy);
    }
    ctx.stroke();
    ctx.restore();
  }

  function drawPosition() {
    const {ctx, width, height} = surface(position);
    plotted = [];
    positionChart = null;
    if (!state || width < 100) return;
    const domain = state.grasp?.domain ?? domains[state.rollouts ? "initial" : sampling.value];
    const {x:[minX,maxX], y:[minY,maxY], grid} = domain;
    const [xlabel, ylabel] = state.grasp?.labels ?? ["X", "Y"];
    const scale = Math.min((width-91)/(maxX-minX), (height-68)/(maxY-minY));
    const left = 58 + (width-79-(maxX-minX)*scale)/2;
    const bottom = height-44 - (height-68-(maxY-minY)*scale)/2;
    const px = x => left + (x-minX)*scale;
    const py = y => bottom - (y-minY)*scale;
    positionChart = {left, right:px(maxX), top:py(maxY), bottom, minY, maxY, scale, py};
    if (state.holes && !state.across) {
      ctx.fillStyle = "rgba(190, 48, 60, .10)";
      for (const [start, end] of state.holes.position_gaps_m) {
        ctx.fillRect(left, py(end), (maxX-minX)*scale, (end-start)*scale);
      }
    }
    ctx.fillStyle = "#556961";
    ctx.strokeStyle = "#dce5df";
    const step = state.across && width < 460 ? grid*2 : grid;
    const precision = state.across ? 1 : 2;
    ctx.textAlign = "center";
    for (let x=minX; x<=maxX+1e-8; x+=step) {
      gridLine(ctx, px(x), py(minY), px(x), py(maxY));
      ctx.fillText(x.toFixed(precision), px(x), bottom+17);
    }
    ctx.textAlign = "right";
    for (let y=minY; y<=maxY+1e-8; y+=step) {
      gridLine(ctx, px(minX), py(y), px(maxX), py(y));
      ctx.fillText(y.toFixed(precision), left-8, py(y)+4);
    }
    ctx.strokeStyle = "#8b9f94";
    ctx.strokeRect(left, py(maxY), (maxX-minX)*scale, (maxY-minY)*scale);
    ctx.textAlign = "center";
    ctx.fillText(xlabel + " (m)", px((minX+maxX)/2), bottom+35);
    ctx.save();
    ctx.translate(left-43, py((minY+maxY)/2));
    ctx.rotate(-Math.PI/2);
    ctx.fillText(ylabel + " (m)", 0, 0);
    ctx.restore();
    if (state.grasp) drawGraspCutoff(ctx, px, py, state.grasp);
    for (const group of state.groups) {
      ctx.fillStyle = colors[group.name];
      ctx.beginPath();
      const radius = state.across ? 1.9 : 3.6;
      for (const id of group.ids) {
        for (const [x,y,yaw] of samples(id)) {
          const cx = px(x), cy = py(y);
          const successShare = state.mixed?.get(poseKey(state.rollouts[id]));
          if (successShare !== undefined) {
            const first = Math.PI / 2;
            const split = first + 2 * Math.PI * successShare;
            const start = group.name === "success" ? first : split;
            const end = group.name === "success" ? split : first + 2 * Math.PI;
            ctx.moveTo(cx, cy);
            ctx.arc(cx, cy, radius, start, end);
            ctx.closePath();
          } else {
            ctx.moveTo(cx+radius, cy);
            ctx.arc(cx, cy, radius, 0, 2*Math.PI);
          }
          plotted.push({cx, cy, x, y, yaw, id});
        }
      }
      // A shared path applies opacity once to a group's overlapping markers.
      ctx.fill();
    }
  }

  function drawHeading() {
    const {ctx, width, height} = surface(heading);
    headingChart = null;
    if (!state || width < 100) return;
    const left = 54, right = width-18, top = 23, bottom = height-47;
    const angleMin = state.grasp ? -90 : -180;
    const angleWidth = -2 * angleMin;
    const binCount = angleWidth / degreesPerBin;
    const binWidth = (right-left)/binCount;
    const headingX = yaw => left + (yaw - angleMin) / angleWidth * (right - left);
    if (state.holes && !state.across) {
      ctx.fillStyle = "rgba(190, 48, 60, .10)";
      for (const [start, end] of state.holes.heading_gaps_deg) {
        ctx.fillRect(headingX(start), top, headingX(end) - headingX(start), bottom - top);
      }
    }
    const series = state.groups.map(group => {
      const percentages = new Array(binCount).fill(0);
      for (const id of group.ids) {
        const poses = samples(id);
        const weight = state.rollouts ? 1 : 100/(group.ids.length*poses.length);
        for (const [, , yaw] of poses) {
          const wrapped = ((yaw - angleMin) % angleWidth + angleWidth) % angleWidth;
          percentages[Math.floor(wrapped/degreesPerBin)] += weight;
        }
      }
      return {...group, percentages};
    });
    const totals = new Array(binCount).fill(0);
    for (const group of series) group.percentages.forEach((value, bin) => { totals[bin] += value; });
    const maximum = state.rollouts ? Math.max(...totals) : Math.max(...series.flatMap(group => group.percentages));
    const tick = state.rollouts ? Math.max(1, Math.ceil(maximum/5)) : maximum > 40 ? 20 : maximum > 20 ? 10 : 5;
    const upper = Math.ceil(maximum/tick)*tick;
    ctx.strokeStyle = "#dce5df";
    ctx.fillStyle = "#556961";
    ctx.textAlign = "right";
    for (let value=0; value<=upper; value+=tick) {
      const y = bottom - value/upper*(bottom-top);
      gridLine(ctx, left, y, right, y);
      ctx.fillText(String(value) + (state.rollouts ? "" : "%"), left-7, y+4);
    }
    const barWidth = (binWidth-1)/(state.rollouts ? 1 : series.length);
    const offsets = new Array(binCount).fill(0);
    for (const [index, group] of series.entries()) {
      ctx.fillStyle = colors[group.name];
      group.percentages.forEach((value, bin) => {
        const barHeight = value/upper*(bottom-top);
        const within = state.rollouts ? 0 : index*barWidth;
        ctx.fillRect(left+bin*binWidth+within, bottom-offsets[bin]-barHeight, barWidth, barHeight);
        if (state.rollouts) offsets[bin] += barHeight;
      });
    }
    const gapMarkers = rolloutHeadingGaps().map(([lo, hi]) => ({lo, hi, x:headingX(lo), endX:headingX(hi)}));
    const markerTop = bottom + 2, markerHeight = 6;
    ctx.fillStyle = headingGapColor;
    for (const marker of gapMarkers) {
      ctx.fillRect(marker.x, markerTop, marker.endX - marker.x, markerHeight);
    }
    ctx.fillStyle = "#556961";
    ctx.textAlign = "center";
    const angleStep = width < 460 ? angleWidth / 4 : angleWidth / 6;
    for (let angle = angleMin; angle <= -angleMin; angle += angleStep) {
      ctx.fillText(angle+"°", headingX(angle), bottom+20);
    }
    ctx.fillText(state.grasp ? "Grasp heading offset (°)" : "Heading (°)", (left+right)/2, bottom+39);
    headingChart = {left, right, top, bottom, binWidth, series, gapMarkers, markerTop, markerHeight, angleMin};
  }

  function draw() {
    drawPosition();
    renderPositionBand();
    drawHeading();
  }

  function renderPositionBand() {
    positionBand.hidden = true;
    if (!state?.rollouts || !positionChart) return;
    const note = $("position-note");
    if (hoveredY === null) {
      note.textContent = currentPositionHint();
      return;
    }
    const {left, right, minY, maxY, scale, py} = positionChart;
    const start = Math.max(minY, Math.min(maxY - bandWidth, hoveredY - bandWidth / 2));
    const end = start + bandWidth;
    let successes = 0, failures = 0;
    for (const rollout of state.rollouts) {
      const y = rollout.pose[1];
      if (y < start || y >= end) continue;
      if (rollout.success) successes++;
      else failures++;
    }
    const total = successes + failures;
    const rate = total ? (100 * failures / total).toFixed(1) + "%" : "—";
    const axis = state.grasp?.labels[1] ?? "Y";
    note.textContent = `${axis} ${start.toFixed(3)}–${end.toFixed(3)} m · Success ${successes} · Failure ${failures} · Failure rate ${rate}`;
    positionBand.style.left = left + "px";
    positionBand.style.width = (right - left) + "px";
    positionBand.style.top = py(end) + "px";
    positionBand.style.height = bandWidth * scale + "px";
    positionBand.hidden = false;
  }

  function currentPositionHint() {
    const axis = state?.grasp?.labels[1] ?? "Y";
    return state?.rollouts ? `Slide along ${axis} to see outcomes within a 0.02 m band.` : positionHint;
  }

  function currentHeadingHint() {
    return state?.rollouts ? "Point to a bar to see successes, failures and failure rate." : headingHint;
  }

  position.onpointermove = event => {
    if (state?.rollouts && positionChart) {
      const {left, right, top, bottom, minY, scale} = positionChart;
      const inside = event.offsetX >= left && event.offsetX <= right && event.offsetY >= top && event.offsetY <= bottom;
      hoveredY = inside ? minY + (bottom - event.offsetY) / scale : null;
      renderPositionBand();
      return;
    }
    let closest, distance = 10;
    for (const point of plotted) {
      const nextDistance = Math.hypot(point.cx-event.offsetX, point.cy-event.offsetY);
      if (nextDistance > distance) continue;
      distance = nextDistance;
      closest = point;
    }
    $("position-note").textContent = closest
      ? `demo_${closest.id} · X ${closest.x.toFixed(3)} m · Y ${closest.y.toFixed(3)} m · ${closest.yaw.toFixed(1)}°`
      : positionHint;
  };
  heading.onpointermove = event => {
    if (!headingChart) return;
    const {left, right, top, bottom, binWidth, series, gapMarkers, markerTop, markerHeight, angleMin} = headingChart;
    const {offsetX, offsetY} = event;
    if (offsetY >= markerTop && offsetY < markerTop + markerHeight) {
      const marker = gapMarkers.find(item => offsetX >= item.x && offsetX < item.endX);
      if (marker) {
        $("heading-note").textContent = `Heading gap · ${marker.lo}° to ${marker.hi}°`;
        return;
      }
    }
    if (offsetX < left || offsetX >= right || offsetY < top || offsetY >= bottom) {
      $("heading-note").textContent = currentHeadingHint();
      return;
    }
    const bin = Math.floor((offsetX-left)/binWidth);
    const start = angleMin + bin * degreesPerBin;
    const values = series.map(group => group.label + " " + (state.rollouts
      ? group.percentages[bin] : group.percentages[bin].toFixed(1) + "%"));
    if (state.rollouts) {
      const total = series.reduce((sum, group) => sum + group.percentages[bin], 0);
      const failures = series.find(group => group.name === "failure").percentages[bin];
      if (total) values.push((100*failures/total).toFixed(1) + "% failure");
    }
    $("heading-note").textContent = `${start}° to ${start+degreesPerBin}° · ${values.join(" · ")}`;
  };
  position.onpointerleave = () => {
    hoveredY = null;
    positionBand.hidden = true;
    $("position-note").textContent = currentPositionHint();
  };
  heading.onpointerleave = () => { $("heading-note").textContent = currentHeadingHint(); };
  mode.onchange = () => {
    const rollout = viewingRollouts();
    dataModes[rollout ? "rollout" : "coverage"] = mode.value;
    if (rollout && mode.value === "all") {
      recordedOption.hidden = recordedOption.disabled = false;
      evaluation.value = "recorded";
    }
    update();
  };
  seed.onchange = sampling.onchange = evaluation.onchange = graspProjection.onchange = update;
  mixMethod.onchange = mixBudget.onchange = mixSeed.onchange = update;
  inspectorDatasetButtons.forEach(button => {
    button.onclick = () => {
      inspectorMode = button.value;
      if (inspectorMode === "multitask") {
        baseDataset = "multitask";
        mixDataset = "multitask";
      }
      chooseSection();
    };
  });
  coverageDatasetButtons.forEach(button => {
    button.onclick = () => {
      coverageDataset = button.value;
      chooseSection();
    };
  });
  baseDatasetButtons.forEach(button => {
    button.onclick = () => {
      baseDataset = button.value;
      if (baseDataset === "multitask") {
        inspectorMode = "multitask";
        mixDataset = "multitask";
      } else {
        inspectorMode = "single";
        if (mixDataset === "multitask") mixDataset = "square";
      }
      chooseSection();
    };
  });
  mixDatasetButtons.forEach(button => {
    button.onclick = () => {
      mixDataset = button.value;
      if (mixDataset === "multitask") {
        inspectorMode = "multitask";
        baseDataset = "multitask";
      } else if (mixDataset === "square") {
        baseDataset = "square";
      }
      chooseSection();
    };
  });
  window.demoScopeNav = {
    setInspectorMode(value) {
      inspectorMode = value === "multitask" ? "multitask" : "single";
      if (currentSectionName() !== "inspector") {
        location.hash = "#inspector";
      } else {
        chooseSection();
      }
    },
    openMultiTaskInspector(basketKey) {
      inspectorMode = "multitask";
      if (basketKey) {
        const sel = $("mt-inf-basket");
        if (sel && [...sel.options].some(o => o.value === basketKey)) sel.value = basketKey;
      }
      if (currentSectionName() !== "inspector") {
        location.hash = "#inspector";
      } else {
        chooseSection();
      }
      if (basketKey) window.demoScopeMultiTask?.selectBasket(basketKey);
    },
    setCoverageDataset(value) {
      coverageDataset = value === "metaworld" ? "metaworld" : "square";
      if (currentSectionName() !== "distribution-coverage") {
        location.hash = "#distribution-coverage";
      } else {
        chooseSection();
      }
    },
    setBaseDataset(value) {
      baseDataset = value === "multitask" ? "multitask" : "square";
      chooseSection();
    },
    setMixDataset(value) {
      mixDataset = ["square", "metaworld", "metaworld_door_open", "multitask", "libero"].includes(value) ? value : "square";
      chooseSection();
    },
    isMultiTaskActive,
    refreshActiveMetaWorld() {
      metaWorldReady = undefined;
      metaWorldTask = null;
      if (viewingMetaWorld()) {
        metaWorldTask = activeMetaWorldMixTask();
        metaWorldReady = loadMetaWorldReport(metaWorldTask);
      }
    },
  };
  $("rollout-evaluation-info").onclick = () => $("rollout-evaluation-help").showModal();
  $("mix-counts-info").onclick = () => $("mix-counts-help").showModal();
  $("grasp-split-info").onclick = () => $("grasp-split-help").showModal();
  window.addEventListener("holes-report", () => {
    if (!dataset) return;
    if (viewingRollouts() && baseDataset === "square") showRollouts();
  });
  new ResizeObserver(draw).observe($("coverage-content"));
  window.addEventListener("hashchange", chooseSection);
  chooseSection();
})();
