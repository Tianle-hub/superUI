"""Local demonstration inspector. Start with python viewer.py."""
import argparse
import hashlib
import csv
import json
import mimetypes
import os
import re
import subprocess
import time
from collections import defaultdict
from threading import Lock, BoundedSemaphore
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

import numpy as np

from libero_book_caddy import LiberoBookCaddy, DEFAULT_SOURCE as DEFAULT_LIBERO_SOURCE

from behavior_graph import (
    BehaviorGraphStore, DEFAULT_ROOT as DEFAULT_BEHAVIOR_ROOT, GRAPH_ROUTE, MEDIA_ROUTE,
    MULTITASK_BUILD_ROUTE, MULTITASK_GRAPH_ROUTE, MULTITASK_MEDIA_ROUTE,
)
from multitask_viewer import (
    BASKETS,
    DEFAULT_DATA_DIR as DEFAULT_MT_DATA_DIR,
    DEFAULT_EXP_DIR as DEFAULT_MT_EXP_DIR,
    DEFAULT_REMOTE_EXP as DEFAULT_MT_REMOTE_EXP,
    MultiTaskStore,
    atomic_write_bytes,
    has_ffmpeg,
)

WEB = Path(__file__).resolve().parent / "web"


def _has_prepared_data(candidate: Path) -> bool:
    return any(
        (candidate / rel).is_file()
        for rel in ("square_mh/episodes.json", "push_v2/episodes.json", "metaworld/scores.npz", "alphabot2_abc/episodes.json")
    )


def default_data_dir():
    candidates = (
        Path.home() / "Data/demo_inspector",
        WEB.parent / "demo_inspector",
        WEB.parent.parent / "datasets/demo_inspector",
        Path.home() / "Code/datasets/demo_inspector",
    )
    for candidate in candidates:
        if candidate.is_dir() and _has_prepared_data(candidate):
            return candidate
    for candidate in candidates:
        if candidate.is_dir():
            return candidate
    return Path.home() / "Data/demo_inspector"


DEFAULT_DATA = default_data_dir()
DEFAULT_SQUARE_SPLIT = WEB.parent.parent / "tuco/configs/single_sim/square_mh_holes_v2_both.json"
HOLES_REPORT = "/nas/pollux/tianle/projects/datamil/robomimic/square_mh/dm_torch/square_mh_holes_v2_{variant}/report.json"
FILL_THE_HOLE_RUN = "robomimic/square_mh/fill_the_hole_proxy_gap_v1"
DEFAULT_FILL_THE_HOLE_REPORT = WEB.parent.parent / "datamil/results" / FILL_THE_HOLE_RUN / "report.json"
FILL_THE_HOLE_REPORT = (
    "/nas/pollux/tianle/projects/datamil/robomimic/square_mh/dm_torch/"
    "fill_the_hole_proxy_gap_v1/report.json"
)
METAWORLD_MIX_REPORT = WEB.parent.parent / "datamil/results/metaworld/pick-place-wall/mix_rollouts.json"
METAWORLD_RERANK_ROOT = "/nas/pollux/tianle/projects/datamil/report/metaworld_reranking"
METAWORLD_DOOR_OPEN_MIX_REPORT = WEB.parent.parent / "datamil/results/metaworld/door-open/mix_rollouts.json"
METAWORLD_DOOR_OPEN_ROOT = "/nas/pollux/tianle/projects/datamil/report/metaworld_door_open"
FILL_THE_HOLE_METHODS = {
    "tuco": "TUCO",
    "datamil_target": "DataMIL (target proxy)",
    "datamil_gap": "DataMIL (hole source proxy)",
    "datamil_mix": "DataMIL (target & hole source)",
}
GRASP_SPLIT_MANIFEST = WEB.parent.parent / "tuco/configs/single_sim/square_mh_object_centric_holes_v2.json"
GRASP_DISTRIBUTION = (
    WEB.parent.parent / "datamil/results/robomimic/square_mh/object_centric_holes/initial_grasp_distribution.png"
)
FILM_ROOT = "/nas/pollux/tianle/projects/datamil/robomimic/square_mh/film_v2"
FILM_SINGLE_PROXY_ROOT = f"{FILM_ROOT}/single_proxy"
SINGLE_PROXY_RESULTS = WEB.parent.parent / "datamil/results/robomimic/square_mh/fill_the_hole_single_proxy_v1"
ORIGINAL_RUN_ROOT = "/nas/pollux/tianle/runs/single_sim/square_mh"
RENDER_SCRIPT = WEB.parent / "scripts/render_metaworld.py"


def read(path):
    return json.loads(path.read_text())


def gap_label(pose, manifest):
    pos = any(start <= pose[1] < end for start, end in manifest["position_gaps_m"])
    heading = any(start <= pose[2] < end for start, end in manifest["heading_gaps_deg"])
    return {(True, True): "Both", (True, False): "Position",
            (False, True): "Heading", (False, False): "Outside"}[pos, heading]


class JsonReport:
    def __init__(self, local, host, remote_path, cache_path=None, timeout=20):
        self.local = local
        self.cache_path = cache_path if cache_path is not None else local
        self.host = host
        self.remote_path = remote_path
        self.timeout = timeout
        self.lock = Lock()
        self.next_retry = 0.0
        self.cached_mtime = None
        self.report = {}

    def _read_best_local(self):
        for path in (self.cache_path, self.local):
            if path and path.is_file():
                mtime = path.stat().st_mtime
                if not self.report or self.cached_mtime != (str(path), mtime):
                    self.report = read(path)
                    self.cached_mtime = (str(path), mtime)
                return True
        return False

    def _fetch_remote(self):
        self.next_retry = time.monotonic() + 30.0
        try:
            output = subprocess.check_output(
                ["ssh", "-oBatchMode=yes", "-oConnectTimeout=5", "-oStrictHostKeyChecking=yes",
                 self.host, "cat", self.remote_path],
                stderr=subprocess.DEVNULL,
                timeout=self.timeout,
            )
            parsed = json.loads(output)
            if self.cache_path is not None:
                atomic_write_bytes(self.cache_path, output)
                self.cached_mtime = (str(self.cache_path), self.cache_path.stat().st_mtime)
            self.report = parsed
            return True
        except (OSError, ValueError, subprocess.SubprocessError):
            return False

    def load(self, force_refresh=False):
        with self.lock:
            if force_refresh and self.host and self.remote_path:
                self._fetch_remote()
                if self.report:
                    return self.report
            try:
                if self._read_best_local():
                    return self.report
            except (OSError, ValueError):
                pass
            if self.host and self.remote_path and time.monotonic() >= self.next_retry:
                self._fetch_remote()
            return self.report


