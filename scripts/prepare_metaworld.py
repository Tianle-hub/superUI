"""Pack recorded MetaWorld end-effector positions in the report's verified episode order."""
import argparse
import csv
from pathlib import Path

import h5py
import numpy as np


def prepare(root):
    with (root / "trajectories.csv").open() as stream:
        rows = list(csv.DictReader(stream))
    files = sorted((root / "prior").rglob("*.h5"))
    if len(files) != len(rows):
        raise ValueError("Downloaded prior and report have different episode counts")
    paths = []
    for i, (file, row) in enumerate(zip(files, rows)):
        assert i == int(row["idx"]) and file == root / "prior" / row["file"]
        with h5py.File(file) as f:
            pos = f["observations"][:, :3].astype(np.float32)
            assert len(pos) == int(row["length"]) and np.isfinite(pos).all()
            assert bool(np.any(f["infos/success"][:])) == bool(int(row["success"]))
        paths.append(pos)
    tmp = root / "positions.part.npy"
    np.save(tmp, np.concatenate(paths))
    tmp.replace(root / "positions.npy")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("root", type=Path)
    prepare(p.parse_args().root)
