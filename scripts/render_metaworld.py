"""Reconstruct a MetaWorld camera replay from the logged actions and first observation."""
import argparse
import base64
import io
import itertools
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

import h5py
import numpy as np


def find_ffmpeg():
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None


def match_reset(env, first):
    # First fit the saved object/goal positions, then refine the hand and reset vector.
    # Some tasks reject collocated goals in a sampling loop. A frozen vector will
    # never improve on another draw, so fail that trial after repeated requests.
    env._freeze_rand_vec = False
    env.reset()
    baseline = env._last_rand_vec.copy()
    hand = env.hand_init_pos.copy()
    env._freeze_rand_vec = True
    original = env._get_state_rand_vec
    calls = 0

    def bounded_draw():
        nonlocal calls
        calls += 1
        if calls > 8:
            raise ValueError("Task rejected its frozen reset vector")
        return original()

    def reset(vec, hand_pos):
        nonlocal calls
        calls = 0
        env._last_rand_vec = vec.copy()
        env.hand_init_pos = hand_pos.copy()
        return env.reset()

    env._get_state_rand_vec = bounded_draw
    fields = [slice(4, 7), slice(11, 14), slice(36, 39)]
    compare = [0, 1, 2, 4, 5, 6, 11, 12, 13, 36, 37, 38]
    best = (float("inf"), baseline, hand)
    count = len(baseline) // 3
    if count > 0 and len(baseline) == count * 3:
        for fields_used in itertools.permutations(fields, count):
            vector = np.concatenate([first[k] for k in fields_used])
            hand_pos = first[:3].copy()
            for _ in range(4):
                try:
                    obs = reset(vector, hand_pos)
                except ValueError:
                    break
                diff = first - obs
                error = np.linalg.norm(diff[compare])
                if error < best[0]:
                    best = (error, vector.copy(), hand_pos.copy())
                if error < 1e-5:
                    break
                vector += np.concatenate([diff[k] for k in fields_used])
                hand_pos += diff[:3]
    return reset(best[1], best[2])


def render(root, source, task, output, frames_mode=False):
    sys.path.insert(0, str(root / "simulator"))
    from metaworld.envs.mujoco.env_dict import ALL_V2_ENVIRONMENTS
    with h5py.File(root / "prior" / source) as h5:
        obs, actions = h5["observations"][:], h5["actions"][:]
    np.random.seed(0)
    env = ALL_V2_ENVIRONMENTS[task + "-v2"]()
    env._partially_observable = False
    env._set_task_called = True
    # The v2 step computes rewards after advancing physics. Mid-episode resets
    # can invalidate reward-distance margins. Outcomes come from the HDF5.
    env.evaluate_state = lambda observation, action: (0.0, {})
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as directory:
        temp = Path(directory) / ("frames.json" if (frames_mode or output.suffix == ".json") else "replay.mp4")
        try:
            current = match_reset(env, obs[0])
            err = 0.0
            frames = []
            for i, action in enumerate(actions):
                err = max(err, float(np.linalg.norm(current[:3] - obs[i, :3])))
                if i % 8 == 0:
                    rgb = np.asarray(
                        env.render(offscreen=True, camera_name="corner", resolution=(320, 240)),
                        dtype=np.uint8,
                    )
                    frames.append(rgb)
                current = env.step(action)[0]
            if frames_mode or output.suffix == ".json":
                from PIL import Image
                encoded = []
                for rgb in frames:
                    buf = io.BytesIO()
                    Image.fromarray(rgb).save(buf, format="JPEG", quality=82)
                    encoded.append("data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii"))
                payload = {
                    "fps": 10,
                    "stride": 8,
                    "width": 320,
                    "height": 240,
                    "max_ee_error_m": err,
                    "frames": encoded,
                }
                temp.write_text(json.dumps(payload, separators=(",", ":"), allow_nan=False))
                os.replace(temp, output)
            else:
                ffmpeg = find_ffmpeg()
                if not ffmpeg:
                    raise FileNotFoundError(
                        "ffmpeg executable not found (install ffmpeg or `pip install imageio-ffmpeg`)"
                    )
                subprocess.run(
                    [ffmpeg, "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "320x240",
                     "-r", "10", "-i", "-", "-c:v", "libx264", "-threads", "1", "-pix_fmt", "yuv420p",
                     "-movflags", "+faststart", str(temp)],
                    input=b"".join(rgb.tobytes() for rgb in frames),
                    check=True,
                )
                meta = Path(directory) / "metadata.json"
                meta.write_text(json.dumps({"max_ee_error_m": err}, allow_nan=False))
                os.replace(meta, output.with_suffix(".json"))
                os.replace(temp, output)
        finally:
            env.close()


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("root", type=Path)
    p.add_argument("source")
    p.add_argument("task")
    p.add_argument("output", type=Path)
    p.add_argument("--frames", action="store_true", help="Write base64 JPEG frame sequence JSON using Pillow (no ffmpeg)")
    a = p.parse_args()
    render(a.root, a.source, a.task, a.output, frames_mode=a.frames)
