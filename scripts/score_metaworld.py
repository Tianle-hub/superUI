"""Measure reference policy loss on MetaWorld prior episodes and verify saved datamodel scores."""
import argparse
import csv
from pathlib import Path

import flax
import h5py
import jax
import numpy as np

from datamil.models.mw_model_jax import make_mw_model


def main(output, data, results):
    report = results / "report/metaworld_pick-place-wall/trajectories.csv"
    with report.open() as stream:
        rows = list(csv.DictReader(stream))
    files = sorted((data / "prior").rglob("*.h5"))
    assert len(rows) == len(files)
    rounds = sorted((results / "datamodels/metaworld/pick-place-wall_dm").glob("iter_*/datamodels.npy"))
    # The MetaWorld selector uses zero as its unscored sentinel.
    scores = np.stack([np.load(p, mmap_mode="r")[1000000:1000000+len(files)].copy() for p in rounds])
    counts = (scores != 0).sum(axis=0)
    averages = np.divide(scores.sum(axis=0), counts, where=counts>0, out=np.zeros(len(files)))
    np.testing.assert_allclose(averages, [float(r["avg_dm"]) for r in rows], atol=1e-13, rtol=1e-5)
    checkpoint = results / "policy_learning/metaworld/pick-place-wall/target_only/seed_0/params.msgpack"
    model = make_mw_model(seed=0)
    params = flax.serialization.from_bytes(model.params, checkpoint.read_bytes())

    @jax.jit
    def measure(obs, actions):
        return model.per_sample_loss(model.module.apply({"params": params}, obs), actions)

    loss = []
    for i, (row, path) in enumerate(zip(rows, files)):
        assert int(row["idx"]) == i and path == data / "prior" / row["file"]
        with h5py.File(path) as f:
            n = len(f["actions"])
            assert int(row["length"]) == n
            indices = np.linspace(0, n-1, min(n,32), dtype=int)
            obs, actions = f["observations"][:][indices], f["actions"][:][indices]
        # Fixed shape also avoids recompiling for short episodes.
        samples = measure(np.resize(obs,(32,39)), np.resize(actions,(32,4)))
        value = float(np.asarray(samples)[:len(indices)].mean())
        loss.append(value)
    assert np.isfinite(loss).all()
    np.savez_compressed(output, loss=loss, coverage=counts, rounds=len(rounds), mean=averages)
    print(f"Scored {len(files)} episodes, {len(rounds)} rounds, coverage {counts.min()}–{counts.max()}", flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("output", type=Path)
    p.add_argument("--data", type=Path, default=Path("/var/tmp/tianle/data/datamil/metaworld"))
    p.add_argument("--results", type=Path, default=Path("/nas/pollux/tianle/projects/datamil"))
    args = p.parse_args()
    main(args.output, args.data, args.results)
