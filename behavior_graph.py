"""DemoScope catalog and replay service for exported behavior graphs."""

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from threading import BoundedSemaphore, Lock


TOKEN = r"[a-z0-9][a-z0-9_-]*"
GRAPH_ROUTE = re.compile(rf"/api/behavior-graph/({TOKEN})/({TOKEN})/({TOKEN})")
MEDIA_ROUTE = re.compile(rf"/behavior-graph-media/({TOKEN})/({TOKEN})/({TOKEN})/([0-9])/([0-9]{{1,3}})/(thumb\.jpg|side\.mp4|top\.mp4)")
MULTITASK_GRAPH_ROUTE = re.compile(rf"/api/behavior-graph/metaworld-multi/({TOKEN})/({TOKEN})/(datamil_k825|random_825)")
MULTITASK_BUILD_ROUTE = re.compile(rf"/api/behavior-graph/metaworld-multi/({TOKEN})/({TOKEN})/build")
MULTITASK_MEDIA_ROUTE = re.compile(
    rf"/behavior-graph-media/metaworld-multi/({TOKEN})/({TOKEN})/(datamil_k825|random_825)/([0-9])/([0-9]{{1,3}})/(thumb\.jpg|side\.mp4|top\.mp4)"
)
MULTITASK_MODELS = [
    {"id": "datamil_k825", "label": "DataMIL K=825 (v2)"},
    {"id": "random_825", "label": "Random"},
]
DATAMIL = Path(__file__).resolve().parent.parent / "datamil"
DEFAULT_ROOT = DATAMIL / "results" / "behavior_graphs"
PICKPLACEWALL = ("metaworld-single", "pick-place-wall")

MODELS = [
    {"id": "random", "label": "Random", "default": "random10"},
    {"id": "datamil", "label": "DataMIL", "default": "datamil_top10"},
    {"id": "tuco", "label": "TUCO", "default": "tuco_all"},
]
CASES = [
    {"id": "random10", "model": "random", "label": "Random"},
    {"id": "datamil_top10", "model": "datamil", "label": "DataMIL · Top 825"},
    {"id": "datamil_top825_exclude_door_open_autonomous", "model": "datamil",
     "label": "DataMIL · Top 825 (exclude door-open autonomous)", "tasks": ["pick-place-wall"]},
    {"id": "datamil_top825_exclude_pick_place_wall", "model": "datamil",
     "label": "DataMIL · Exclude pick-place-wall", "tasks": ["pick-place-wall"]},
    {"id": "datamil_top825_only_pick_place_wall_plus_target", "model": "datamil",
     "label": "DataMIL · Only pick-place-wall + target", "tasks": ["pick-place-wall"]},
    {"id": "datamil_top825_exclude_door_open", "model": "datamil",
     "label": "DataMIL · Exclude door-open", "tasks": ["door-open"]},
    {"id": "datamil_top825_only_door_open_plus_target", "model": "datamil",
     "label": "DataMIL · Only door-open + target", "tasks": ["door-open"]},
    {"id": "tuco_all", "model": "tuco", "label": "TUCO · Top 825 + target (3,960–3,999 updates)"},
    {"id": "tuco_failures_only", "model": "tuco",
     "label": "TUCO · Failure-only ranking + target (3,960–3,999 updates)"},
    {"id": "target_only", "model": None, "label": "Target only"},
]