def tuco_rows(path):
    with np.load(path, allow_pickle=False) as result:
        ids = result["candidate_ids"]
        selected = result["selected_indices"]
        assert np.array_equal(ids[selected], result["selected_ids"])
        return [(int(ids[i]), float(result["utility"][i])) for i in selected]


def datamil_rows(path):
    result = read(path)
    scores = dict(zip(result["candidate_ids"], result["scores"]))
    ranked = result["ranked_ids"]
    assert len(set(ranked)) == len(scores) == len(ranked)
    assert all(selected == ranked[:int(n)] for n, selected in result["selected"].items())
    return [(i, scores[i]) for i in ranked]


class Catalog:
    def __init__(self, root):
        self.root = root
        self.runs = []
        self.episodes = {}
        self.square_gaps = {}
        for env in ("square_mh", "push_v2", "alphabot2_abc"):
            path = root / env / "episodes.json"
            if path.is_file():
                self.episodes[env] = read(path)
        if "square_mh" in self.episodes:
            self.square()
            self.seed_means()
        if "push_v2" in self.episodes:
            self.push()
        if (root / "metaworld/scores.npz").is_file():
            self.metaworld()
        for run in self.runs:
            run["dataset"] = "metaworld_50" if run["env"] == "metaworld" else "original"

    def add(self, env, method, seed, budgets, path, ranking, losses, metric, model):
        episodes = self.episodes[env]
        rows = []
        assert len({i for i, _ in ranking}) == len(ranking)
        for i, score in ranking:
            ep = episodes[str(i)]
            rows.append(dict(id=i, quality=ep["quality"], score=score, loss=losses.get(str(i)),
                             steps=len(ep["path"])))
        self.runs.append(dict(env=env, method=method, seed=seed, budgets=budgets, rows=rows,
                              source=str(path.relative_to(self.root)), metric=metric, model=model))

    def square(self):
        root = self.root / "square_mh"
        for path in sorted(root.glob("runs/single_sim/square_mh/seed*/select/tuco_select_full/selection.npz")):
            seed = int(path.parents[2].name[4:])
            loss_path = root / f"loss_seed{seed}.json"
            loss = read(loss_path) if loss_path.exists() else {}
            args = (loss.get("values", {}), loss.get("metric", "Base EMA diffusion denoising MSE"),
                    loss.get("checkpoint_sha256"))
            ranking = tuco_rows(path)
            self.add("square_mh", "TUCO", seed, [24, 60, len(ranking)], path, ranking, *args)
            dm = root / f"projects/datamil/robomimic/square_mh/dm_torch/base_demos_v2/seed{seed}/ranking/selection.json"
            if dm.exists():
                other = datamil_rows(dm)
                assert {i for i, _ in ranking} == {i for i, _ in other}
                self.add("square_mh", "DataMIL", seed, [24, 60, len(other)], dm, other, *args)

    def label_square_gaps(self, manifest):
        path = self.root / "square_mh/coverage.json"
        if not path.is_file() or not manifest.is_file():
            return
        split = read(manifest)
        self.square_gaps = {key: split[key] for key in ("position_gaps_m", "heading_gaps_deg")}
        poses = read(path)["poses"]
        for run in self.runs:
            if run["env"] != "square_mh":
                continue
            for row in run["rows"]:
                samples = poses.get(str(row["id"]))
                if samples:
                    row["gap"] = gap_label(samples[0], split)

    def holes_catalog(self, report):
        for entry in report.get("rankings", []):
            rows = []
            for row in entry["rows"]:
                ep = self.episodes.get("square_mh", {}).get(str(row["id"]))
                if ep is None:
                    break
                rows.append(dict(row, loss=None, steps=len(ep["path"])))
            if len(rows) != len(entry["rows"]):
                continue
            method = entry["method"]
            yield dict(env="square_mh", method=entry["name"], methodKey=method, seed=entry["seed"],
                       budgets=[*report["budgets"], len(rows)], rows=rows,
                       metric="Candidate denoising loss unavailable for this run",
                       model="Holes++ target-anchor base policy",
                       source="Square MH Holes++ server report")

    def fill_the_hole_catalog(self, report):
        sources = report.get("sources", {})
        by_method = defaultdict(list)
        for run in self.holes_catalog(report):
            by_method[run["methodKey"]].append(run)
        for method, name in FILL_THE_HOLE_METHODS.items():
            for run in by_method[method]:
                reference = ("Holes++ target-only base policy for this seed" if method == "tuco" else
                             "Diffusion policy initialized from scratch in each scoring round")
                for row in run["rows"]:
                    pose = sources.get(str(row["id"]))
                    if pose:
                        row.update(initialY=pose["y"], initialYaw=pose["yaw"])
                yield dict(run, dataset="pos_ori_holes", method=name, model=reference,
                           gaps=self.square_gaps, source=FILL_THE_HOLE_RUN + "/report.json")

    def push(self):
        root = self.root / "push_v2"
        losses = {i: ep["loss"] for i, ep in self.episodes["push_v2"].items()}
        for path in sorted(root.glob("selections/tuco_b*/selection.npz")):
            ranking = tuco_rows(path)
            self.add("push_v2", "TUCO", None, [len(ranking)], path, ranking, losses,
                     "Base EMA MLP action MSE on normalized recorded actions, averaged over all control steps",
                     "push_v2/base/final.pt")

    def seed_means(self):
        for method in ("DataMIL", "TUCO"):
            group = [r for r in self.runs if r["method"] == method and r["env"] == "square_mh"]
            if len(group) < 2:
                continue
            by_id = defaultdict(list)
            for run in group:
                for row in run["rows"]:
                    by_id[row["id"]].append(row)
            rows = []
            for samples in by_id.values():
                score = sum(r["score"] for r in samples) / len(samples)
                losses = [r["loss"] for r in samples if r["loss"] is not None]
                for sample in samples:
                    sample.update(meanScore=score, contributors=len(samples))
                rows.append(dict(samples[0], score=score, loss=sum(losses)/len(losses) if losses else None))
            direction = -1 if method == "TUCO" else 1
            rows.sort(key=lambda r: (direction * r["score"], r["id"]))
            self.runs.append(dict(group[0], seed="mean", rows=rows, runCount=len(group),
                budgets=[24, 60, len(rows)], source=" · ".join(r["source"] for r in group),
                metric="Mean of the available seed-specific base EMA denoising losses for this demo.",
                model="Each contributing seed's base EMA policy"))

    def metaworld(self):
        root = self.root / "metaworld"
        self.mw_positions = np.load(root / "positions.npy", mmap_mode="r")
        with (root / "trajectories.csv").open() as f:
            source = list(csv.DictReader(f))
        with np.load(root / "scores.npz") as values:
            losses, coverage, rounds = values["loss"], values["coverage"], int(values["rounds"])
        assert len(losses) == len(coverage) == len(source)
        episodes, rows, selected = {}, [], set()
        offset = 0
        for i, record in enumerate(source):
            assert i == int(record["idx"])
            steps = int(record["length"])
            episodes[str(i)] = dict(start=offset, end=offset+steps, file=record["file"],
                task=record["task"], success=bool(int(record["success"])))
            offset += steps
            rows.append(dict(id=i, score=float(record["avg_dm"]), loss=float(losses[i]),
                quality=record["kind"], steps=steps, task=record["task"], roundsScored=int(coverage[i])))
            if int(record["datamil_selected"]):
                selected.add(i)
        rows.sort(key=lambda r: (r["score"], r["id"]))
        assert selected == {r["id"] for r in rows[:len(selected)]}
        assert offset == len(self.mw_positions)
        self.episodes["metaworld"] = episodes
        self.runs.append(dict(env="metaworld", method="DataMIL (G-MLP)", seed=None, rounds=rounds,
            budgets=[len(selected), len(rows)], rows=rows, source="metaworld/trajectories.csv",
            metric="Mean tanh-Gaussian action negative log likelihood over up to 32 evenly spaced recorded transitions.",
            model="pick-place-wall/target_only/seed_0/params.msgpack"))
        self.render_slots = BoundedSemaphore(2)
        self.render_locks = [Lock() for _ in range(32)]

    def metaworld_rankings(self, report):
        original = next((run for run in self.runs if run["env"] == "metaworld"), None)
        if original is None:
            return []
        demos = {row["id"]: row for row in original["rows"]}
        results = []
        for item in report.get("rankings", []):
            order, scores = item["ranked_ids"], item["scores"]
            if len(order) != len(scores) or len(order) != len(demos) or set(order) != demos.keys():
                continue
            coverage = item.get("rounds_scored", [])
            losses = item.get("losses", [])
            rows = [dict(demos[i], score=scores[i], loss=losses[i] if losses else None,
                         roundsScored=coverage[i] if coverage else None) for i in order]
            run = dict(env="metaworld", dataset="metaworld_50", method=item["method"], seed=item["seed"],
                       budgets=[item["budget"], len(rows)], source=item["source"], rows=rows)
            if "successes" in item:
                run.update(referenceRollouts={"successes": item["successes"], "failures": item["failures"],
                                              "feasible": item["feasible"], "overflow": item["overflow"],
                                              "maxWindows": item["max_windows"], "projectionDim": item["projection_dim"],
                                              "diffusionDraws": item.get("diffusion_draws")},
                           metric=("Mean denoising loss over sampled action windows."
                                   if item.get("diffusion_draws") else
                                   "Mean-action squared error over sampled transitions."),
                           model="Scratch base policy trained on the five target demos")
            else:
                run.update(rounds=item["rounds"], metric="Target denoising loss drives the metagradient.",
                           model="Scratch diffusion U-Net · 50 original DataMIL rounds")
            results.append(run)
        return results

    def alphabot2_abc_runs(self):
        root = self.root / "alphabot2_abc"
        ep_path = root / "episodes.json"
        if "alphabot2_abc" not in self.episodes and ep_path.is_file():
            self.episodes["alphabot2_abc"] = read(ep_path)
        episodes = self.episodes.get("alphabot2_abc")
        if not episodes:
            return []
        results = []
        for path in sorted((root / "rankings").glob("*.json")):
            item = read(path)
            cand_ids = item["candidate_ids"]
            scores_by_id = dict(zip(cand_ids, item["scores"]))
            counts_by_id = dict(zip(cand_ids, item.get("rounds_scored", [item.get("rounds", 50)] * len(cand_ids))))
            losses = item.get("losses", {})
            rows = []
            for eid in item["ranked_ids"]:
                ep = episodes.get(str(eid))
                if ep is None:
                    continue
                rows.append(dict(
                    id=int(eid),
                    quality=ep["quality"],
                    score=float(scores_by_id[eid]),
                    loss=losses.get(str(eid)),
                    steps=len(ep["path"]),
                    roundsScored=int(counts_by_id[eid]),
                ))
            results.append(dict(
                env="alphabot2_abc",
                dataset="abc_v1_10fps",
                method=item.get("method_label", item["method"]),
                methodKey=item["method"],
                seed=item.get("seed", 0),
                rounds=item.get("rounds", 50),
                budgets=item.get("budgets", [10, 25, 50, len(rows)]),
                rows=rows,
                metric=item.get("metric", "Base ACT checkpoint 030000 right-arm Smooth-L1 loss"),
                model=item.get("model", "ACT checkpoint 030000"),
                source=str(path.relative_to(self.root)),
            ))
        return results

    def metaworld_door_open_rankings(self, report):
        original = next((run for run in self.runs if run["env"] == "metaworld"), None)
        if original is None or not report:
            return []
        demos = {row["id"]: row for row in original["rows"]}
        results = []
        for item in report.get("rankings", []):
            order, scores = item["ranked_ids"], item["scores"]
            if len(order) != len(scores) or len(set(order)) != len(order) or not all(i in demos for i in order):
                continue
            coverage = item.get("rounds_scored", [])
            losses = item.get("losses", [])
            aligned = bool(item.get("aligned_to_ranked_ids"))
            if aligned:
                rows = [
                    dict(
                        demos[i],
                        score=scores[pos],
                        loss=losses[pos] if losses else None,
                        roundsScored=coverage[pos] if coverage else None,
                    )
                    for pos, i in enumerate(order)
                ]
            else:
                rows = [
                    dict(
                        demos[i],
                        score=scores[i],
                        loss=losses[i] if losses else None,
                        roundsScored=coverage[i] if coverage else None,
                    )
                    for i in order
                ]
            run = dict(
                env="metaworld_door_open",
                dataset="metaworld_50_door_open",
                method=item["method"],
                seed=item["seed"],
                budgets=[item["budget"], len(rows)],
                source=item["source"],
                rows=rows,
            )
            if "successes" in item:
                run.update(
                    referenceRollouts={
                        "successes": item["successes"],
                        "failures": item["failures"],
                        "feasible": item["feasible"],
                        "overflow": item["overflow"],
                        "maxWindows": item["max_windows"],
                        "projectionDim": item["projection_dim"],
                        "diffusionDraws": item.get("diffusion_draws"),
                    },
                    metric="Mean-action squared error over sampled transitions.",
                    model="Scratch base policy trained on the five held-out door-open target demos",
                )
            else:
                run.update(
                    rounds=item.get("rounds", 50),
                    metric=item.get(
                        "metric",
                        "Mean tanh-Gaussian action negative log likelihood over up to 32 evenly spaced recorded transitions.",
                    ),
                    model=item.get("model", "door-open/target_only/seed_0/params.msgpack"),
                )
            results.append(run)
        return results

    def _render_env(self):
        env_override = os.environ.get("DEMOSCOPE_CUPID_ENV")
        if env_override:
            prefix = Path(env_override)
        else:
            prefix = next(
                (p for p in (Path.home() / ".local/datamil_mw/envs/datamil",
                             Path.home() / "miniconda/envs/cupid") if p.is_dir()),
                Path.home() / ".local/datamil_mw/envs/datamil",
            )
        mujoco_candidates = [
            *([Path(os.environ["MUJOCO_PY_MUJOCO_PATH"])] if os.environ.get("MUJOCO_PY_MUJOCO_PATH") else []),
            Path.home() / ".local/datamil_mw/src/mujoco210",
            *prefix.glob("lib/python*/site-packages/mujoco_py/binaries/linux/mujoco210"),
            Path.home() / ".mujoco/mujoco210",
        ]
        mujoco = next(p for p in mujoco_candidates if p.is_dir())
        ld_parts = [str(mujoco / "bin")]
        if (prefix / "lib").is_dir():
            ld_parts.append(str(prefix / "lib"))
        if os.environ.get("LD_LIBRARY_PATH"):
            ld_parts.append(os.environ["LD_LIBRARY_PATH"])
        path_parts = [str(prefix / "bin")]
        if os.environ.get("PATH"):
            path_parts.append(os.environ["PATH"])
        env = dict(os.environ, PATH=":".join(path_parts), MUJOCO_PY_MUJOCO_PATH=str(mujoco),
                   MUJOCO_PY_FORCE_CPU="1", LD_LIBRARY_PATH=":".join(ld_parts))
        if (prefix / "include").is_dir():
            env["CPATH"] = str(prefix / "include") + (":" + os.environ["CPATH"] if os.environ.get("CPATH") else "")
        if (prefix / "lib").is_dir():
            env["LIBRARY_PATH"] = str(prefix / "lib") + (":" + os.environ["LIBRARY_PATH"] if os.environ.get("LIBRARY_PATH") else "")
        return prefix, env

    def _run_metaworld_render(self, i, ep, path, frames_mode=False):
        with self.render_locks[int(i) % len(self.render_locks)]:
            if path.is_file():
                return
            with self.render_slots:
                prefix, env = self._render_env()
                cmd = [prefix / "bin/python", RENDER_SCRIPT, self.root / "metaworld",
                       ep["file"], ep["task"], path]
                if frames_mode:
                    cmd.append("--frames")
                subprocess.run(cmd, env=env, check=True, timeout=90)

    def render_video(self, i, ep, path):
        self._run_metaworld_render(i, ep, path, frames_mode=False)

    def render_frames(self, i, ep, path):
        self._run_metaworld_render(i, ep, path, frames_mode=True)


