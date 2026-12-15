"""Multi-Task MetaWorld DemoScope inspector. Start with python multitask_viewer.py."""
import argparse
import hashlib
import json
import mimetypes
import os
import re
import shutil
import subprocess
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import BoundedSemaphore, Lock
from urllib.parse import urlsplit

import numpy as np

try:
    import h5py
except ImportError:
    h5py = None

ROOT = Path(__file__).resolve().parent
WEB = ROOT / "web_multitask"
BASE_WEB = ROOT / "web"
RENDER_SCRIPT = ROOT / "scripts/render_metaworld.py"

DEFAULT_EXP_DIR = Path.home() / "Data/experiments/datamil/multitask_metaworld"
DEFAULT_DATA_DIR = Path.home() / "Data/metaworld"
DEFAULT_REMOTE_EXP = "/nas/pollux/tianle/projects/datamil/multitask_metaworld"

MT50_TASKS = (
    "assembly",
    "basketball",
    "bin-picking",
    "box-close",
    "button-press",
    "button-press-topdown",
    "button-press-topdown-wall",
    "button-press-wall",
    "coffee-button",
    "coffee-pull",
    "coffee-push",
    "dial-turn",
    "disassemble",
    "door-close",
    "door-lock",
    "door-open",
    "door-unlock",
    "drawer-close",
    "drawer-open",
    "faucet-close",
    "faucet-open",
    "hammer",
    "hand-insert",
    "handle-press",
    "handle-press-side",
    "handle-pull",
    "handle-pull-side",
    "lever-pull",
    "peg-insert-side",
    "peg-unplug-side",
    "pick-out-of-hole",
    "pick-place",
    "pick-place-wall",
    "plate-slide",
    "plate-slide-back",
    "plate-slide-back-side",
    "plate-slide-side",
    "push",
    "push-back",
    "push-wall",
    "reach",
    "reach-wall",
    "shelf-place",
    "soccer",
    "stick-pull",
    "stick-push",
    "sweep",
    "sweep-into",
    "window-close",
    "window-open",
)

BASKETS = [
    {
        "key": "s1_small",
        "label": "S1 Small",
        "group": "similar",
        "groupLabel": "Similar",
        "size": "small",
        "sizeLabel": "Small (3)",
        "family": "Grasp, Lift & Place",
        "tasks": ["pick-place", "pick-place-wall", "shelf-place"],
    },
    {
        "key": "s1_medium",
        "label": "S1 Medium",
        "group": "similar",
        "groupLabel": "Similar",
        "size": "medium",
        "sizeLabel": "Medium (6)",
        "family": "Grasp, Lift & Place",
        "tasks": [
            "pick-place",
            "pick-place-wall",
            "shelf-place",
            "bin-picking",
            "pick-out-of-hole",
            "box-close",
        ],
    },
    {
        "key": "s1_large",
        "label": "S1 Large",
        "group": "similar",
        "groupLabel": "Similar",
        "size": "large",
        "sizeLabel": "Large (12)",
        "family": "Grasp, Lift & Place",
        "tasks": [
            "pick-place",
            "pick-place-wall",
            "shelf-place",
            "bin-picking",
            "pick-out-of-hole",
            "box-close",
            "basketball",
            "assembly",
            "disassemble",
            "peg-insert-side",
            "hand-insert",
            "coffee-pull",
        ],
    },
    {
        "key": "s2_small",
        "label": "S2 Small",
        "group": "similar",
        "groupLabel": "Similar",
        "size": "small",
        "sizeLabel": "Small (3)",
        "family": "Articulated Open/Close",
        "tasks": ["door-open", "door-close", "drawer-open"],
    },
    {
        "key": "s2_medium",
        "label": "S2 Medium",
        "group": "similar",
        "groupLabel": "Similar",
        "size": "medium",
        "sizeLabel": "Medium (6)",
        "family": "Articulated Open/Close",
        "tasks": [
            "door-open",
            "door-close",
            "drawer-open",
            "drawer-close",
            "window-open",
            "window-close",
        ],
    },
    {
        "key": "s2_large",
        "label": "S2 Large",
        "group": "similar",
        "groupLabel": "Similar",
        "size": "large",
        "sizeLabel": "Large (12)",
        "family": "Articulated Open/Close",
        "tasks": [
            "door-open",
            "door-close",
            "drawer-open",
            "drawer-close",
            "window-open",
            "window-close",
            "door-lock",
            "door-unlock",
            "faucet-open",
            "faucet-close",
            "handle-pull",
            "handle-press",
        ],
    },
    {
        "key": "s3_small",
        "label": "S3 Small",
        "group": "similar",
        "groupLabel": "Similar",
        "size": "small",
        "sizeLabel": "Small (3)",
        "family": "Planar Push, Slide & Sweep",
        "tasks": ["push", "push-wall", "push-back"],
    },
    {
        "key": "s3_medium",
        "label": "S3 Medium",
        "group": "similar",
        "groupLabel": "Similar",
        "size": "medium",
        "sizeLabel": "Medium (6)",
        "family": "Planar Push, Slide & Sweep",
        "tasks": [
            "push",
            "push-wall",
            "push-back",
            "plate-slide",
            "plate-slide-side",
            "sweep",
        ],
    },
    {
        "key": "s3_large",
        "label": "S3 Large",
        "group": "similar",
        "groupLabel": "Similar",
        "size": "large",
        "sizeLabel": "Large (12)",
        "family": "Planar Push, Slide & Sweep",
        "tasks": [
            "push",
            "push-wall",
            "push-back",
            "plate-slide",
            "plate-slide-side",
            "sweep",
            "plate-slide-back",
            "plate-slide-back-side",
            "sweep-into",
            "soccer",
            "coffee-push",
            "stick-push",
        ],
    },
    {
        "key": "d1_small",
        "label": "D1 Small",
        "group": "dissimilar",
        "groupLabel": "Dissimilar",
        "size": "small",
        "sizeLabel": "Small (3)",
        "family": "Broadly Diverse (D1)",
        "tasks": ["pick-place-wall", "door-open", "button-press-topdown"],
    },
    {
        "key": "d1_medium",
        "label": "D1 Medium",
        "group": "dissimilar",
        "groupLabel": "Dissimilar",
        "size": "medium",
        "sizeLabel": "Medium (6)",
        "family": "Broadly Diverse (D1)",
        "tasks": [
            "pick-place-wall",
            "door-open",
            "button-press-topdown",
            "peg-insert-side",
            "sweep-into",
            "faucet-open",
        ],
    },
    {
        "key": "d1_large",
        "label": "D1 Large",
        "group": "dissimilar",
        "groupLabel": "Dissimilar",
        "size": "large",
        "sizeLabel": "Large (12)",
        "family": "Broadly Diverse (D1)",
        "tasks": [
            "pick-place-wall",
            "door-open",
            "button-press-topdown",
            "peg-insert-side",
            "sweep-into",
            "faucet-open",
            "drawer-close",
            "hammer",
            "dial-turn",
            "basketball",
            "window-open",
            "lever-pull",
        ],
    },
    {
        "key": "d2_small",
        "label": "D2 Small",
        "group": "dissimilar",
        "groupLabel": "Dissimilar",
        "size": "small",
        "sizeLabel": "Small (3)",
        "family": "Harder / Non-Saturating (D2)",
        "tasks": ["pick-place-wall", "peg-insert-side", "hammer"],
    },
    {
        "key": "d2_medium",
        "label": "D2 Medium",
        "group": "dissimilar",
        "groupLabel": "Dissimilar",
        "size": "medium",
        "sizeLabel": "Medium (6)",
        "family": "Harder / Non-Saturating (D2)",
        "tasks": [
            "pick-place-wall",
            "peg-insert-side",
            "hammer",
            "door-open",
            "soccer",
            "lever-pull",
        ],
    },
    {
        "key": "d2_large",
        "label": "D2 Large",
        "group": "dissimilar",
        "groupLabel": "Dissimilar",
        "size": "large",
        "sizeLabel": "Large (12)",
        "family": "Harder / Non-Saturating (D2)",
        "tasks": [
            "pick-place-wall",
            "peg-insert-side",
            "hammer",
            "door-open",
            "soccer",
            "lever-pull",
            "assembly",
            "dial-turn",
            "stick-pull",
            "coffee-push",
            "window-open",
            "handle-press-side",
        ],
    },
    {
        "key": "mt10",
        "label": "MT10",
        "group": "dissimilar",
        "groupLabel": "Literature",
        "size": "mt10",
        "sizeLabel": "MT10 (10)",
        "family": "Standard MetaWorld MT10",
        "tasks": [
            "reach",
            "push",
            "pick-place",
            "door-open",
            "drawer-open",
            "drawer-close",
            "button-press-topdown",
            "peg-insert-side",
            "window-open",
            "window-close",
        ],
    },
]
PRIMARY_6 = {"s1_small", "s2_medium", "s3_large", "d1_small", "d1_medium", "d1_large"}
BASKET_BY_KEY = {b["key"]: b for b in BASKETS}
BUDGETS = [412, 825, 1238, 1650]


