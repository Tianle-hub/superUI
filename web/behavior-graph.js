"use strict";

(() => {
  const get = id => document.getElementById("bg-" + id);
  const [dataset, basket, target, model, trainingCase] = ["dataset", "basket", "target", "model", "case"].map(get);
  const svgNS = "http://www.w3.org/2000/svg";
  const colors = ["#e9cc79", "#e6bd72", "#c3d7b6", "#d1dcb4", "#f0dd93",
    "#dfc8a6", "#e1c7b1", "#c5dbe2", "#e9c99d", "#c7d5a9"];
  const glyph = {start: "▶", success: "✓", failure: "×", rare: "…", end: "·"};
  const gallerySize = 14;
  const graphRoot = "/api/behavior-graph";
  let catalog, loading, request, poll, graph, nodes, episodes, selected, position, segment, videos = [];
  const isMultitask = () => dataset.value === "metaworld-multi";
  const datasetModels = () => catalog.datasets.find(row => row.id === dataset.value).models ?? catalog.models;
  let pendingLiberoModel;
  const number = value => Number(value).toLocaleString();
  const percentage = value => (100 * value).toFixed(1) + "%";

  function options(field, choices, value) {
    field.replaceChildren(...choices.map(option => new Option(option.label, option.id)));
    if (choices.some(option => option.id === value)) field.value = value;
  }

  function fillTargets() {
    const setting = catalog.datasets.find(row => row.id === dataset.value);
    get("basket-label").hidden = !isMultitask();
    if (isMultitask()) {
      const chosen = setting.targets.find(row => row.id === basket.value);
      const tasks = chosen.tasks.map(task => ({
        id: task, label: task === "pick-place-wall" ? "PickPlaceWall" : task,
      }));
      options(target, [{id: "", label: "Choose a target task"}, ...tasks], "");
      target.options[0].disabled = true;
    } else {
      options(target, setting.targets);
    }
  }

  function fillDataset() {
    const setting = catalog.datasets.find(row => row.id === dataset.value);
    if (isMultitask()) {
      options(basket, setting.targets, basket.value);
      options(model, catalog.multitask_models, "datamil_k825");
    } else {
      options(model, datasetModels(), "datamil");
    }
    fillTargets();
    fillCases();
  }

  function fillCases() {
    const singleMw = dataset.value === "metaworld-single";
    get("case-label").hidden = !singleMw;
    if (isMultitask()) return;
    const chosen = datasetModels().find(row => row.id === model.value);
    const choices = catalog.cases.filter(row => {
      if (row.tasks && !row.tasks.includes(target.value)) return false;
      return singleMw
        ? row.model === model.value || row.model === null
        : row.id === chosen.default;
    });
    options(trainingCase, choices, chosen.default);
  }

  function selectionPath() {
    if (isMultitask()) return [dataset.value, basket.value, target.value, model.value];
    return [dataset.value, target.value, trainingCase.value];
  }

  function showBuildStatus(data) {
    const button = get("build");
    const waiting = data.state === "queued" || data.state === "running";
    if (data.checkpoint_step != null) {
      get("summary").textContent = "Archived success " + percentage(data.archived_rate)
        + " · Checkpoint " + number(data.checkpoint_step) + " updates";
    }
    get("status").textContent = {
      idle: "Build both comparisons for the selected task.",
      queued: "Graph construction is queued.",
      running: "Recording rollouts and building both graphs…",
      failed: "Graph construction failed. You can retry this task.",
      unavailable: "No completed v2 evaluation is available for this selection.",
    }[data.state] ?? "Behavior graph could not be loaded.";
    button.hidden = waiting || data.state === "unavailable";
    button.disabled = waiting;
    if (waiting) poll = setTimeout(() => openGraph(true), 2000);
  }

  function pause() {
    videos.forEach(video => video.pause());
    get("play").textContent = "Play";
  }

  async function openGraph(quiet = false) {
    clearTimeout(poll);
    request?.abort();
    const controller = new AbortController();
    request = controller;
    if (!quiet) {
      pause();
      graph = null;
      get("summary").textContent = "";
      get("content").hidden = true;
      get("build").hidden = true;
      get("status-panel").hidden = false;
      get("status").textContent = "Loading behavior graph…";
    }
    if (isMultitask() && !target.value) {
      get("status").textContent = "Choose a target task in the selected basket.";
      return;
    }
    const route = selectionPath().join("/");
    try {
      const response = await fetch(graphRoot + "/" + route, {signal: controller.signal, cache: "no-cache"});
      if (controller.signal.aborted) return;
      if (response.status === 404) {
        const libero = dataset.value === "libero";
        get("status").textContent = libero ? "Waiting for the first recorded book-caddy rollouts."
          : "No behavior graph has been exported for this selection.";
        if (libero) poll = setTimeout(() => openGraph(true), 30_000);
        return;
      }
      if (!response.ok) throw new Error("Behavior graph could not be loaded.");
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (data.state) {
        showBuildStatus(data);
        return;
      }
      graph = data;
      episodes = new Map(graph.episodes.map(episode => [episode.id, episode]));
      const counts = graph.episodes.length;
      get("summary").textContent = [
        graph.source, counts + " rollouts", graph.behavior_count + " behaviors",
        graph.checkpoint_step && "Checkpoint " + number(graph.checkpoint_step) + " updates",
        "Recorded success " + graph.successes + "/" + counts,
        ...(graph.archive_successes == null ? [] : ["Archived success " + graph.archive_successes + "/" + counts])
      ].filter(Boolean).join(" · ");
      get("branches").checked = false;
      get("branches").disabled = !graph.all_nodes || graph.all_nodes.length === graph.nodes.length;
      get("status-panel").hidden = true;
      get("content").hidden = false;
      drawTree();
      renderDiscovery(graph.discovery);
    } catch (error) {
      if (!controller.signal.aborted) get("status").textContent = "Behavior graph could not be loaded.";
    }
  }

  async function startBuild() {
    const path = selectionPath().slice(0, -1).join("/");
    const controller = new AbortController();
    request?.abort();
    request = controller;
    get("build").disabled = true;
    get("status").textContent = "Starting graph construction…";
    try {
      const response = await fetch(graphRoot + "/" + path + "/build", {
        method: "POST", headers: {"Content-Type": "application/json"}, signal: controller.signal,
      });
      if (!response.ok) throw new Error();
      if (!controller.signal.aborted) openGraph(true);
    } catch (error) {
      if (!controller.signal.aborted) {
        get("status").textContent = "Graph construction could not start.";
        get("build").disabled = false;
      }
    }
  }

  async function open() {
    if (catalog || loading) return;
    loading = true;
    try {
      const response = await fetch(graphRoot + "/catalog");
      if (!response.ok) throw new Error();
      catalog = await response.json();
      options(dataset, catalog.datasets, pendingLiberoModel ? "libero" : "metaworld-single");
      fillDataset();
      if (pendingLiberoModel) {
        model.value = pendingLiberoModel;
        pendingLiberoModel = undefined;
        fillCases();
      }
      await openGraph();
    } catch (error) {
      catalog = null;
      get("status").textContent = "Behavior Graph catalog could not be loaded.";
    } finally {
      loading = false;
    }
  }

  window.demoScopeBehavior = {
    selectLibero(value) {
      if (!catalog) {
        pendingLiberoModel = value;
        return;
      }
      dataset.value = "libero";
      fillDataset();
      model.value = value;
      fillCases();
      openGraph();
    },
  };

  function drawTree() {
    const records = get("branches").checked ? graph.all_nodes : graph.nodes;
    nodes = new Map(records.map(node => [node.id, node]));
    const children = new Map();
    for (const node of records) {
      if (!children.has(node.parent)) children.set(node.parent, []);
      children.get(node.parent).push(node);
    }
    const root = children.get(null)[0];
    const columnWidth = 104;
    let leafCount = 0;
    let lastDepth = 0;
    const layout = new Map();
    function place(node) {
      const descendants = children.get(node.id) ?? [];
      descendants.sort((a, b) => b.episodes.length - a.episodes.length || a.id.localeCompare(b.id));
      const locations = descendants.map(place);
      const x = locations.length ? (locations[0] + locations.at(-1)) / 2 : (leafCount++ + .5) * columnWidth;
      lastDepth = Math.max(lastDepth, node.depth);
      layout.set(node.id, [x, 36 + node.depth * 83]);
      return x;
    }
    place(root);
    const scroll = get("graph-scroll");
    const padding = Math.max(0, scroll.clientWidth - leafCount * columnWidth) / 2;
    const width = Math.max(scroll.clientWidth, leafCount * columnWidth);
    const height = 105 + lastDepth * 83;
    const tree = get("tree");
    tree.style.width = width + "px";
    tree.style.height = height + "px";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("width", width);
    svg.setAttribute("height", height);
    svg.setAttribute("aria-hidden", "true");
    const buttons = [];
    for (const node of records) {
      const [x, y] = layout.get(node.id);
      const fraction = node.episodes.length / root.episodes.length;
      if (node.parent !== null) {
        const [px, py] = layout.get(node.parent);
        const mid = (py + y) / 2;
        const edge = document.createElementNS(svgNS, "path");
        edge.classList.add("bg-edge");
        edge.dataset.child = node.id;
        edge.setAttribute("stroke-width", 0.8 + Math.sqrt(fraction) * 3);
        edge.setAttribute("d", `M ${px + padding} ${py} C ${px + padding} ${mid} ${x + padding} ${mid} ${x + padding} ${y}`);
        svg.append(edge);
      }
      const button = document.createElement("button");
      button.type = "button";
      button.className = "bg-node " + node.kind;
      button.dataset.node = node.id;
      button.style.left = (x + padding) + "px";
      button.style.top = y + "px";
      button.style.setProperty("--diameter", (15 + 23 * Math.sqrt(fraction)) + "px");
      if (node.kind === "behavior") button.style.setProperty("--node-fill", colors[node.behavior % colors.length]);
      const title = node.label + (node.kind === "behavior" ? " (Behavior " + node.behavior + ")" : "");
      button.title = title + " · " + node.episodes.length + " rollouts · " + node.successes + " succeeded";
      button.setAttribute("aria-label", button.title);
      const dot = document.createElement("span");
      dot.className = "bg-node-dot";
      dot.textContent = glyph[node.kind] ?? "";
      const label = document.createElement("span");
      label.className = "bg-node-label";
      label.textContent = node.label.replace(/ \([0-9]+ eps\)$/, "");
      if (node.kind !== "start") {
        const share = document.createElement("small");
        share.textContent = (fraction * 100).toLocaleString(undefined, {maximumFractionDigits: 1}) + "%";
        label.append(share);
      }
      button.append(dot, label);
      button.onclick = () => selectNode(node);
      buttons.push(button);
    }
    tree.replaceChildren(svg, ...buttons);
    const first = children.get(root.id)?.find(node => node.kind === "behavior") ?? root;
    const previous = selected && nodes.get(selected.id);
    selectNode(previous ?? first, !previous);
  }

  function selectNode(node, center = false, episodeId, window) {
    const lastEpisode = episodeId ?? selected?.episodes[position];
    selected = node;
    position = Math.max(0, node.episodes.indexOf(lastEpisode));
    const ancestry = new Set();
    for (let ancestor = node; ancestor; ancestor = nodes.get(ancestor.parent)) ancestry.add(ancestor.id);
    const tree = get("tree");
    tree.querySelectorAll("[data-node]").forEach(button => {
      const active = button.dataset.node === node.id;
      button.classList.toggle("selected", active);
      button.setAttribute("aria-pressed", String(active));
      if (active && center) {
        const viewport = get("graph-scroll");
        viewport.scrollLeft = button.offsetLeft - viewport.clientWidth / 2;
      }
    });
    tree.querySelectorAll("[data-child]").forEach(edge => edge.classList.toggle("active", ancestry.has(edge.dataset.child)));
    const behavior = node.kind === "behavior" ? " (Behavior " + node.behavior + ")" : "";
    get("selection-title").textContent = node.label + behavior + " · " + node.episodes.length + " of " + graph.episodes.length + " rollouts";
    showEpisode(window);
  }

  function mediaPath(episode, filename) {
    return "/behavior-graph-media/" + [...selectionPath(), episode.seed, episode.episode, filename].join("/");
  }

  const seconds = value => value.toFixed(2) + " s";

  function seek(value) {
    for (const video of videos) {
      if (video.readyState >= 1) video.currentTime = Math.min(value, video.duration);
    }
    showTime(value);
  }

  function showTime(value) {
    const time = get("time");
    time.value = value;
    get("clock").textContent = seconds(Math.min(value, Number(time.max))) + " / " + seconds(Number(time.max));
    const active = segment && value >= segment.start && value < segment.end;
    get("replays").querySelectorAll(".bg-camera").forEach(camera => camera.classList.toggle("active", Boolean(active)));
  }

  function showEpisode(window) {
    pause();
    const episode = episodes.get(selected.episodes[position]);
    const title = "Seed " + episode.seed + " · Episode " + episode.episode;
    get("episode").textContent = title + " · " + (episode.success ? "Success" : "Failure");
    segment = window ?? (selected.kind === "behavior"
      ? episode.segments.filter(item => item.behavior === selected.behavior)[selected.visit - 1] : null);
    const start = segment?.start ?? 0;
    const time = get("time");
    time.max = episode.duration;
    time.disabled = true;
    get("loop-label").hidden = !segment;
    get("loop").checked = false;
    get("play").disabled = true;
    const highlight = get("segment-highlight");
    highlight.hidden = !segment;
    if (segment) {
      highlight.style.left = (100 * segment.start / episode.duration) + "%";
      highlight.style.width = (100 * (segment.end - segment.start) / episode.duration) + "%";
    }
    get("segment").textContent = segment ? (window ? "Behavior window " : "Behavior segment ") + seconds(segment.start) + " – " + seconds(segment.end) : "";
    const status = get("media-status");
    status.textContent = "Loading replay…";
    const panels = [];
    const cameras = graph.cameras ?? [{id: "side", label: "Side view"}, {id: "top", label: "Top view"}];
    videos = cameras.map(({id: camera, label}) => {
      const panel = document.createElement("div");
      panel.className = "bg-camera";
      const video = document.createElement("video");
      video.preload = "auto";
      video.muted = true;
      video.playsInline = true;
      video.setAttribute("aria-label", label);
      video.poster = camera === "side" ? mediaPath(episode, "thumb.jpg") : "";
      video.src = mediaPath(episode, camera + ".mp4");
      const name = document.createElement("span");
      name.textContent = label;
      panel.append(video, name);
      panels.push(panel);
      return video;
    });
    const [leader, follower] = videos;
    function ready() {
      if (leader !== videos[0] || !videos.every(video => video.readyState >= 2)) return;
      status.textContent = "";
      get("play").disabled = time.disabled = false;
    }
    videos.forEach(video => {
      video.addEventListener("loadedmetadata", () => {
        if (leader === videos[0]) video.currentTime = Math.min(start, video.duration);
      }, {once: true});
      video.addEventListener("loadeddata", ready, {once: true});
      video.addEventListener("error", () => {
        if (leader !== videos[0]) return;
        pause();
        status.textContent = "Replay unavailable for this rollout.";
      }, {once: true});
    });
    leader.addEventListener("timeupdate", () => {
      if (leader !== videos[0]) return;
      if (!leader.paused && segment && get("loop").checked && leader.currentTime >= segment.end) {
        seek(segment.start);
        return;
      }
      if (follower && Math.abs(leader.currentTime - follower.currentTime) > .16 && follower.readyState >= 2) {
        follower.currentTime = Math.min(leader.currentTime, follower.duration);
      }
      showTime(leader.currentTime);
    });
    leader.addEventListener("ended", () => {
      if (leader !== videos[0]) return;
      if (segment && get("loop").checked) {
        seek(segment.start);
        play();
      } else pause();
    });
    get("replays").style.gridTemplateColumns = cameras.length === 1 ? "minmax(0, 1fr)" : "";
    get("replays").replaceChildren(...panels);
    showTime(start);

    const pageStart = Math.floor(position / gallerySize) * gallerySize;
    const thumbs = selected.episodes.slice(pageStart, pageStart + gallerySize).map((id, index) => {
      const ep = episodes.get(id);
      const thumb = document.createElement("button");
      thumb.type = "button";
      thumb.className = "bg-thumb";
      thumb.setAttribute("aria-current", String(id === episode.id));
      thumb.setAttribute("aria-label", "Seed " + ep.seed + ", episode " + ep.episode + ", " + (ep.success ? "success" : "failure"));
      const image = document.createElement("img");
      image.alt = "";
      image.loading = "lazy";
      image.src = mediaPath(ep, "thumb.jpg");
      const label = document.createElement("span");
      label.textContent = (ep.success ? "✓" : "×") + " " + ep.seed + " / " + ep.episode;
      thumb.append(image, label);
      thumb.onclick = () => { position = pageStart + index; showEpisode(); };
      return thumb;
    });
    get("thumbnails").replaceChildren(...thumbs);
    get("position").textContent = (position + 1) + " / " + selected.episodes.length;
    get("previous").disabled = position === 0;
    get("next").disabled = position === selected.episodes.length - 1;
  }

  async function play() {
    const active = videos;
    if (segment && get("loop").checked && (videos[0].currentTime < segment.start || videos[0].currentTime >= segment.end)) {
      seek(segment.start);
    }
    try {
      await Promise.all(videos.map(video => video.play()));
      if (active === videos && location.hash === "#behavior-graph" && !videos[0].paused) {
        get("play").textContent = "Pause";
      }
    } catch (error) {
      if (active === videos && error.name !== "AbortError") pause();
    }
  }

  function createDiscoveryPanel() {
    const panel = document.createElement("details");
    panel.className = "panel bg-discovery";
    panel.innerHTML = `
      <summary><strong>Behavior Discovery</strong><span id="bg-discovery-meta">UMAP</span></summary>
      <p id="bg-discovery-empty" class="bg-discovery-status" role="status">No UMAP export is available for this graph.</p>
      <div id="bg-discovery-body" class="bg-discovery-body" hidden>
        <div class="bg-discovery-plot">
          <div id="bg-discovery-legend" class="bg-discovery-legend" aria-label="Select a behavior cluster"></div>
          <canvas id="bg-discovery-umap" role="img" aria-label="UMAP scatter plot of rollout windows colored by k-means behavior"></canvas>
          <p id="bg-discovery-hover" class="bg-discovery-status" aria-live="polite">Select a window to open its replay.</p>
        </div>
        <div class="bg-discovery-detail">
          <h3 id="bg-discovery-cluster"></h3>
          <p id="bg-discovery-caption"></p>
          <p id="bg-discovery-source" class="bg-discovery-status"></p>
          <figure>
            <img id="bg-discovery-sheet" alt="">
            <figcaption>Representative rollout windows · time moves left to right</figcaption>
          </figure>
          <button id="bg-discovery-example" type="button">Open an example replay</button>
        </div>
      </div>`;
    get("content").querySelector(".bg-selection").before(panel);
    const canvas = get("discovery-umap");
    const legend = get("discovery-legend");
    const palette = ["#235cb3", "#b95319", "#297344", "#8546a8", "#946503",
      "#a53d6b", "#087f88", "#82665b", "#b23538", "#595d23"];
    const color = cluster => palette[cluster % palette.length];
    const hint = "Select a window to open its replay.";
    let data, current, plotted = [];

    function paint() {
      if (!data || !panel.open) return;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height) return;
      const density = window.devicePixelRatio || 1;
      canvas.width = Math.round(width * density);
      canvas.height = Math.round(height * density);
      const ctx = canvas.getContext("2d");
      ctx.setTransform(density, 0, 0, density, 0, 0);
      const left = 49, top = 14, right = width - 18, bottom = height - 40;
      const [minX, maxX, minY, maxY] = data.bounds;
      const padX = Math.max(.025 * (maxX - minX), .05);
      const padY = Math.max(.025 * (maxY - minY), .05);
      const xAt = x => left + (right - left) * (x - minX + padX) / (maxX - minX + 2 * padX);
      const yAt = y => bottom - (bottom - top) * (y - minY + padY) / (maxY - minY + 2 * padY);
      ctx.fillStyle = "#f7f9f7";
      ctx.fillRect(left, top, right - left, bottom - top);
      ctx.strokeStyle = "#d6dfd8";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i <= 4; i++) {
        const x = xAt(minX + i * (maxX - minX) / 4);
        const y = yAt(minY + i * (maxY - minY) / 4);
        ctx.moveTo(x, top);
        ctx.lineTo(x, bottom);
        ctx.moveTo(left, y);
        ctx.lineTo(right, y);
      }
      ctx.stroke();
      ctx.strokeStyle = "#91a49a";
      ctx.strokeRect(left, top, right - left, bottom - top);
      ctx.fillStyle = "#40564b";
      ctx.font = "12px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("UMAP 1", (left + right) / 2, height - 9);
      ctx.save();
      ctx.translate(17, (top + bottom) / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.fillText("UMAP 2", 0, 0);
      ctx.restore();

      plotted = data.points.map(point => [xAt(point[0]), yAt(point[1]), point]);
      const order = [...plotted].sort((a, b) => Number(a[2][2] === current) - Number(b[2][2] === current));
      for (const [x, y, point] of order) {
        const active = point[2] === current;
        ctx.globalAlpha = current == null || active ? .8 : .25;
        ctx.fillStyle = color(point[2]);
        ctx.beginPath();
        ctx.arc(x, y, active ? 3.2 : 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    function choose(clusterId) {
      current = clusterId;
      for (const button of legend.children) {
        button.setAttribute("aria-pressed", String(button.dataset.cluster === String(clusterId ?? "")));
      }
      const cluster = data.clusters.find(row => row.id === clusterId);
      const detail = panel.querySelector(".bg-discovery-detail");
      detail.hidden = !cluster;
      if (cluster) {
        get("discovery-cluster").textContent = "Behavior " + cluster.id + " · " + cluster.label;
        get("discovery-caption").textContent = cluster.caption || "Visual caption unavailable.";
        const count = number(cluster.windows) + " windows · " + cluster.rollouts + " rollouts";
        get("discovery-source").textContent = cluster.caption && data.caption_model
          ? data.caption_model + " · " + count : count;
        const sheet = get("discovery-sheet");
        sheet.src = "data:image/jpeg;base64," + cluster.sheet;
        sheet.alt = "Contact sheet of representative rollout windows for behavior " + cluster.id;
      }
      paint();
    }

    function pointAt(event) {
      const rect = canvas.getBoundingClientRect();
      let closest = null, limit = 11 ** 2;
      for (const [x, y, point] of plotted) {
        const distance = (event.clientX - rect.left - x) ** 2 + (event.clientY - rect.top - y) ** 2;
        if (distance <= limit) {
          closest = point;
          limit = distance;
        }
      }
      return closest;
    }

    canvas.addEventListener("pointermove", event => {
      const point = pointAt(event);
      const ep = point && episodes.get(point[3]);
      get("discovery-hover").textContent = ep
        ? "Behavior " + point[2] + " · Seed " + ep.seed + " · Episode " + ep.episode
          + " · " + seconds(point[4]) + " – " + seconds(point[5]) : hint;
      canvas.style.cursor = ep ? "pointer" : "default";
    });
    canvas.addEventListener("pointerleave", () => { get("discovery-hover").textContent = hint; });
    canvas.addEventListener("click", event => {
      const point = pointAt(event);
      if (point) {
        choose(point[2]);
        openDiscoveryWindow(point);
      }
    });
    get("discovery-example").onclick = () => {
      const members = data.points.filter(point => point[2] === current);
      const x = members.reduce((sum, point) => sum + point[0], 0) / members.length;
      const y = members.reduce((sum, point) => sum + point[1], 0) / members.length;
      const distance = point => (point[0] - x) ** 2 + (point[1] - y) ** 2;
      const example = members.reduce((best, point) => distance(point) < distance(best) ? point : best);
      openDiscoveryWindow(example);
    };
    panel.addEventListener("toggle", paint);
    new ResizeObserver(paint).observe(canvas);

    return function renderDiscovery(projection) {
      data = projection;
      plotted = [];
      get("discovery-empty").hidden = Boolean(data);
      get("discovery-body").hidden = !data;
      get("discovery-meta").textContent = data
        ? data.clusters.length + " behaviors · " + number(data.points.length) + " of "
          + number(data.windows) + " windows · UMAP" : "UMAP";
      if (!data) return;
      const buttons = [{id: null, label: "All clusters"}, ...data.clusters.map(cluster => ({
        id: cluster.id, label: String(cluster.id), title: cluster.label,
      }))].map(({id, label, title}) => {
        const button = document.createElement("button");
        button.type = "button";
        button.dataset.cluster = id ?? "";
        button.textContent = label;
        if (id != null) {
          button.style.setProperty("--bg-cluster", color(id));
          button.title = title;
          button.setAttribute("aria-label", "Behavior " + id + " · " + title);
        }
        button.onclick = () => choose(id);
        return button;
      });
      legend.replaceChildren(...buttons);
      get("discovery-hover").textContent = hint;
      const initial = data.clusters.reduce((best, cluster) => cluster.windows > best.windows ? cluster : best);
      choose(initial.id);
    };
  }

  function openDiscoveryWindow(point) {
    const [, , behavior, episodeId, start, end] = point;
    const matches = episodes.get(episodeId).segments.filter(segment => segment.behavior === behavior);
    const visit = matches.findIndex(segment => start >= segment.start - .0001 && start < segment.end - .0001) + 1;
    const matchesWindow = node => node.behavior === behavior && node.visit === visit && node.episodes.includes(episodeId);
    let node = [...nodes.values()].find(matchesWindow);
    if (!node && graph.all_nodes) {
      node = graph.all_nodes.find(matchesWindow);
      if (node) {
        get("branches").checked = true;
        drawTree();
      }
    }
    if (node) {
      selectNode(node, true, episodeId, {start, end});
      get("selection-title").scrollIntoView({block: "nearest"});
    }
  }

  const renderDiscovery = createDiscoveryPanel();

  dataset.addEventListener("change", () => { fillDataset(); selected = null; openGraph(); });
  basket.addEventListener("change", () => { fillTargets(); selected = null; openGraph(); });
  get("build").addEventListener("click", startBuild);
  target.addEventListener("change", () => { fillCases(); selected = null; openGraph(); });
  model.addEventListener("change", () => { fillCases(); selected = null; openGraph(); });
  trainingCase.addEventListener("change", () => { selected = null; openGraph(); });
  get("branches").addEventListener("change", drawTree);
  get("previous").onclick = () => { position--; showEpisode(); };
  get("next").onclick = () => { position++; showEpisode(); };
  get("time").addEventListener("input", event => seek(Number(event.target.value)));
  get("loop").addEventListener("change", () => {
    if (get("loop").checked && segment) seek(segment.start);
  });
  get("play").onclick = () => { if (videos[0].paused) play(); else pause(); };
  window.addEventListener("demoscope-view-change", event => {
    if (event.detail.section === "behavior-graph") open();
    else pause();
  });
  if (location.hash === "#behavior-graph") open();
})();