class BehaviorGraphStore:
    def __init__(self, root, baskets, multitask):
        self.root = root.resolve()
        self.multitask = multitask
        self.baskets = {basket["key"]: frozenset(basket["tasks"]) for basket in baskets}
        self.jobs = {}
        self.jobs_lock = Lock()
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="behavior-graph")
        self.datasets = {
            "metaworld-single": {"label": "MetaWorld · Single-task",
                                 "targets": [{"id": "pick-place-wall", "label": "PickPlaceWall"},
                                             {"id": "door-open", "label": "DoorOpen"}]},
            "libero": {"label": "LIBERO · Octo-small",
                       "targets": [{"id": "book-caddy", "label": "Book-caddy"}],
                       "models": [
                           {"id": "datamil", "label": "DataMIL · Top 10%", "default": "datamil_top10"},
                           {"id": "random", "label": "Random · 10%", "default": "random10"},
                       ]},
            "robomimic": {"label": "RoboMimic",
                         "targets": [{"id": "square-mh", "label": "SquareMH"}]},
            "metaworld-multi": {"label": "MetaWorld · Multi-task",
                              "targets": [{"id": b["key"], "label": b["label"], "tasks": b["tasks"]}
                                          for b in baskets]},
        }
        self.targets = {(dataset, task["id"]) for dataset, row in self.datasets.items() for task in row["targets"]}
        self.locks = [Lock() for _ in range(32)]
        self.render_slots = BoundedSemaphore(2)

    def directory(self, dataset, task, case, basket=None):
        if dataset == "metaworld-multi":
            if task not in self.baskets.get(basket, ()) or case not in {model["id"] for model in MULTITASK_MODELS}:
                return None
            return self.root / dataset / basket / task / case
        if dataset == "libero" and (task != "book-caddy" or case not in ("datamil_top10", "random10")):
            return None
        row = next((item for item in CASES if item["id"] == case), None)
        if (dataset, task) not in self.targets or row is None:
            return None
        if row.get("tasks") and task not in row["tasks"]:
            return None
        return self.root / dataset / task / case

    def catalog(self):
        return {
            "datasets": [{"id": key, **value} for key, value in self.datasets.items()],
            "models": MODELS, "cases": CASES, "multitask_models": MULTITASK_MODELS,
        }

    def multitask_status(self, basket, task, case):
        for resource in (self.multitask.v2_resource, self.multitask.v2_rem10_resource):
            report = resource.load() or {}
            row = report.get("baskets", {}).get(basket)
            if row is not None:
                break
        else:
            return {"state": "unavailable"}
        policy = row["policies"].get(case, {})
        step = policy.get("best_val_step")
        checkpoint = policy.get("checkpoints", {}).get(str(step), {})
        rate = checkpoint.get("per_task_success_rate", {}).get(task)
        if not policy.get("complete") or rate is None:
            return {"state": "unavailable"}
        with self.jobs_lock:
            job = self.jobs.get((basket, task))
            if job is None:
                state = "idle"
            elif job.done():
                state = "failed" if job.exception() else "idle"
            else:
                state = "running" if job.running() else "queued"
        return {"state": state, "checkpoint_step": step, "archived_rate": rate}

    def start_multitask(self, basket, task):
        if task not in self.baskets.get(basket, ()):
            return False
        paths = [self.directory("metaworld-multi", task, row["id"], basket) / "graph.json"
                 for row in MULTITASK_MODELS]
        if all(path.is_file() for path in paths):
            return True
        if any(self.multitask_status(basket, task, row["id"])["state"] == "unavailable" for row in MULTITASK_MODELS):
            return False
        with self.jobs_lock:
            key = (basket, task)
            previous = self.jobs.get(key)
            if previous is None or previous.done():
                self.jobs[key] = self.executor.submit(self.build_multitask, basket, task, paths[0].parents[1])
        return True

    def build_multitask(self, basket, task, path):
        python, env = self.python_environment()
        env.setdefault("XLA_PYTHON_CLIENT_PREALLOCATE", "false")
        env.setdefault("OPENBLAS_NUM_THREADS", "1")
        env.setdefault("OMP_NUM_THREADS", "1")
        command = [python, "-u", "-m", "scripts.build_multitask_behavior_graphs", basket, task,
                   "--experiments", str(self.multitask.exp_dir.resolve()), "--output", str(self.root)]
        if self.multitask.server:
            command.extend(["--server", self.multitask.server, "--remote-exp", self.multitask.remote_exp])
        path.mkdir(parents=True, exist_ok=True)
        with (path / "build.log").open("w") as log:
            subprocess.run(command, cwd=DATAMIL, env=env, stdout=log, stderr=subprocess.STDOUT,
                           check=True, timeout=1800)

    def python_environment(self):
        local = Path.home() / ".local" / "datamil_mw"
        prefix = local / "envs" / "datamil"
        default_python = prefix / "bin" / "python"
        python = os.getenv("DEMOSCOPE_BEHAVIOR_PYTHON", str(default_python if default_python.is_file() else sys.executable))
        env = os.environ.copy()
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        env["PYTHONPATH"] = os.pathsep.join(filter(None, (str(self.root / "python-deps"), env.get("PYTHONPATH"))))
        if Path(python) == default_python:
            mujoco = Path(env.setdefault("MUJOCO_PY_MUJOCO_PATH", str(local / "src" / "mujoco210")))
            env.setdefault("MUJOCO_PY_FORCE_CPU", "1")
            env["LD_LIBRARY_PATH"] = os.pathsep.join(filter(None, (
                str(mujoco / "bin"), str(prefix / "lib"), env.get("LD_LIBRARY_PATH"))))
        return python, env

    def media(self, dataset, task, case, seed, episode, filename, basket=None):
        directory = self.directory(dataset, task, case, basket)
        if directory is None or not (directory / "graph.json").is_file():
            return None
        media = directory / "media" / seed
        path = media / episode / filename
        if path.is_file():
            return path
        trace = directory / "traces" / f"seed_{seed}.npz"
        if (dataset not in ("metaworld-single", "metaworld-multi")
                or filename == "thumb.jpg" or not trace.is_file()):
            return None
        lock = self.locks[hash((dataset, basket, task, case, seed, episode)) % len(self.locks)]
        with lock:
            if not path.is_file():
                report = json.loads((directory / "graph.json").read_text())
                if not any(ep["seed"] == int(seed) and str(ep["episode"]) == episode for ep in report["episodes"]):
                    return None
                python, env = self.python_environment()
                command = [python, str(DATAMIL / "scripts" / "render_pickplacewall_behavior_rollout.py"),
                           str(trace), str(media), "--episode", episode, "--task", task]
                with self.render_slots:
                    subprocess.run(command, env=env, capture_output=True, text=True, check=True, timeout=60)
        return path if path.is_file() else None
