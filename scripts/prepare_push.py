"""Render selected push_v2 episodes from executed actions and score their recorded labels."""
import argparse
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
import torch

TUCO = Path(__file__).resolve().parents[2] / "tuco"
sys.path[:0] = [str(TUCO / "src"), str(TUCO / "experiments/toy_sim2sim")]
from toy_env import Physics, PlanarEnv, Visual
from tuco.sim2sim.data import NormStats, episode_bounds, load_arrays
from tuco.sim2sim.model import load_checkpoint


def render(spec, state, actions, dest):
    env = PlanarEnv("push", Physics(**spec["physics"]), Visual(**spec["visual"]), render_size=256)
    frames = []
    try:
        obs = env.reset(spec["seed"])
        for i, command in enumerate(actions):
            np.testing.assert_allclose(obs[:2], state[i, :2], atol=2e-4)
            if i % 5 == 0:
                frames.append(env.render().tobytes())
            obs = env.step(command)
    finally:
        env.close()
    tmp = dest.with_suffix(".part.mp4")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
                    "-s", "256x256", "-r", "10", "-i", "-", "-c:v", "libx264", "-threads", "1",
                    "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(tmp)],
                   input=b"".join(frames), check=True)
    tmp.replace(dest)


def main(root):
    torch.set_num_threads(2)
    videos = root / "videos"
    videos.mkdir(exist_ok=True)
    labels = json.loads((root / "data/source_labels.json").read_text())["episodes"]
    arrays, ends = load_arrays(str(root / "data/source.zarr"), ["state", "action", "executed_action"])
    starts, _ = episode_bounds(ends)
    model, norm = load_checkpoint(str(root / "base/final.pt"))
    norm = NormStats.from_dict(norm)
    selected = sorted({i for p in (root / "selections").glob("tuco_b*/selected_ids.json")
                       for i in json.loads(p.read_text())})
    assert selected and len(labels) == len(ends)
    episodes = {}
    for i in selected:
        state, action, executed = (arr[starts[i]:ends[i]] for arr in arrays)
        label = labels[i]
        assert len(state) == label["length"] and model.n_obs_steps == 2
        # CUPID-style overlapping two-observation windows with start padding.
        x = norm.norm_state(state)
        pair = np.stack((np.concatenate((x[:1], x[:-1])), x), axis=1)
        with torch.no_grad():
            pred = model(torch.from_numpy(pair))
            loss = (pred - torch.from_numpy(norm.norm_action(action))).square().mean().item()
        xyz = np.column_stack((state[:, :2], np.full(len(state), 0.03))).round(6)
        episodes[str(i)] = dict(quality=label["group"], success=label["success"], path=xyz.tolist(), loss=loss)
        dest = videos / f"demo_{i}.mp4"
        if not dest.exists():
            render(label["spec"], state, executed, dest)
    tmp = root / "episodes.part"
    tmp.write_text(json.dumps(episodes, allow_nan=False, separators=(",", ":")))
    tmp.replace(root / "episodes.json")
    print(f"Prepared {len(episodes)} selected Toy Push episodes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    main(parser.parse_args().root)