class Handler(BaseHTTPRequestHandler):
    def do_HEAD(self):
        self.serve(False)

    def do_GET(self):
        try:
            self.serve(True)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_POST(self):
        match = MULTITASK_BUILD_ROUTE.fullmatch(urlsplit(self.path).path)
        if match is None:
            return self.send_error(404)
        if self.headers.get_content_type() != "application/json" or self.headers.get("Content-Length", "0") != "0":
            return self.send_error(415, "Send an empty JSON request")
        if not self.server.behavior_graph.start_multitask(*match.groups()):
            return self.send_error(404, "No v2 comparison for this basket task")
        return self.send_json({"ok": True}, True)

    def serve(self, body):
        route = urlsplit(self.path).path
        catalog = self.server.catalog
        mt_store = self.server.multitask

        behavior = self.server.behavior_graph
        if route == "/api/mix-rollouts/libero":
            return self.send_json(self.server.libero.mix(), body)
        if route == "/api/behavior-graph/catalog":
            return self.send_json(behavior.catalog(), body)
        mt_graph = MULTITASK_GRAPH_ROUTE.fullmatch(route)
        if mt_graph:
            basket, task, case = mt_graph.groups()
            directory = behavior.directory("metaworld-multi", task, case, basket)
            if directory is None:
                return self.send_error(404)
            if (directory / "graph.json").is_file():
                return self.send_file(directory / "graph.json", body)
            return self.send_json(behavior.multitask_status(basket, task, case), body)
        graph = GRAPH_ROUTE.fullmatch(route)
        if graph:
            directory = behavior.directory(*graph.groups())
            if directory is None:
                return self.send_error(404)
            dataset, _, case = graph.groups()
            path = self.server.libero.graph(case) if dataset == "libero" else directory / "graph.json"
            return self.send_file(path, body) if path else self.send_error(404)
        media = MEDIA_ROUTE.fullmatch(route)
        mt_media = MULTITASK_MEDIA_ROUTE.fullmatch(route)
        if media or mt_media:
            try:
                if mt_media:
                    basket, *selection = mt_media.groups()
                    path = behavior.media("metaworld-multi", *selection, basket=basket)
                else:
                    dataset, task, case, seed, episode, name = media.groups()
                    path = behavior.media(dataset, task, case, seed, episode, name)
                    if path is None and dataset == "libero" and task == "book-caddy":
                        path = self.server.libero.media(case, seed, episode, name)
            except (OSError, ValueError, subprocess.SubprocessError) as exc:
                self.log_error("Behavior rollout replay failed: %s", getattr(exc, "stderr", None) or exc)
                return self.send_error(503, "Behavior rollout replay failed")
            if path is None:
                return self.send_error(404)
            return self.send_file(path, body)

        if route == "/api/status":
            return self.send_json({
                "server": self.server.remote_host,
                "data_dir": str(catalog.root),
                "exp_dir": str(mt_store.exp_dir),
                "metaworld_data_dir": str(mt_store.data_dir),
                "runs": len(catalog.runs),
            }, body)
        if route == "/api/sync":
            for rep in (
                self.server.fill_the_hole,
                self.server.metaworld_mix,
                self.server.metaworld_rankings,
                self.server.metaworld_door_open_mix,
                self.server.metaworld_door_open_rankings,
                self.server.rollout_preview,
                self.server.original_rollouts,
                self.server.film_reports["index"],
                self.server.film_single_proxy["index"],
                *self.server.holes_reports.values(),
            ):
                rep.load(force_refresh=True)
            overview = mt_store.overview(force_refresh=True)
            mt_store.door_open_coverage(force_refresh=True)
            return self.send_json({"ok": True, "server": self.server.remote_host, "multitask": overview}, body)

        # ---- Unified Multi-Task MetaWorld API (/api/multitask/*) ----
        if route == "/api/multitask/overview":
            return self.send_json(mt_store.overview(), body)
        if route == "/api/multitask/refresh":
            return self.send_json(mt_store.overview(force_refresh=True), body)
        m_inf = re.fullmatch(r"/api/multitask/influence/([a-z0-9_]+)", route)
        if m_inf:
            payload = mt_store.load_ranking(m_inf.group(1))
            if payload is None:
                return self.send_error(404, "Unknown basket")
            return self.send_json(payload, body)
        m_inf_ref = re.fullmatch(r"/api/multitask/influence/([a-z0-9_]+)/refresh", route)
        if m_inf_ref:
            payload = mt_store.load_ranking(m_inf_ref.group(1), force_refresh=True)
            if payload is None:
                return self.send_error(404, "Unknown basket")
            return self.send_json(payload, body)
        m_ep = re.fullmatch(r"/api/multitask/episode/([a-z0-9_]+)/([0-9]+)", route)
        if m_ep:
            detail = mt_store.episode_detail(m_ep.group(1), int(m_ep.group(2)))
            if detail is None:
                return self.send_error(404, "Episode not found")
            if "error" in detail:
                return self.send_error(detail.get("status", 500), detail["error"])
            return self.send_json(detail, body)
        m_vid = re.fullmatch(r"/api/multitask/video/([a-z0-9_]+)/([0-9]+)", route)
        if m_vid:
            try:
                path = mt_store.render_video(m_vid.group(1), int(m_vid.group(2)))
            except (OSError, RuntimeError, subprocess.SubprocessError, StopIteration) as exc:
                self.log_error("Multi-task MetaWorld video render failed: %s", exc)
                return self.send_error(503, f"Camera reconstruction failed: {exc}")
            if path is None or not path.is_file():
                return self.send_error(404)
            return self.send_file(path, body)
        m_frm = re.fullmatch(r"/api/multitask/frames/([a-z0-9_]+)/([0-9]+)", route)
        if m_frm:
            try:
                path = mt_store.render_frames(m_frm.group(1), int(m_frm.group(2)))
            except (OSError, RuntimeError, subprocess.SubprocessError, StopIteration) as exc:
                self.log_error("Multi-task MetaWorld frame render failed: %s", exc)
                return self.send_error(503, f"Camera reconstruction failed: {exc}")
            if path is None or not path.is_file():
                return self.send_error(404)
            return self.send_file(path, body)

        if route == "/api/catalog/metaworld":
            metaworld_runs = catalog.metaworld_rankings(self.server.metaworld_rankings.load())
            door_open_runs = catalog.metaworld_door_open_rankings(self.server.metaworld_door_open_rankings.load())
            return self.send_json([run for run in catalog.runs if run["env"] == "metaworld"] + metaworld_runs + door_open_runs, body)
        if route == "/api/catalog":
            mission_runs = catalog.fill_the_hole_catalog(self.server.fill_the_hole.load())
            metaworld_runs = catalog.metaworld_rankings(self.server.metaworld_rankings.load())
            door_open_runs = catalog.metaworld_door_open_rankings(self.server.metaworld_door_open_rankings.load())
            alphabot_runs = catalog.alphabot2_abc_runs()
            libero = [self.server.libero.ranking] if self.server.libero.ranking else []
            return self.send_json([*catalog.runs, *mission_runs, *metaworld_runs, *door_open_runs, *alphabot_runs, *libero], body)
        if route == "/api/mix-rollouts/metaworld/door-open":
            report = self.server.metaworld_door_open_mix.load()
            if not report:
                return self.send_error(503, "MetaWorld door-open rollout results are unavailable")
            return self.send_json(report, body)
        if route == "/api/mix-rollouts/metaworld":
            try:
                report = read(METAWORLD_MIX_REPORT)
            except (OSError, ValueError):
                return self.send_error(503, "MetaWorld rollout results are unavailable")
            updated = self.server.metaworld_mix.load()
            long_steps_path = catalog.root / "remote_cache/metaworld_diffusion_long_steps.json"
            long_steps = read(long_steps_path) if long_steps_path.is_file() else None
            if updated:
                report["reranking"] = dict(updated["status"])
                report["methods"].extend(updated["tuco"]["gaussian_mlp"])
                diffusion = report["diffusion"]
                report["analysis"] = ["Gaussian MLP. " + text if i < 3 else text
                                      for i, text in enumerate(report["analysis"])]
                if long_steps:
                    # Replace undertrained 4k-step diffusion table with long-step U-Net & DiT results + clear controls.
                    archived_by_id = {row.get("id"): row for row in diffusion.get("methods", [])}
                    rows = [
                        *long_steps.get("uniform_256k", []),
                        *long_steps.get("uniform_256k_val", []),
                        *long_steps.get("cotrain_32k", []),
                    ]
                    ref_labels = [
                        ("target_only", "Diffusion U-Net · Target only (4,000 updates)"),
                        ("datamil_top825_only_pick_place_wall_plus_target",
                         "Diffusion U-Net · Only pick-place-wall + target (4,000 updates)"),
                        ("random10", "Diffusion U-Net · Random (4,000 updates)"),
                        ("datamil_top10", "Diffusion U-Net · DataMIL Top 825 (4,000 updates · undertrained ref)"),
                    ]
                    for rid, rlabel in ref_labels:
                        if rid in archived_by_id:
                            rows.append(dict(archived_by_id[rid], label=rlabel))
                    rows.extend(updated["tuco"]["diffusion_unet"])
                    diffusion["methods"] = rows
                    diffusion["ranking"] = "Long-step Diffusion U-Net & DiT (256k uniform / 32k co-train)"
                    report["reranking"]["long_steps_complete"] = True
                    report["analysis"] = [text for text in report["analysis"] if not text.startswith(
                        ("The diffusion U-Net reached",))]
                    report["analysis"].extend([
                        "Long-step uniform diffusion (DataMIL Top 825, source-only, 256,000 updates): Diffusion U-Net reached 78.4% (196/250; 74.8% val-selected) and Diffusion DiT reached 77.2% (193/250; 55.2% val-selected), up from 1.2% at 4,000 updates and 36.8%/37.2% at 128,000 updates.",
                        "Long-step co-training (DataMIL Top 825 + 5 target demos, 32,000 updates): Diffusion U-Net reached 66.8% (uniform), 87.2% (12.5% target batch), and 96.0% (25% target batch); Diffusion DiT reached 60.4% (uniform), 87.6% (12.5% target batch), and 92.0% (25% target batch) — both surpassing Gaussian MLP's 90.4%.",
                    ])
                else:
                    fresh = updated["diffusion"]
                    if fresh:
                        by_condition = {row["label"]: row for row in fresh}
                        top = by_condition.get("DataMIL · Top 825")
                        same = by_condition.get("DataMIL · Only pick-place-wall + target")
                        if top and same:
                            diffusion["methods"] = fresh
                            report["analysis"] = [text for text in report["analysis"] if not text.startswith(
                                ("The diffusion U-Net reached", "The two policy families use"))]
                            top_success = sum(run["successes"] for run in top["runs"])
                            same_success = sum(run["successes"] for run in same["runs"])
                            report["analysis"].append(
                                f"Diffusion DataMIL selected {same['source_trajectories']} same-task source trajectories. "
                                f"The full selection scored {top_success}/250. The same-task selection plus five target demos "
                                f"scored {same_success}/250."
                            )
                        else:
                            diffusion["methods"].extend(fresh)
                            for row in fresh:
                                if row.get("runs"):
                                    succ = sum(run["successes"] for run in row["runs"])
                                    total = 50 * len(row["runs"])
                                    report["analysis"].append(f"{row['label']} scored {succ}/{total}.")
                    diffusion["ranking"] = "Diffusion DataMIL ranking" if fresh else "Earlier Gaussian MLP ranking"
                    diffusion["methods"].extend(updated["tuco"]["diffusion_unet"])
                for family, label in (("gaussian_mlp", "G-MLP"), ("diffusion_unet", "Diffusion U-Net")):
                    mixed, control = updated["tuco"][family]
                    stats = updated["status"]["tuco"][family]
                    if stats["scored_policies"] == 5 and stats["controls"] == stats["eligible_controls"] and control["runs"]:
                        mixed_success = sum(run["successes"] for run in mixed["runs"])
                        failure_success = sum(run["successes"] for run in control["runs"])
                        failure_total = 50 * len(control["runs"])
                        report["analysis"].append(
                            f"TUCO {label}. All reference outcomes yielded {mixed_success}/250 successes. "
                            f"Ranking with failed references alone yielded {failure_success}/{failure_total}."
                        )
            return self.send_json(report, body)
        if route == "/api/mix-rollouts":
            try:
                report = read(DEFAULT_FILL_THE_HOLE_REPORT.with_name("curated_rollouts.json"))
            except (OSError, ValueError):
                return self.send_error(503, "Curated rollout results are unavailable")
            report["methods"] = {**FILL_THE_HOLE_METHODS, "random": "Random"}
            return self.send_json(report, body)
        if route == "/api/square-holes/grasp":
            try:
                report = read(GRASP_DISTRIBUTION.with_name("base_rollout_report.json"))
                manifest = GRASP_SPLIT_MANIFEST.read_bytes()
                split = json.loads(manifest)
            except (OSError, ValueError):
                return self.send_error(503, "Object-centric base rollouts are unavailable")
            if hashlib.sha256(manifest).hexdigest() != report["split_sha256"]:
                return self.send_error(409, "Object-centric rollout report belongs to a different split")
            report.update(position_gaussian=split["position_gaussian"], heading_gaps_deg=split["heading_gaps_deg"])
            return self.send_json(report, body)
        if route == "/api/square-holes/original":
            info = dict(self.server.rollout_preview.load().get("original", {}))
            if "recorded" not in info:
                recorded = self.server.original_rollouts.load()
                if recorded:
                    info["recorded"] = recorded
            return self.send_json(info, body)
        if route in ("/api/square-holes", "/api/square-holes/pos", "/api/square-holes/ori"):
            variant = {"/api/square-holes": "both"}.get(route, route.rsplit("/", 1)[-1])
            current = self.server.holes_reports[variant].load()
            info = {key: value for key, value in current.items() if key not in ("rankings", "sources")}
            preview = self.server.rollout_preview.load().get(variant)
            if preview:
                saved = current.get("rollouts", {})
                available = preview["rollouts"]
                # Use the freshest complete snapshot of saved episodes, including any staged batches.
                covers_saved = all(len(available.get(seed, [])) >= len(rows) for seed, rows in saved.items())
                if covers_saved and sum(map(len, available.values())) > sum(map(len, saved.values())):
                    info.update(rollouts=available, base_summary=preview["base_summary"])
                info.setdefault("status", preview["status"])
                info["expected_rollouts"] = preview["expected_rollouts"]
                if "gap_balanced" in preview:
                    info["gap_balanced"] = preview["gap_balanced"]
            info["runs"] = list(catalog.holes_catalog(current))
            return self.send_json(info, body)
        if route == "/api/square-film":
            return self.send_json(self.server.film_reports["index"].load(), body)
        film = re.fullmatch(r"/api/square-film/(both|pos|ori)/([0-2])", route)
        if film:
            return self.send_json(self.server.film_reports[film.groups()].load(), body)
        if route == "/api/square-film-single-proxy":
            return self.send_json(self.server.film_single_proxy["index"].load(), body)
        single_proxy = re.fullmatch(r"/api/square-film-single-proxy/(both)/([0-2]|all)", route)
        if single_proxy:
            return self.send_json(self.server.film_single_proxy[single_proxy.groups()].load(), body)
        # ---- MetaWorld door-open Coverage Diagnostics API ----
        if route == "/api/coverage/metaworld/door-open":
            payload = mt_store.door_open_coverage()
            if not payload.get("available"):
                return self.send_error(503, payload.get("error", "door-open coverage unavailable"))
            return self.send_json(payload, body)
        m_do_ep = re.fullmatch(r"/api/coverage/metaworld/door-open/episode/([0-9]+)", route)
        if m_do_ep:
            detail = mt_store.door_open_episode_detail(int(m_do_ep.group(1)))
            if detail is None:
                return self.send_error(404, "Episode not found")
            if "error" in detail:
                return self.send_error(detail.get("status", 500), detail["error"])
            return self.send_json(detail, body)
        m_do_vid = re.fullmatch(r"/api/coverage/metaworld/door-open/video/([0-9]+)", route)
        if m_do_vid:
            try:
                path = mt_store.render_door_open_video(int(m_do_vid.group(1)))
            except (OSError, RuntimeError, subprocess.SubprocessError, StopIteration) as exc:
                self.log_error("MetaWorld door-open video render failed: %s", exc)
                return self.send_error(503, f"Camera reconstruction failed: {exc}")
            if path is None or not path.is_file():
                return self.send_error(404)
            return self.send_file(path, body)
        m_do_frm = re.fullmatch(r"/api/coverage/metaworld/door-open/frames/([0-9]+)", route)
        if m_do_frm:
            try:
                path = mt_store.render_door_open_frames(int(m_do_frm.group(1)))
            except (OSError, RuntimeError, subprocess.SubprocessError, StopIteration) as exc:
                self.log_error("MetaWorld door-open frame render failed: %s", exc)
                return self.send_error(503, f"Camera reconstruction failed: {exc}")
            if path is None or not path.is_file():
                return self.send_error(404)
            return self.send_file(path, body)

        if route == "/api/coverage/alphabot2/fp_validation":
            path = catalog.root / "alphabot2_abc/fp_validation_coverage.json"
            if path.is_file():
                return self.send_json(read(path), body)
            return self.send_error(404, "FP_validation_test-v1 coverage data is unavailable")
        if route == "/api/coverage/square_mh":
            path = catalog.root / "square_mh/coverage.json"
            if path.is_file():
                coverage = read(path)
                manifest = self.server.square_split
                for key, manifest in (("holes", manifest), ("pos", manifest.with_name("square_mh_holes_v2_pos.json")),
                                      ("ori", manifest.with_name("square_mh_holes_v2_ori.json")),
                                      ("grasp", GRASP_SPLIT_MANIFEST)):
                    if not manifest.is_file():
                        continue
                    split = read(manifest)
                    target, source = split["target_ids"], split["source_ids"]
                    if sorted(target + source) == sorted(map(int, coverage["poses"])):
                        coverage[key] = dict(target=target, source=source, folds=split["folds"])
                        if key != "grasp":
                            coverage[key].update(position_gaps_m=split["position_gaps_m"],
                                                 heading_gaps_deg=split["heading_gaps_deg"])
                return self.send_json(coverage, body)
            return self.send_error(404, "Square MH coverage data is unavailable")
        libero_demo = re.fullmatch(r"/(episodes|videos)/libero/([0-9]+)", route)
        if libero_demo:
            kind, demo_id = libero_demo.groups()
            try:
                if kind == "episodes":
                    episode = self.server.libero.episode(demo_id)
                    return self.send_json(episode, body) if episode else self.send_error(404)
                video = self.server.libero.video(demo_id)
                return self.send_file(video, body) if video else self.send_error(404)
            except (OSError, subprocess.SubprocessError) as exc:
                self.log_error("LIBERO source replay failed: %s", exc)
                return self.send_error(503, "LIBERO source replay failed")
        match = re.fullmatch(r"/(episodes|videos|frames)/(square_mh|push_v2|metaworld|metaworld_door_open|alphabot2_abc)/([0-9]+)", route)
        if match:
            kind, env, i = match.groups()
            store_env = "metaworld" if env == "metaworld_door_open" else env
            ep = catalog.episodes.get(store_env, {}).get(i)
            if ep is None:
                return self.send_error(404)
            path = catalog.root / store_env / "videos" / f"demo_{i}.mp4"
            frames_path = catalog.root / store_env / "videos" / f"demo_{i}.frames.json"
            if kind == "episodes":
                if store_env == "metaworld":
                    use_mp4 = path.is_file() or has_ffmpeg()
                    ep = dict(ep, path=catalog.mw_positions[ep["start"]:ep["end"]].tolist(),
                              cached=path.is_file() or frames_path.is_file(),
                              video_mode="mp4" if use_mp4 else "frames")
                    if path.with_suffix(".json").is_file():
                        ep.update(read(path.with_suffix(".json")))
                return self.send_json(ep, body)
            if kind == "frames":
                if store_env != "metaworld":
                    return self.send_error(404)
                if not frames_path.exists():
                    try:
                        catalog.render_frames(i, ep, frames_path)
                    except (OSError, subprocess.SubprocessError, StopIteration) as exc:
                        self.log_error("MetaWorld frame rendering failed for demo %s: %s", i, exc)
                        return self.send_error(503, "Camera reconstruction failed")
                path = frames_path
            elif store_env == "metaworld" and not path.exists():
                try:
                    catalog.render_video(i, ep, path)
                except (OSError, subprocess.SubprocessError, StopIteration) as exc:
                    self.log_error("MetaWorld rendering failed for demo %s: %s", i, exc)
                    return self.send_error(503, "Camera reconstruction failed")
        elif route == "/square-grasp-distribution.png":
            path = GRASP_DISTRIBUTION
        elif route == "/square-grasp-split.json":
            path = GRASP_SPLIT_MANIFEST
        elif (route in ("/", "/index.html", "/style.css", "/multitask.css", "/viewer.js", "/plots.js",
                        "/coverage.js", "/film.js", "/influence-heatmap.js", "/replays.js", "/multitask.js",
                        "/door-open-coverage.js", "/fp-coverage.js", "/behavior-graph.js", "/behavior-graph.css",
                        "/rollout-replays/uniform/index.json")
              or re.fullmatch(r"/rollout-replays/(?:uniform/seed[0-2]-episode[0-9]{3}|seed[0-2]-episode[0-9]{1,2})\.mp4", route)):
            path = WEB / (route.strip("/") or "index.html")
        else:
            return self.send_error(404)
        return self.send_file(path, body)

    def send_file(self, path, body):
        if not path.is_file():
            return self.send_error(404)
        size = path.stat().st_size
        start, end = 0, size - 1
        partial = self.headers.get("Range")
        if partial:
            match = re.fullmatch(r"bytes=(\d*)-(\d*)", partial)
            if match and any(match.groups()):
                a, b = match.groups()
                start = int(a) if a else max(0, size - int(b))
                end = min(int(b), size - 1) if a and b else size - 1
            else:
                start = size
            if start >= size or end < start:
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.end_headers()
                return
        self.send_response(206 if partial else 200)
        self.send_header("Content-Type", mimetypes.guess_type(path)[0] or "application/octet-stream")
        self.send_header("Content-Length", str(end-start+1))
        self.send_header("Accept-Ranges", "bytes")
        if partial:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if body:
            with path.open("rb") as stream:
                stream.seek(start)
                remaining = end-start+1
                while remaining:
                    chunk = stream.read(min(remaining, 65536))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)

    def send_json(self, value, body):
        raw = json.dumps(value, separators=(",", ":"), allow_nan=False).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        if body:
            self.wfile.write(raw)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=DEFAULT_DATA)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--square-split", type=Path, default=DEFAULT_SQUARE_SPLIT)
    parser.add_argument("--server", default="clear-majores",
                        help="SSH host for live reports and multi-task MetaWorld sync (default: clear-majores)")
    parser.add_argument("--holes-server", help="Deprecated alias for --server")
    parser.add_argument("--offline", action="store_true",
                        help="Disable SSH fetching and serve local/cached data only")
    parser.add_argument("--holes-report", type=Path, help="Local copy of the Holes++ report for offline viewing")
    parser.add_argument("--exp-dir", type=Path, default=DEFAULT_MT_EXP_DIR,
                        help="Local cache directory for Multi-Task MetaWorld experiment reports")
    parser.add_argument("--metaworld-data-dir", type=Path, default=DEFAULT_MT_DATA_DIR,
                        help="Local MetaWorld HDF5 prior/seed directory for Multi-Task trajectory/camera replay")
    parser.add_argument("--remote-exp-dir", default=DEFAULT_MT_REMOTE_EXP,
                        help="Remote Multi-Task MetaWorld experiment root on --server")
    parser.add_argument("--behavior-graphs", type=Path, default=DEFAULT_BEHAVIOR_ROOT,
                        help="Local Behavior Graph export directory")
    parser.add_argument("--libero-source", type=Path, default=DEFAULT_LIBERO_SOURCE,
                        help="Local LIBERO-90 HDF5 source demonstrations")
    parser.add_argument("--libero-server", default="clear-naga", help="SSH host for LIBERO rollout exports")
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.-]*", args.libero_server):
        parser.error("--libero-server must be an SSH host or configured alias")
    remote_host = None if args.offline else (args.holes_server or args.server)
    if remote_host and not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.-]*", remote_host):
        parser.error("--server / --holes-server must be an SSH host or configured alias")
    catalog = Catalog(args.data)
    catalog.label_square_gaps(args.square_split)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    server.catalog = catalog
    server.square_split = args.square_split
    server.remote_host = remote_host
    server.multitask = MultiTaskStore(args.exp_dir, args.metaworld_data_dir, remote_host, args.remote_exp_dir)
    server.behavior_graph = BehaviorGraphStore(args.behavior_graphs, BASKETS, server.multitask)
    server.libero = LiberoBookCaddy(args.libero_source, args.behavior_graphs,
                                  None if args.offline else args.libero_server)
    remote_cache = args.data / "remote_cache"
    for key in ("mix", "rankings"):
        local = METAWORLD_MIX_REPORT.with_name(f"reranking_{key}.json")
        cache = remote_cache / f"metaworld_reranking_{key}.json"
        setattr(server, f"metaworld_{key}",
                JsonReport(local, remote_host, f"{METAWORLD_RERANK_ROOT}/{key}.json",
                           cache_path=cache, timeout=30))
    server.metaworld_door_open_mix = JsonReport(
        METAWORLD_DOOR_OPEN_MIX_REPORT, remote_host, f"{METAWORLD_DOOR_OPEN_ROOT}/mix_rollouts.json",
        cache_path=remote_cache / "metaworld_door_open_mix.json", timeout=30,
    )
    server.metaworld_door_open_rankings = JsonReport(
        METAWORLD_DOOR_OPEN_MIX_REPORT.with_name("rankings.json"), remote_host, f"{METAWORLD_DOOR_OPEN_ROOT}/rankings.json",
        cache_path=remote_cache / "metaworld_door_open_rankings.json", timeout=30,
    )
    server.fill_the_hole = JsonReport(
        DEFAULT_FILL_THE_HOLE_REPORT, remote_host, FILL_THE_HOLE_REPORT,
        cache_path=remote_cache / "fill_the_hole_report.json",
    )
    server.holes_reports = {v: JsonReport(
        args.holes_report if v == "both" and args.holes_report else
        args.data / f"square_mh/square_mh_holes_v2_{v}.json", remote_host, HOLES_REPORT.format(variant=v))
        for v in ("both", "pos", "ori")}
    server.rollout_preview = JsonReport(args.data / "square_mh/rollout_preview.json", remote_host,
                                        f"{ORIGINAL_RUN_ROOT}/rollout_preview_live.json")
    server.original_rollouts = JsonReport(args.data / "square_mh/original_rollout_preview.json", remote_host,
                                          f"{ORIGINAL_RUN_ROOT}/original_rollout_preview.json")
    film_root = args.data / "square_mh/film"
    server.film_reports = {"index": JsonReport(film_root / "index.json", remote_host, f"{FILM_ROOT}/index.json")}
    for variant in ("both", "pos", "ori"):
        for seed in ("0", "1", "2"):
            name = f"{variant}/seed{seed}.json"
            server.film_reports[variant, seed] = JsonReport(film_root / name, remote_host, f"{FILM_ROOT}/{name}")
    single_proxy_cache = film_root / "single_proxy"
    server.film_single_proxy = {
        "index": JsonReport(
            SINGLE_PROXY_RESULTS / "index.json", remote_host, f"{FILM_SINGLE_PROXY_ROOT}/index.json",
            cache_path=single_proxy_cache / "index.json",
        )
    }
    for seed in ("0", "1", "2", "all"):
        name = f"both/{'all' if seed == 'all' else 'seed' + seed}.json"
        server.film_single_proxy["both", seed] = JsonReport(
            SINGLE_PROXY_RESULTS / name, remote_host, f"{FILM_SINGLE_PROXY_ROOT}/{name}",
            cache_path=single_proxy_cache / name,
        )
    print(f"DemoScope ready at http://127.0.0.1:{server.server_port} (data={args.data}, server={remote_host or 'offline'})", flush=True)
    server.serve_forever()
