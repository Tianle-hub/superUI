"""Run with the server's CUPID environment. Export measured replay data for Square MH."""
import argparse
import hashlib
import json
from pathlib import Path

import h5py
import numpy as np


def save(path, data):
    temp = path.with_suffix(".part")
    temp.write_text(json.dumps(data, separators=(",", ":"), allow_nan=False))
    temp.replace(path)


def trajectories(dataset, output):
    with h5py.File(dataset, "r") as h5:
        labels = {}
        for label in ("better", "okay", "worse"):
            for op in (1, 2):
                for name in h5["mask"][f"{label}_operator_{op}"]:
                    labels[name.decode()] = (label, op)
        episodes = {}
        for name, group in h5["data"].items():
            path = group["obs/robot0_eef_pos"][:]
            assert len(path) == len(group["states"]) and path.shape[1] == 3
            label, operator = labels[name]
            episodes[name[5:]] = dict(path=path.astype(float).round(6).tolist(),
                                      quality=label, operator=operator)
        save(output / "episodes.json", episodes)


def losses(dataset, runs, output):
    import torch
    from datamil.metagradients_torch.data import SeedData
    from datamil.metagradients_torch.metagrad import Diffusion, load_base, make_policy

    torch.set_num_threads(2)
    device = torch.device("cpu")
    for seed in range(5):
        prep = runs / f"seed{seed}/preparation"
        checkpoint = prep / "base_policy/checkpoints/latest.ckpt"
        base = load_base(checkpoint)
        policy = make_policy(base["cfg"], "base", base, seed, device).eval()
        data = SeedData(str(dataset), seed, device)
        data.validate(policy, prep / "inputs_select/CANDIDATE_IDS.npy", dataset)
        diffusion = Diffusion(policy, device)
        values = {}
        with torch.no_grad():
            for episode in data.candidate_ids:
                indices = torch.where(data.all.demo == int(episode))[0]
                # Deterministic spread across the demonstration, including its endpoints.
                indices = indices[np.linspace(0, len(indices)-1, min(32, len(indices)), dtype=int)]
                obs, action = data.all.nobs[indices], data.all.naction[indices]
                rng = torch.Generator().manual_seed(100000 + int(episode))
                noise, t = diffusion.draw(len(indices), action.shape[1:], rng)
                values[str(episode)] = float(diffusion.loss(None, obs, action, noise, t).mean())
        save(output / f"loss_seed{seed}.json", dict(values=values,
             checkpoint_sha256=hashlib.sha256(checkpoint.read_bytes()).hexdigest(),
             metric="Base EMA diffusion denoising MSE, up to 32 evenly spaced windows, one fixed noise draw per window"))
        print(f"Evaluated seed {seed}", flush=True)


def missing_videos(dataset, videos, output):
    from scripts.robomimic.build_demo_viewer import render_chunk
    with h5py.File(dataset, "r") as h5:
        missing = [int(k[5:]) for k in h5["data"] if not (videos / f"{k}.mp4").is_file()]
    for sub in ("videos", "sheets"):
        (output / sub).mkdir(exist_ok=True)
    if missing:
        render_chunk((str(dataset), missing, str(output), 256, "agentview"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("task", choices=("episodes", "loss", "videos"))
    parser.add_argument("output", type=Path)
    parser.add_argument("--dataset", type=Path, default=Path.home() / "Code/tuco/third_party/cupid/data/robomimic/datasets/square/mh/low_dim_abs.hdf5")
    parser.add_argument("--runs", type=Path, default=Path("/nas/pollux/tianle/runs/single_sim/square_mh"))
    parser.add_argument("--videos", type=Path, default=Path("/var/tmp/tianle/tmp/repr_seed0/viewer/videos"))
    args = parser.parse_args()
    args.output.mkdir(exist_ok=True, parents=True)
    if args.task == "episodes":
        trajectories(args.dataset, args.output)
    elif args.task == "loss":
        losses(args.dataset, args.runs, args.output)
    else:
        missing_videos(args.dataset, args.videos, args.output)