def has_ffmpeg() -> bool:
    if shutil.which("ffmpeg"):
        return True
    try:
        import imageio_ffmpeg
        return bool(imageio_ffmpeg.get_ffmpeg_exe())
    except Exception:
        return False


def read_json(path: Path):
    return json.loads(path.read_text())


def atomic_write_bytes(path: Path, raw: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_bytes(raw)
    os.replace(tmp, path)


def summarize_checkpoints(ckpt_map: dict):
    """Normalize a checkpoint dictionary and compute peak & val-MSE-selected summaries."""
    if not ckpt_map:
        return None
    normalized = {}
    for step_key, entry in sorted(ckpt_map.items(), key=lambda kv: int(kv[0])):
        normalized[str(int(step_key))] = {
            "step": int(step_key),
            "mean_success_rate": float(entry["mean_success_rate"]),
            "mean_validation_loss": (
                float(entry["mean_validation_loss"])
                if entry.get("mean_validation_loss") is not None
                else None
            ),
            "per_task_success_rate": {
                task: float(val) for task, val in entry.get("per_task_success_rate", {}).items()
            },
        }
    items = list(normalized.values())
    peak = max(items, key=lambda item: (item["mean_success_rate"], -item["step"]))
    with_val = [item for item in items if item["mean_validation_loss"] is not None]
    val_selected = (
        min(with_val, key=lambda item: (item["mean_validation_loss"], item["step"]))
        if with_val
        else peak
    )
    return {
        "steps": [item["step"] for item in items],
        "checkpoints": normalized,
        "peak": peak,
        "val_selected": val_selected,
    }


class CachedJson:
    """Loads a JSON artifact locally, optionally syncing and caching from an SSH host."""

    def __init__(self, local: Path, host: str | None, remote_path: str | None, timeout: int = 20):
        self.local = local
        self.host = host
        self.remote_path = remote_path
        self.timeout = timeout
        self.lock = Lock()
        self.cached_data = None
        self.cached_mtime = None
        self.next_retry = 0.0
        self.last_error = None
        self.source = "missing"

    def load(self, force_refresh: bool = False):
        with self.lock:
            if force_refresh and self.host and self.remote_path:
                self._fetch_remote()
            if self.local.is_file():
                mtime = self.local.stat().st_mtime
                if self.cached_data is None or self.cached_mtime != mtime:
                    try:
                        self.cached_data = read_json(self.local)
                        self.cached_mtime = mtime
                        self.source = f"local:{self.local}"
                        self.last_error = None
                    except (OSError, ValueError) as exc:
                        self.last_error = str(exc)
                elif force_refresh and self.last_error:
                    # Remote does not host a local-only artifact (e.g., verify_target_quality_v1); keep local copy cleanly.
                    self.last_error = None
            elif not force_refresh and self.host and self.remote_path and time.monotonic() >= self.next_retry:
                self._fetch_remote()
            return self.cached_data

    def _fetch_remote(self):
        self.next_retry = time.monotonic() + 30.0
        try:
            raw = subprocess.check_output(
                [
                    "ssh",
                    "-oBatchMode=yes",
                    "-oConnectTimeout=5",
                    "-oStrictHostKeyChecking=yes",
                    self.host,
                    "cat",
                    self.remote_path,
                ],
                stderr=subprocess.PIPE,
                timeout=self.timeout,
            )
            parsed = json.loads(raw)
            atomic_write_bytes(self.local, raw)
            self.cached_data = parsed
            self.cached_mtime = self.local.stat().st_mtime
            self.source = f"synced:{self.host}:{self.remote_path}"
            self.last_error = None
        except (OSError, ValueError, subprocess.SubprocessError) as exc:
            self.last_error = str(exc)


class MultiTaskStore:
    def __init__(self, exp_dir: Path, data_dir: Path, server: str | None, remote_exp: str):
        self.exp_dir = exp_dir
        self.data_dir = data_dir
        self.server = server
        self.remote_exp = remote_exp.rstrip("/")
        self.video_cache_dir = exp_dir / "ui_videos"
        self.render_slots = BoundedSemaphore(2)
        self.render_locks = [Lock() for _ in range(32)]

        self.splits_resource = CachedJson(
            exp_dir / "splits_v1/splits.json",
            server,
            f"{self.remote_exp}/splits_v1/splits.json",
        )
        self.verify_resource = CachedJson(
            exp_dir / "verify_target_quality_v1/summary.json",
            server,
            f"{self.remote_exp}/verify_target_quality_v1/summary.json",
        )
        self.verify_rem10_resource = CachedJson(
            exp_dir / "verify_remaining10_v1/summary.json",
            server,
            f"{self.remote_exp}/verify_remaining10_v1/summary.json",
        )
        self.v1_resource = CachedJson(
            exp_dir / "datamil_baseline_v1/report.json",
            server,
            f"{self.remote_exp}/datamil_baseline_v1/report.json",
        )
        self.v2_resource = CachedJson(
            exp_dir / "datamil_v2_traj_uniform_a10/report.json",
            server,
            f"{self.remote_exp}/datamil_v2_traj_uniform_a10/report.json",
        )
        self.v2_rem10_resource = CachedJson(
            exp_dir / "datamil_v2_remaining10/report.json",
            server,
            f"{self.remote_exp}/datamil_v2_remaining10/report.json",
        )
        self.rankings_v1 = {
            b["key"]: CachedJson(
                exp_dir / (
                    f"datamil_baseline_v1/datamil/{b['key']}/seed_0/ranking.json"
                    if b["key"] in PRIMARY_6
                    else f"datamil_v2_remaining10/datamil/{b['key']}/seed_0/ranking.json"
                ),
                server,
                (
                    f"{self.remote_exp}/datamil_baseline_v1/datamil/{b['key']}/seed_0/ranking.json"
                    if b["key"] in PRIMARY_6
                    else f"{self.remote_exp}/datamil_v2_remaining10/datamil/{b['key']}/seed_0/ranking.json"
                ),
                timeout=30,
            )
            for b in BASKETS
        }
        # Optional future per-proxy-task ranking path (automatically preferred when present).
        self.rankings_per_proxy = {
            b["key"]: CachedJson(
                exp_dir / f"datamil_per_proxy_v1/datamil/{b['key']}/seed_0/ranking.json",
                server,
                f"{self.remote_exp}/datamil_per_proxy_v1/datamil/{b['key']}/seed_0/ranking.json",
                timeout=45,
            )
            for b in BASKETS
        }
        self._cohort_cache = {}
        self._cohort_lock = Lock()
        self._door_open_cache = None
        self._door_open_lock = Lock()

    def build_candidate_cohort(self, basket: str):
        """Reconstruct deterministic candidate table matching mw_multitask_datamil.build_basket_cohort."""
        with self._cohort_lock:
            if basket in self._cohort_cache:
                return self._cohort_cache[basket]
            splits_data = self.splits_resource.load()
            if not splits_data:
                return None
            target_tasks = BASKET_BY_KEY[basket]["tasks"]
            target_set = set(target_tasks)
            tasks_info = splits_data["tasks"]

            candidates = []
            for task in MT50_TASKS:
                info = tasks_info[task]
                is_target = task in target_set
                if is_target:
                    source_demos = list(info["train_demos"])
                else:
                    source_demos = sorted(list(info["datamil_seed_demos"]) + list(info["train_demos"]))
                for rel in source_demos:
                    candidates.append([task, "demonstration", is_target, rel])
                for rel in info["train_autonomous"]:
                    candidates.append([task, "autonomous", is_target, rel])
            self._cohort_cache[basket] = candidates
            return candidates

    def overview(self, force_refresh: bool = False):
        if force_refresh:
            self.splits_resource.load(force_refresh=True)
        verify = self.verify_resource.load(force_refresh=force_refresh)
        verify_rem10 = self.verify_rem10_resource.load(force_refresh=force_refresh)
        v1 = self.v1_resource.load(force_refresh=force_refresh)
        v2 = self.v2_resource.load(force_refresh=force_refresh)
        v2_rem10 = self.v2_rem10_resource.load(force_refresh=force_refresh)

        verify_map = {}
        for src_verify in (verify, verify_rem10):
            if not src_verify:
                continue
            for run in src_verify.get("runs", []):
                bkey = run.get("basket")
                variant = run.get("variant")
                if bkey and variant:
                    verify_map.setdefault(bkey, {})[variant] = summarize_checkpoints(
                        run.get("checkpoints", {})
                    )

        base_rollouts = {}
        mix_rollouts = {}
        for basket in BASKETS:
            bkey = basket["key"]
            v_runs = verify_map.get(bkey, {})
            v1_b = (v1 or {}).get("baskets", {}).get(bkey, {})
            v2_b = (v2 or {}).get("baskets", {}).get(bkey, {}) or (v2_rem10 or {}).get("baskets", {}).get(bkey, {})
            v1_pols = v1_b.get("policies", {})
            v2_pols = v2_b.get("policies", {})

            tgt5 = summarize_checkpoints(v1_pols.get("target_only_5", {}).get("checkpoints", {}))
            if tgt5 is None:
                tgt5 = summarize_checkpoints(v2_pols.get("target_only_5", {}).get("checkpoints", {}))

            base_rollouts[bkey] = {
                "demos_only": v_runs.get("demos_only"),
                "demos_plus_auto": v_runs.get("demos_plus_auto"),
                "cotrain_demos_only": v_runs.get("cotrain_demos_only"),
                "cotrain_demos_plus_auto": v_runs.get("cotrain_demos_plus_auto"),
                "target_only_5": tgt5,
            }

            def pack_datamil_suite(pol_dict, dm_dict):
                out = {
                    "target_only_5": tgt5,
                    "random_825": summarize_checkpoints(
                        pol_dict.get("random_825", {}).get("checkpoints", {})
                    ),
                    "budgets": {},
                    "budget_diagnostics": (dm_dict or {}).get("budget_diagnostics", {}),
                }
                for k in BUDGETS:
                    out["budgets"][str(k)] = summarize_checkpoints(
                        pol_dict.get(f"datamil_k{k}", {}).get("checkpoints", {})
                    )
                return out

            mix_rollouts[bkey] = {
                "target_only_5": tgt5,
                "all_data_mixed": v_runs.get("cotrain_demos_plus_auto"),
                "all_data_clean": v_runs.get("cotrain_demos_only"),
                "v1": pack_datamil_suite(v1_pols, v1_b.get("datamil")),
                "v2": pack_datamil_suite(v2_pols, v2_b.get("datamil") or v1_b.get("datamil")),
            }

        verify_sources = [s for s in (self.verify_resource.source, self.verify_rem10_resource.source) if s != "missing"]
        v2_sources = [s for s in (self.v2_resource.source, self.v2_rem10_resource.source) if s != "missing"]
        v2_updated = max(
            [t for t in ((v2 or {}).get("updated_at"), (v2_rem10 or {}).get("updated_at")) if t],
            default=None,
        )

        return {
            "baskets": BASKETS,
            "budgets": BUDGETS,
            "mt50_tasks": list(MT50_TASKS),
            "server": self.server,
            "sources": {
                "verify_2x2": {
                    "available": verify is not None or verify_rem10 is not None,
                    "primary6_available": verify is not None,
                    "remaining10_available": verify_rem10 is not None,
                    "source": " + ".join(verify_sources) if verify_sources else "missing",
                    "error": self.verify_resource.last_error or self.verify_rem10_resource.last_error,
                },
                "datamil_v1": {
                    "available": v1 is not None,
                    "source": self.v1_resource.source,
                    "updated_at": (v1 or {}).get("updated_at"),
                    "source_sampling": (v1 or {}).get("source_sampling", "transition_uniform"),
                    "anchor_fraction": (v1 or {}).get("policy_anchor_batch_fraction", 0.25),
                    "error": self.v1_resource.last_error,
                },
                "datamil_v2": {
                    "available": v2 is not None or v2_rem10 is not None,
                    "primary6_available": v2 is not None,
                    "remaining10_available": v2_rem10 is not None,
                    "source": " + ".join(v2_sources) if v2_sources else "missing",
                    "updated_at": v2_updated,
                    "source_sampling": (v2 or v2_rem10 or {}).get("source_sampling", "trajectory_uniform"),
                    "anchor_fraction": (v2 or v2_rem10 or {}).get("policy_anchor_batch_fraction", 0.10),
                    "error": self.v2_resource.last_error or self.v2_rem10_resource.last_error,
                },
                "metaworld_data_local": (self.data_dir / "prior").is_dir(),
                "h5py_available": h5py is not None,
            },
            "base_rollouts": base_rollouts,
            "mix_rollouts": mix_rollouts,
        }

    def load_ranking(self, basket: str, force_refresh: bool = False):
        if basket not in BASKET_BY_KEY:
            return None
        # Prefer per-proxy ranking if available locally (or on server when present).
        pp = self.rankings_per_proxy[basket].load(force_refresh=force_refresh)
        if pp and pp.get("per_proxy_task_scores"):
            ranking = pp
            source = self.rankings_per_proxy[basket].source
        else:
            ranking = self.rankings_v1[basket].load(force_refresh=force_refresh)
            source = self.rankings_v1[basket].source
        if not ranking:
            return {
                "available": False,
                "basket": basket,
                "error": self.rankings_v1[basket].last_error
                or "Stage-1 ranking.json is unavailable. Start with --server clear-majores or sync datamil_baseline_v1.",
            }
        candidates = self.build_candidate_cohort(basket)
        if not candidates or len(candidates) != int(ranking["n_candidates"]):
            return {
                "available": False,
                "basket": basket,
                "error": (
                    f"splits_v1/splits.json candidate count mismatch for {basket} "
                    f"({len(candidates) if candidates else 0} vs {ranking['n_candidates']})."
                ),
            }

        target_tasks = BASKET_BY_KEY[basket]["tasks"]
        per_proxy = {}
        raw_pp = ranking.get("per_proxy_task_scores") or {}
        raw_pp_ids = ranking.get("per_proxy_task_ranked_ids") or {}
        for task in target_tasks:
            if task in raw_pp and len(raw_pp[task]) == len(candidates):
                scores_t = raw_pp[task]
                if task in raw_pp_ids and len(raw_pp_ids[task]) == len(candidates):
                    order_t = raw_pp_ids[task]
                else:
                    order_t = np.lexsort((np.arange(len(scores_t)), np.asarray(scores_t, dtype=np.float64))).tolist()
                per_proxy[task] = {
                    "ranked_ids": order_t,
                    "scores": scores_t,
                }

        return {
            "available": True,
            "basket": basket,
            "target_tasks": target_tasks,
            "rounds": ranking.get("rounds", 50),
            "seed": ranking.get("seed", 0),
            "n_candidates": len(candidates),
            "budgets": BUDGETS,
            "budget_diagnostics": ranking.get("budget_diagnostics", {}),
            "source": source,
            "overall": {
                "ranked_ids": ranking["ranked_ids"],
                "scores": ranking["mean_scores"],
            },
            "per_proxy_task": per_proxy,
            "proxy_tasks_available": list(per_proxy.keys()),
            "candidates": candidates,
            "per_proxy_command": (
                f"python -u -m datamil.metagradients.mw_multitask_datamil "
                f"--splits-dir $EXP_DIR/multitask_metaworld/splits_v1 "
                f"--basket {basket} "
                f"--out $EXP_DIR/multitask_metaworld/datamil_per_proxy_v1/datamil/{basket}/seed_0 "
                f"--save-per-proxy-task"
            ),
        }

    def episode_detail(self, basket: str, cand_id: int):
        candidates = self.build_candidate_cohort(basket)
        if not candidates or cand_id < 0 or cand_id >= len(candidates):
            return None
        task, quality, is_target, rel = candidates[cand_id]
        h5_path = self.data_dir / rel
        if not h5_path.is_file():
            return {"error": f"Trajectory HDF5 not found locally: {h5_path}", "status": 404}
        if h5py is None:
            return {"error": "h5py is required to inspect trajectories (run with ~/.local/datamil_mw/envs/datamil/bin/python).", "status": 503}
        with h5py.File(h5_path, "r") as ep:
            pos = ep["observations"][:, :3].astype(np.float64)
            success = bool(np.any(ep["infos/success"][:])) if "infos/success" in ep else None
        video_path = self.video_path_for(rel)
        frames_path = self.frames_path_for(rel)
        use_mp4 = video_path.is_file() or has_ffmpeg()
        payload = {
            "id": cand_id,
            "basket": basket,
            "task": task,
            "quality": quality,
            "is_target_task": is_target,
            "file": rel,
            "steps": int(len(pos)),
            "success": success,
            "path": np.round(pos, 5).tolist(),
            "cached": video_path.is_file() or frames_path.is_file(),
            "video_mode": "mp4" if use_mp4 else "frames",
        }
        meta_path = video_path.with_suffix(".json")
        if meta_path.is_file():
            try:
                payload.update(read_json(meta_path))
            except (OSError, ValueError):
                pass
        return payload

    def video_path_for(self, rel: str) -> Path:
        digest = hashlib.sha1(rel.encode()).hexdigest()[:12]
        safe_name = re.sub(r"[^A-Za-z0-9_.-]+", "_", Path(rel).stem)
        return self.video_cache_dir / f"{safe_name}_{digest}.mp4"

    def frames_path_for(self, rel: str) -> Path:
        digest = hashlib.sha1(rel.encode()).hexdigest()[:12]
        safe_name = re.sub(r"[^A-Za-z0-9_.-]+", "_", Path(rel).stem)
        return self.video_cache_dir / f"{safe_name}_{digest}.frames.json"

    def _render_env(self):
        env_override = os.environ.get("DEMOSCOPE_CUPID_ENV")
        if env_override:
            prefix = Path(env_override)
        else:
            prefix = next(
                (
                    p
                    for p in (
                        Path.home() / ".local/datamil_mw/envs/datamil",
                        Path.home() / "miniconda/envs/cupid",
                    )
                    if p.is_dir()
                ),
                Path.home() / ".local/datamil_mw/envs/datamil",
            )
        mujoco_candidates = [
            *(
                [Path(os.environ["MUJOCO_PY_MUJOCO_PATH"])]
                if os.environ.get("MUJOCO_PY_MUJOCO_PATH")
                else []
            ),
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
        env = dict(
            os.environ,
            PATH=":".join(path_parts),
            MUJOCO_PY_MUJOCO_PATH=str(mujoco),
            MUJOCO_PY_FORCE_CPU="1",
            LD_LIBRARY_PATH=":".join(ld_parts),
        )
        if (prefix / "include").is_dir():
            env["CPATH"] = str(prefix / "include") + (":" + os.environ["CPATH"] if os.environ.get("CPATH") else "")
        if (prefix / "lib").is_dir():
            env["LIBRARY_PATH"] = str(prefix / "lib") + (":" + os.environ["LIBRARY_PATH"] if os.environ.get("LIBRARY_PATH") else "")
        return prefix, env

    def _run_render_rel(self, rel: str, task: str, frames_mode: bool):
        out_path = self.frames_path_for(rel) if frames_mode else self.video_path_for(rel)
        source_rel = rel[6:] if rel.startswith("prior/") else rel
        lock = self.render_locks[int(hashlib.sha1(rel.encode()).hexdigest()[:8], 16) % len(self.render_locks)]
        with lock:
            if out_path.is_file():
                return out_path
            with self.render_slots:
                prefix, env = self._render_env()
                cmd = [prefix / "bin/python", RENDER_SCRIPT, self.data_dir, source_rel, task, out_path]
                if frames_mode:
                    cmd.append("--frames")
                proc = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=90)
                if proc.returncode != 0:
                    err_tail = (proc.stderr or proc.stdout or f"exit {proc.returncode}").strip().splitlines()
                    raise RuntimeError(err_tail[-1] if err_tail else f"render exited {proc.returncode}")
        return out_path

    def _run_render(self, basket: str, cand_id: int, frames_mode: bool):
        candidates = self.build_candidate_cohort(basket)
        if not candidates or cand_id < 0 or cand_id >= len(candidates):
            return None
        task, _quality, _is_target, rel = candidates[cand_id]
        return self._run_render_rel(rel, task, frames_mode)

    def render_video(self, basket: str, cand_id: int):
        return self._run_render(basket, cand_id, frames_mode=False)

    def render_frames(self, basket: str, cand_id: int):
        return self._run_render(basket, cand_id, frames_mode=True)

    # ==================== DOOR-OPEN COVERAGE DIAGNOSTICS ====================
    def _build_door_open_coverage(self):
        if h5py is None:
            return {"available": False, "error": "h5py is required to inspect MetaWorld HDF5 trajectories."}
        splits = self.splits_resource.load()
        if not splits or "door-open" not in splits.get("tasks", {}):
            return {"available": False, "error": "splits_v1/splits.json is missing door-open metadata."}
        info = splits["tasks"]["door-open"]
        seed_set = set(info.get("datamil_seed_demos", []))
        demo_rels = sorted(seed_set | set(info.get("train_demos", [])))
        auto_rels = list(info.get("train_autonomous", []))

        band_lo, band_hi = 0.20, 0.42

        # Collect Stage-1 rankings across the 9 baskets where door-open is a target task.
        door_baskets = [b["key"] for b in BASKETS if "door-open" in b["tasks"]]
        rel_rank_by_basket = {}  # rel -> {bkey: 1-based rank}
        basket_ranked_rels = {}  # bkey -> list of (rel, quality)
        for bkey in door_baskets:
            rk = self.load_ranking(bkey)
            if not rk or not rk.get("available"):
                continue
            cands = rk["candidates"]
            ranked_ids = rk["overall"]["ranked_ids"]
            b_list = []
            for rank_idx, cid in enumerate(ranked_ids):
                task, qual, _is_tgt, rel = cands[cid]
                if task == "door-open":
                    rel_rank_by_basket.setdefault(rel, {})[bkey] = rank_idx + 1
                    b_list.append((rank_idx + 1, rel, qual))
            basket_ranked_rels[bkey] = b_list

        entries = []
        raw_items = [
            *[(rel, "demonstration", rel in seed_set) for rel in demo_rels],
            *[(rel, "autonomous", False) for rel in auto_rels],
        ]
        for rel, quality, is_seed in raw_items:
            h5_path = self.data_dir / rel
            if not h5_path.is_file():
                continue
            with h5py.File(h5_path, "r") as ep:
                obs = ep["observations"][:]
                act = ep["actions"][:]
                succ = bool(np.any(ep["infos/success"][:])) if "infos/success" in ep else False
            steps = int(len(obs))
            obj0 = obs[0, 4:7].astype(np.float64)
            disp = np.linalg.norm(obs[:, 4:7].astype(np.float64) - obj0, axis=1)
            max_disp = float(disp.max()) if steps else 0.0
            final_disp = float(disp[-1]) if steps else 0.0
            in_band = (disp >= band_lo) & (disp <= band_hi)
            steps_in_band = int(in_band.sum())
            frac_in_band = float(in_band.mean()) if steps else 0.0
            ddisp = np.diff(disp, prepend=disp[0])
            ddisp_band = float(ddisp[in_band].mean()) if steps_in_band else 0.0
            act_norm_band = float(np.linalg.norm(act[in_band, :3].astype(np.float64), axis=1).mean()) if steps_in_band else 0.0

            if quality == "demonstration":
                group = "clean_demo"
            elif succ:
                group = "auto_success"
            elif steps < 300:
                group = "short_fail"
            elif max_disp >= band_lo:
                group = "near_miss"
            else:
                group = "long_zero"

            # Downsample displacement curve to <= 65 points for fast multi-trajectory overlay.
            if steps <= 65:
                idxs = np.arange(steps, dtype=int)
            else:
                idxs = np.unique(np.round(np.linspace(0, steps - 1, 65)).astype(int))
            disp_curve = [[int(i), round(float(disp[i]), 4)] for i in idxs]

            ranks_map = rel_rank_by_basket.get(rel, {})
            top412 = [bk for bk, r in ranks_map.items() if r <= 412]
            top825 = [bk for bk, r in ranks_map.items() if r <= 825]
            top1650 = [bk for bk, r in ranks_map.items() if r <= 1650]
            med_rank = int(round(float(np.median(list(ranks_map.values()))))) if ranks_map else None

            entries.append({
                "file": rel,
                "name": Path(rel).name,
                "quality": quality,
                "is_target_seed": is_seed,
                "group": group,
                "steps": steps,
                "success": succ,
                "max_disp": round(max_disp, 4),
                "final_disp": round(final_disp, 4),
                "steps_in_band": steps_in_band,
                "frac_in_band": round(frac_in_band, 4),
                "ddisp_in_band": round(ddisp_band, 6),
                "act_norm_band": round(act_norm_band, 4),
                "disp_curve": disp_curve,
                "baskets_top412": top412,
                "baskets_top825": top825,
                "baskets_top1650": top1650,
                "median_rank_9": med_rank,
            })

        # Deterministic ordering within groups (most illustrative trajectories first).
        group_order = {"near_miss": 0, "long_zero": 1, "short_fail": 2, "clean_demo": 3, "auto_success": 4}
        entries.sort(key=lambda e: (
            group_order[e["group"]],
            -e["frac_in_band"] if e["group"] == "near_miss" else 0,
            -e["max_disp"] if e["group"] in ("near_miss", "long_zero", "auto_success") else 0,
            0 if e["is_target_seed"] else 1,
            e["steps"] if e["group"] == "clean_demo" else 0,
            e["name"],
        ))
        for idx, item in enumerate(entries):
            item["id"] = idx
        by_rel = {item["file"]: item for item in entries}

        # Group-level summary statistics.
        demo_items = [e for e in entries if e["group"] == "clean_demo"]
        demo_mean_len = float(np.mean([e["steps"] for e in demo_items])) if demo_items else 89.6
        demo_mean_frac = float(np.mean([e["frac_in_band"] for e in demo_items])) if demo_items else 0.174
        group_meta = [
            (
                "clean_demo",
                "Clean Demos (Good Samples)",
                "demonstration",
                "#17694d",
                "Expert demonstrations (70 source + 5 target anchors). Pull smoothly from 0 -> 0.495 m in ~82–90 steps without pausing.",
            ),
            (
                "near_miss",
                "Auto · Near-Miss Stalls (485 steps)",
                "autonomous",
                "#be303c",
                "Lethal poison cluster (door-open-v2_18_* + 12_2_0). Right initial pull prefix fools Stage 1, then freezes for 330–437 steps inside [0.20, 0.42] m.",
            ),
            (
                "long_zero",
                "Auto · Long Zero-Move (485 steps)",
                "autonomous",
                "#de7e26",
                "Full-horizon 485-step autonomous failures that barely budge the door (< 0.20 m, mean 0.045 m). Mostly rejected by Stage 1.",
            ),
            (
                "short_fail",
                "Auto · Short Failures (15 steps)",
                "autonomous",
                "#5b6f8c",
                "Immediate 15-step failures with 0.000 m displacement. Harmless in v1 (0.17x demo steps), but amplified 6.0x per step by v2 trajectory_uniform.",
            ),
            (
                "auto_success",
                "Auto · Slow Successes (485 steps)",
                "autonomous",
                "#2d7d9a",
                "Only 3 of 80 autonomous rollouts succeed (3.8%), taking the full 485 steps to slowly open the door to ~0.60 m.",
            ),
        ]
        groups_summary = []
        for gkey, label, kind, color, desc in group_meta:
            items = [e for e in entries if e["group"] == gkey]
            if not items:
                continue
            mean_len = float(np.mean([e["steps"] for e in items]))
            med_len = float(np.median([e["steps"] for e in items]))
            mean_frac = float(np.mean([e["frac_in_band"] for e in items]))
            max_frac = float(np.max([e["frac_in_band"] for e in items]))
            v1_rel = mean_len / demo_mean_len
            v2_rel = 1.0
            v2_vs_v1 = v2_rel / max(1e-9, v1_rel)
            groups_summary.append({
                "key": gkey,
                "label": label,
                "kind": kind,
                "color": color,
                "description": desc,
                "count": len(items),
                "success_rate": round(float(np.mean([1.0 if e["success"] else 0.0 for e in items])), 4),
                "mean_len": round(mean_len, 1),
                "med_len": round(med_len, 1),
                "mean_max_disp": round(float(np.mean([e["max_disp"] for e in items])), 4),
                "mean_steps_in_band": round(float(np.mean([e["steps_in_band"] for e in items])), 1),
                "mean_frac_in_band": round(mean_frac, 4),
                "max_frac_in_band": round(max_frac, 4),
                "mean_ddisp_band": round(float(np.mean([e["ddisp_in_band"] for e in items])), 6),
                "v1_rel_weight": round(v1_rel, 2),
                "v2_rel_weight": round(v2_rel, 2),
                "v2_vs_v1_mult": round(v2_vs_v1, 2),
                "bottleneck_density_vs_demo": round(mean_frac / max(1e-9, demo_mean_frac), 2),
            })

        # Compute live 9-basket door-open breakdown & v1 vs v2 diagnostics from overview.
        ov = self.overview(force_refresh=False)
        basket_rows = []
        corr_cells = []
        for bkey in door_baskets:
            bmeta = BASKET_BY_KEY[bkey]
            mv2 = ov["mix_rollouts"][bkey]["v2"]
            mv1 = ov["mix_rollouts"][bkey]["v1"]
            other_tasks = [t for t in bmeta["tasks"] if t != "door-open"]
            ranked_do = basket_ranked_rels.get(bkey, [])

            def task_sr(suite_obj, tname):
                if not suite_obj or not suite_obj.get("peak"):
                    return None
                return suite_obj["peak"]["per_task_success_rate"].get(tname)

            def other_sr(suite_obj):
                if not suite_obj or not suite_obj.get("peak"):
                    return None
                vals = [suite_obj["peak"]["per_task_success_rate"].get(t) for t in other_tasks]
                vals = [v for v in vals if v is not None]
                return float(np.mean(vals)) if vals else None

            budgets_detail = {}
            for k in BUDGETS:
                ks = str(k)
                nm = lz = sf = cd = as_ = 0
                for rank_1, rel, _q in ranked_do:
                    if rank_1 > k:
                        break
                    item = by_rel.get(rel)
                    if not item:
                        continue
                    g = item["group"]
                    if g == "near_miss":
                        nm += 1
                    elif g == "long_zero":
                        lz += 1
                    elif g == "short_fail":
                        sf += 1
                    elif g == "clean_demo":
                        cd += 1
                    elif g == "auto_success":
                        as_ += 1
                v2_sr = task_sr(mv2["budgets"].get(ks), "door-open")
                v1_sr = task_sr(mv1["budgets"].get(ks), "door-open")
                budgets_detail[ks] = {
                    "v2_door_sr": v2_sr,
                    "v1_door_sr": v1_sr,
                    "v2_other_sr": other_sr(mv2["budgets"].get(ks)),
                    "clean_demo": cd,
                    "near_miss": nm,
                    "long_zero": lz,
                    "short_fail": sf,
                    "auto_success": as_,
                }
                if v2_sr is not None:
                    corr_cells.append((nm, nm + lz, sf, v2_sr))

            basket_rows.append({
                "basket": bkey,
                "label": bmeta["label"],
                "n_tasks": len(bmeta["tasks"]),
                "has_v1": bool(mv1["budgets"].get("825")),
                "tgt5_door_sr": task_sr(mv2.get("target_only_5"), "door-open"),
                "rnd825_door_sr": task_sr(mv2.get("random_825"), "door-open"),
                "v1_rnd825_door_sr": task_sr(mv1.get("random_825"), "door-open"),
                "budgets": budgets_detail,
            })

        corr_stats = {}
        if corr_cells:
            arr_nm = np.array([c[0] for c in corr_cells], dtype=float)
            arr_lf = np.array([c[1] for c in corr_cells], dtype=float)
            arr_sf = np.array([c[2] for c in corr_cells], dtype=float)
            arr_sr = np.array([c[3] for c in corr_cells], dtype=float)
            def bucket(cond):
                vals = [c[3] for c in corr_cells if cond(c)]
                return {
                    "n": len(vals),
                    "mean_sr": round(float(np.mean(vals)), 4) if vals else None,
                    "min_sr": round(float(min(vals)), 4) if vals else None,
                    "max_sr": round(float(max(vals)), 4) if vals else None,
                }
            corr_stats = {
                "n_cells": len(corr_cells),
                "r_near_miss": round(float(np.corrcoef(arr_nm, arr_sr)[0, 1]), 3),
                "r_all_long_fail": round(float(np.corrcoef(arr_lf, arr_sr)[0, 1]), 3),
                "r_short_fail": round(float(np.corrcoef(arr_sf, arr_sr)[0, 1]), 3),
                "buckets": {
                    "zero_long_fail": bucket(lambda c: c[1] == 0),
                    "zero_nm_one_lz": bucket(lambda c: c[0] == 0 and c[1] >= 1),
                    "one_two_near_miss": bucket(lambda c: 1 <= c[0] <= 2),
                    "three_five_near_miss": bucket(lambda c: 3 <= c[0] <= 5),
                    "six_plus_near_miss": bucket(lambda c: c[0] >= 6),
                },
            }

        # Specific v1 vs v2 case studies showing BOTH upper-tail rescue and lower-tail / anchor regressions.
        def get_sr(bkey, ver, budget_str, task_name=None):
            suite = ov["mix_rollouts"][bkey][ver]
            ckpt_sum = suite["budgets"].get(budget_str)
            if not ckpt_sum or not ckpt_sum.get("peak"):
                return None
            if task_name:
                return ckpt_sum["peak"]["per_task_success_rate"].get(task_name)
            return ckpt_sum["peak"]["mean_success_rate"]

        v1_vs_v2_cases = [
            {
                "case": "s2_medium · door-open (K=412)",
                "effect": "helped",
                "v1_sr": get_sr("s2_medium", "v1", "412", "door-open"),
                "v2_sr": get_sr("s2_medium", "v2", "412", "door-open"),
                "mechanism": "Trajectory-uniform cut the 2 long near-miss files' transition share from 15.9% -> 7.9%, rescuing door-open (+52 pts), though bottleneck concentration still capped it at 58%.",
            },
            {
                "case": "d1_large · door-open (K=1650)",
                "effect": "worse",
                "v1_sr": get_sr("d1_large", "v1", "1650", "door-open"),
                "v2_sr": get_sr("d1_large", "v2", "1650", "door-open"),
                "mechanism": "6 near-miss files remain in Top-1650 while clean anchor fraction was cut 2.5x (0.25 -> 0.10, only 0.8% per batch for door-open in a 12-task basket).",
            },
            {
                "case": "d1_small · door-open (K=1238)",
                "effect": "worse",
                "v1_sr": get_sr("d1_small", "v1", "1238", "door-open"),
                "v2_sr": get_sr("d1_small", "v2", "1238", "door-open"),
                "mechanism": "22 short 15-step failures were amplified 6x per step + anchor cut 2.5x alongside 2 near-miss and 6 long-zero trajectories.",
            },
            {
                "case": "s2_medium · door-close (K=825)",
                "effect": "worse",
                "v1_sr": get_sr("s2_medium", "v1", "825", "door-close"),
                "v2_sr": get_sr("s2_medium", "v2", "825", "door-close"),
                "mechanism": "Classic lower-tail side effect: 13 short <=50-step autonomous failures were boosted to equal weight with clean demos while anchor share fell 4.2% -> 1.7%.",
            },
            {
                "case": "s1_small · Basket mean (K=825)",
                "effect": "worse",
                "v1_sr": get_sr("s1_small", "v1", "825"),
                "v2_sr": get_sr("s1_small", "v2", "825"),
                "mechanism": "9 short 15-step pick-place-wall failures jumped 5.9x in sampling share (2.0% -> 11.7%) under pure 1/K trajectory-uniform weighting.",
            },
            {
                "case": "s1_small · Basket mean (K=1650)",
                "effect": "helped",
                "v1_sr": get_sr("s1_small", "v1", "1650"),
                "v2_sr": get_sr("s1_small", "v2", "1650"),
                "mechanism": "At large budget K=1650, capping 485-step autonomous trajectories prevented them from eating 75–85% of training steps (+24.0 pts).",
            },
        ]

        return {
            "available": True,
            "task": "door-open",
            "band_m": [band_lo, band_hi],
            "demo_mean_len": round(demo_mean_len, 1),
            "demo_mean_disp_m": round(float(np.mean([e["max_disp"] for e in demo_items])), 4) if demo_items else 0.495,
            "total_trajectories": len(entries),
            "groups": groups_summary,
            "trajectories": entries,
            "baskets": basket_rows,
            "correlation": corr_stats,
            "v1_vs_v2_cases": v1_vs_v2_cases,
        }

    def door_open_coverage(self, force_refresh: bool = False):
        with self._door_open_lock:
            if force_refresh or self._door_open_cache is None:
                self._door_open_cache = self._build_door_open_coverage()
            return self._door_open_cache

    def door_open_episode_detail(self, ep_id: int):
        cov = self.door_open_coverage()
        if not cov.get("available"):
            return {"error": cov.get("error", "door-open coverage unavailable"), "status": 503}
        trajs = cov["trajectories"]
        if ep_id < 0 or ep_id >= len(trajs):
            return None
        meta = trajs[ep_id]
        rel = meta["file"]
        h5_path = self.data_dir / rel
        if not h5_path.is_file():
            return {"error": f"Trajectory HDF5 not found locally: {h5_path}", "status": 404}
        with h5py.File(h5_path, "r") as ep:
            obs = ep["observations"][:]
            pos = obs[:, :3].astype(np.float64)
            obj0 = obs[0, 4:7].astype(np.float64)
            disp = np.linalg.norm(obs[:, 4:7].astype(np.float64) - obj0, axis=1)
        video_path = self.video_path_for(rel)
        frames_path = self.frames_path_for(rel)
        use_mp4 = video_path.is_file() or has_ffmpeg()
        payload = {
            **{k: v for k, v in meta.items() if k != "disp_curve"},
            "task": "door-open",
            "path": np.round(pos, 5).tolist(),
            "disp": np.round(disp, 4).tolist(),
            "cached": video_path.is_file() or frames_path.is_file(),
            "video_mode": "mp4" if use_mp4 else "frames",
        }
        meta_path = video_path.with_suffix(".json")
        if meta_path.is_file():
            try:
                payload.update(read_json(meta_path))
            except (OSError, ValueError):
                pass
        return payload

    def render_door_open_video(self, ep_id: int):
        cov = self.door_open_coverage()
        trajs = cov.get("trajectories", []) if cov.get("available") else []
        if ep_id < 0 or ep_id >= len(trajs):
            return None
        return self._run_render_rel(trajs[ep_id]["file"], "door-open", frames_mode=False)

    def render_door_open_frames(self, ep_id: int):
        cov = self.door_open_coverage()
        trajs = cov.get("trajectories", []) if cov.get("available") else []
        if ep_id < 0 or ep_id >= len(trajs):
            return None
        return self._run_render_rel(trajs[ep_id]["file"], "door-open", frames_mode=True)


class Handler(BaseHTTPRequestHandler):
    def do_HEAD(self):
        self.serve(False)

    def do_GET(self):
        try:
            self.serve(True)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def serve(self, body: bool):
        route = urlsplit(self.path).path
        store: MultiTaskStore = self.server.store

        if route == "/api/overview":
            return self.send_json(store.overview(), body)
        if route == "/api/refresh":
            return self.send_json(store.overview(force_refresh=True), body)

        m_inf = re.fullmatch(r"/api/influence/([a-z0-9_]+)", route)
        if m_inf:
            payload = store.load_ranking(m_inf.group(1))
            if payload is None:
                return self.send_error(404, "Unknown basket")
            return self.send_json(payload, body)

        m_inf_ref = re.fullmatch(r"/api/influence/([a-z0-9_]+)/refresh", route)
        if m_inf_ref:
            payload = store.load_ranking(m_inf_ref.group(1), force_refresh=True)
            if payload is None:
                return self.send_error(404, "Unknown basket")
            return self.send_json(payload, body)

        m_ep = re.fullmatch(r"/api/episode/([a-z0-9_]+)/([0-9]+)", route)
        if m_ep:
            detail = store.episode_detail(m_ep.group(1), int(m_ep.group(2)))
            if detail is None:
                return self.send_error(404, "Episode not found")
            if "error" in detail:
                return self.send_error(detail.get("status", 500), detail["error"])
            return self.send_json(detail, body)

        m_vid = re.fullmatch(r"/api/video/([a-z0-9_]+)/([0-9]+)", route)
        if m_vid:
            try:
                path = store.render_video(m_vid.group(1), int(m_vid.group(2)))
            except (OSError, RuntimeError, subprocess.SubprocessError, StopIteration) as exc:
                self.log_error("MetaWorld video render failed: %s", exc)
                return self.send_error(503, f"Camera reconstruction failed: {exc}")
            if path is None or not path.is_file():
                return self.send_error(404)
            return self.send_file(path, body)

        m_frm = re.fullmatch(r"/api/frames/([a-z0-9_]+)/([0-9]+)", route)
        if m_frm:
            try:
                path = store.render_frames(m_frm.group(1), int(m_frm.group(2)))
            except (OSError, RuntimeError, subprocess.SubprocessError, StopIteration) as exc:
                self.log_error("MetaWorld frame render failed: %s", exc)
                return self.send_error(503, f"Camera reconstruction failed: {exc}")
            if path is None or not path.is_file():
                return self.send_error(404)
            return self.send_file(path, body)

        if route in ("/", "/index.html", "/style.css", "/app.js"):
            path = WEB / (route.strip("/") or "index.html")
        elif route == "/base-style.css":
            path = BASE_WEB / "style.css"
        elif route == "/plots.js":
            path = BASE_WEB / "plots.js"
        else:
            return self.send_error(404)

        if not path.is_file():
            return self.send_error(404)
        return self.send_file(path, body)

    def send_file(self, path: Path, body: bool):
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
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Accept-Ranges", "bytes")
        if partial:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if body:
            with path.open("rb") as stream:
                stream.seek(start)
                remaining = end - start + 1
                while remaining:
                    chunk = stream.read(min(remaining, 65536))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)

    def send_json(self, value, body: bool):
        raw = json.dumps(value, separators=(",", ":"), allow_nan=False).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        if body:
            self.wfile.write(raw)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8766)
    parser.add_argument("--exp-dir", type=Path, default=DEFAULT_EXP_DIR)
    parser.add_argument("--data-dir", type=Path, default=DEFAULT_DATA_DIR)
    parser.add_argument(
        "--server",
        default="clear-majores",
        help="SSH host to fetch & locally cache DataMIL reports/rankings (default: clear-majores)",
    )
    parser.add_argument(
        "--offline",
        action="store_true",
        help="Disable SSH fetching and read local cached JSON files only",
    )
    parser.add_argument("--remote-exp-dir", default=DEFAULT_REMOTE_EXP)
    args = parser.parse_args()
    host = None if args.offline else args.server
    if host and not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.-]*", host):
        parser.error("--server must be an SSH host or configured alias")
    store = MultiTaskStore(args.exp_dir, args.data_dir, host, args.remote_exp_dir)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    server.store = store
    print(f"DemoScope Multi-Task ready at http://127.0.0.1:{server.server_port}", flush=True)
    server.serve_forever()
