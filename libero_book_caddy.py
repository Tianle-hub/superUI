"""Serve book-caddy source demonstrations and Octo evaluation artifacts."""

import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
from tempfile import NamedTemporaryFile
from threading import Lock

from multitask_viewer import atomic_write_bytes


REPOSITORY = Path(__file__).resolve().parent.parent / "datamil"
RESULTS = REPOSITORY / "results/demoscope/libero/book-caddy"
DEFAULT_SOURCE = Path.home() / "Downloads/LIBERO-datasets/libero_90"
REMOTE = "/nas/pollux/tianle/projects/datamil/libero"
CASES = {"datamil_top10", "random10"}


def read(path):
    if path.is_file():
        return json.loads(path.read_text())
    return None


class LiberoBookCaddy:
    def __init__(self, source, graph_root, server):
        self.source = source
        self.graph_root = graph_root
        self.server = server
        self.ids = read(RESULTS / "episodes.json") or {}
        self.ranking = read(RESULTS / "ranking.json")
        self.video_locks = [Lock() for _ in range(8)]
        self.fetch_locks = [Lock() for _ in range(16)]

    def fetch(self, remote, path, *, always=False):
        with self.fetch_locks[hash(path) % len(self.fetch_locks)]:
            if self.server and (always or not path.is_file()):
                try:
                    result = subprocess.run(
                        ["ssh", "-oBatchMode=yes", "-oConnectTimeout=4", "-oStrictHostKeyChecking=yes",
                         self.server, f"cat -- {shlex.quote(remote)}"],
                        capture_output=True, check=True, timeout=15,
                    )
                    if result.stdout:
                        path.parent.mkdir(parents=True, exist_ok=True)
                        atomic_write_bytes(path, result.stdout)
                except (OSError, subprocess.SubprocessError):
                    pass
        return path if path.is_file() else None

    def mix(self):
        baseline = read(RESULTS / "baseline.json")
        random_cache = RESULTS / "random.json"
        self.fetch(f"{REMOTE}/comparisons/random10/eval_results/book-caddy/summary.json", random_cache)
        return {"baseline": baseline, "random": read(random_cache),
                "source_segments": self.ranking["segments"] if self.ranking else None,
                "selected_segments": self.ranking["selectedSegments"] if self.ranking else None}

    def graph(self, case):
        if case not in CASES:
            return None
        path = self.graph_root / "libero/book-caddy" / case / "graph.json"
        return self.fetch(f"{REMOTE}/demoscope/behavior/{case}/graph.json", path, always=True)

    def media(self, case, seed, episode, name):
        if case not in CASES:
            return None
        relative = f"{case}/media/{seed}/{episode}/{name}"
        return self.fetch(f"{REMOTE}/demoscope/behavior/{relative}",
                          self.graph_root / "libero/book-caddy" / relative)

    def episode(self, demo_id):
        import h5py

        entry = self.ids.get(demo_id)
        if entry is None:
            return None
        with h5py.File(self.source / entry["file"], "r") as data:
            demo = data["data"][entry["demo"]]
            return {"path": demo["obs"]["ee_pos"][:].tolist(), "file": entry["file"],
                    "demo": entry["demo"]}

    def video(self, demo_id):
        import h5py

        entry = self.ids.get(demo_id)
        if entry is None:
            return None
        output = RESULTS / "videos" / f"{demo_id}.mp4"
        with self.video_locks[int(demo_id) % len(self.video_locks)]:
            if output.is_file():
                return output
            ffmpeg = shutil.which("ffmpeg")
            if ffmpeg is None:
                bundled = self.graph_root / "python-deps/imageio_ffmpeg/binaries"
                ffmpeg = next((str(path) for path in bundled.glob("ffmpeg-*") if os.access(path, os.X_OK)), None)
            if ffmpeg is None:
                raise FileNotFoundError("ffmpeg is required to encode LIBERO source camera replays.")
            with h5py.File(self.source / entry["file"], "r") as data:
                camera = data["data"][entry["demo"]]["obs"]["agentview_rgb"]
                frames = camera[::2][:, ::-1]
                height, width = frames.shape[1:3]
            output.parent.mkdir(parents=True, exist_ok=True)
            with NamedTemporaryFile(dir=output.parent, suffix=".mp4") as pending:
                subprocess.run(
                    [ffmpeg, "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
                     "-s", f"{width}x{height}", "-r", "10", "-i", "-", "-c:v", "libx264",
                     "-pix_fmt", "yuv420p", "-movflags", "+faststart", pending.name],
                    input=frames.tobytes(), capture_output=True, check=True, timeout=25,
                )
                atomic_write_bytes(output, Path(pending.name).read_bytes())
        return output
