"""Export recorded Square MH nut poses and the experiment's per-seed demo splits."""
import argparse
import sys
from pathlib import Path

import h5py
import numpy as np

from prepare_square import save

CUPID = Path(__file__).resolve().parents[2] / "tuco/third_party/cupid"


def prepare(root, cupid):
    sys.path.insert(0, str(cupid))
    from diffusion_policy.common.sampler import get_dataset_masks

    dataset = root / "data/cupid_data/robomimic/datasets/square/mh/low_dim_abs.hdf5"
    poses = {}
    with h5py.File(dataset) as h5:
        for name, demo in h5["data"].items():
            track = demo["obs/object"][:, :7]
            indices = np.linspace(0, len(track) - 1, min(24, len(track)), dtype=int)
            sample = track[indices]
            quat = sample[:, 3:7]
            if not np.isfinite(sample).all() or not np.allclose(np.linalg.norm(quat, axis=1), 1):
                raise ValueError(f"Invalid nut pose in {name}")
            # Robosuite stores world-frame nut position followed by an XYZW quaternion.
            x, y, z, w = quat.T
            yaw = np.degrees(np.arctan2(2 * (w*z + x*y), 1 - 2 * (y*y + z*z)))
            yaw = (yaw + 180) % 360 - 180
            poses[name[5:]] = np.column_stack((sample[:, :2], yaw)).round(6).tolist()

    splits = {}
    for ranking in sorted(root.glob("runs/single_sim/square_mh/seed*/select/tuco_select_full/selection.npz")):
        seed = int(ranking.parents[2].name[4:])
        anchor, validation, candidate = get_dataset_masks(
            dataset, len(poses), val_ratio=0.04, train_ratio=0.16, uniform_quality=True, seed=seed
        )
        source = np.flatnonzero(candidate)
        with np.load(ranking, allow_pickle=False) as saved:
            np.testing.assert_array_equal(source, np.sort(saved["candidate_ids"]))
        splits[str(seed)] = dict(target=np.flatnonzero(anchor).tolist(),
                                 validation=np.flatnonzero(validation).tolist(), source=source.tolist())
    if not splits:
        raise ValueError("No Square MH ranking files found for verifying splits")
    save(root / "coverage.json", dict(poses=poses, splits=splits))
    print(f"Prepared nut poses for {len(poses)} episodes and checked {len(splits)} seed splits")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path, help="Square MH cache directory")
    parser.add_argument("--cupid", type=Path, default=CUPID)
    args = parser.parse_args()
    prepare(args.root, args.cupid)
