# DemoScope

Run the inspector from this directory with Python 3 and NumPy.

```bash
python viewer.py
```

Open [the local viewer](http://127.0.0.1:8765). The server reads the prepared cache from `~/Code/datasets/demo_inspector`. Use `--data PATH` or `--port NUMBER` to change either setting. Viewing works offline.

Choose an environment, method, run and budget. Click a ranked demonstration or filter the list by ID and dataset label. Click an influence histogram bar to see its score range and up to 25 matching demos in the saved ranking order. Use **Show more** to reveal another 25, or **Clear range** to return to the list. The histogram uses 32 equally spaced bins on a signed logarithmic score axis. A dashed line marks zero when the scores span both signs. Hover or focus a bar for its count and original score range. Counts follow the active budget, source task, label and ID filters. Drag the trajectory to orbit, choose an orthographic plane, or click the position trace to seek. The camera plays at 10 fps. The cursor and step buttons use the dataset control rate, so adjacent control steps can share a camera frame. **Run details** identifies the source ranking, loss definition, dataset and base policy.

| Environment | Methods and runs | Selection | Replay |
| --- | --- | --- | --- |
| RoboMimic Square MH | TUCO and DataMIL `base_demos_v2`, seeds 0–4 | Top 24, top 60, all 240 candidates per seed | 300 shared episodes, 20 Hz recorded EE positions, agent-view video |
| MuJoCo Toy Push | TUCO `push_v2`, shared selection | Saved top 45 and top 112 selections | 112 unique selected episodes, 50 Hz EE positions, top-view video |
| MetaWorld | DataMIL pick-place-wall target, 50 scoring rounds | Saved top 825 or all 8,245 source episodes across 50 tasks | Recorded 80 Hz hand trajectory and an on-demand 10 fps camera reconstruction |

## Data Distribution Coverage Check

Choose a Square MH seed to compare the recorded square nut world XY coordinates and yaw. **All data** shows all 300 demos for that seed, with 48 target anchors in red, 240 source candidates in blue, and 12 held-out validation demos in gray. **Selected method · Top K** uses the saved TUCO or DataMIL ranking for the chosen seed and plots those source demos in blue alongside the same target anchors.

**All data (holes++)** shows the next-round split, with 48 better target demos and all 252 remaining demos as source. Both plots shade the excluded initial-pose bands. The split is fixed across seeds and loaded from the sibling TUCO checkout. Use `--square-split PATH` to supply the same manifest from another location.

The initial-pose view uses one point per demo. Across-episode sampling uses up to 24 evenly spaced frames per demo. The heading histogram uses 15-degree bins and weights each demo equally within its group. Run `scripts/prepare_square_coverage.py` with the CUPID Python environment and the local `square_mh` cache directory to regenerate the pose and split data.

## Reading the measurements

TUCO rows follow the saved selection order. Influence utility is the dot product of the candidate's rollout influence profile and signed rollout returns. The greedy selection also considers feasibility and coverage. DataMIL rows follow the saved ranking by mean metagradient over 50 rounds, with more negative scores indicating a larger estimated reduction in target loss.

**All seeds · mean influence** averages raw scores for each Square demo over the seeds that scored it, before applying the budget. The contributing seed count appears below the score. This derived ranking orders TUCO by descending mean utility and DataMIL by ascending mean metagradient. The individual seed views retain their saved selection orders. Toy Push has a single shared score set across its budgets.

Square labels come from the HDF5 operator masks. Sample loss is an offline estimate from each seed's shared EMA base diffusion policy. The calculation averages denoising MSE over up to 32 evenly spaced training windows per candidate, with a reproducible noise and diffusion timestep draw per window. Both methods show the same measured loss for the same seed and demo.

Toy Push uses each episode's recorded source group as its label. Loss is the base EMA MLP's normalized action MSE over every control step. Replays use the saved episode seed, physics, visual parameters and executed actions. The preparation script checks the reconstructed EE positions against the source Zarr before encoding each video.

## Data preparation

The cache contains the processed Square HDF5, original ranking files, Toy Push Zarr and checkpoint, measured losses, trajectory JSON and MP4s, and the MetaWorld prior HDF5 files. The web server only serves viewer assets, indexed episode data and videos.

- `scripts/prepare_square.py` exports EE positions and labels, measures CPU inference losses using the DataMIL and CUPID environments, and renders missing videos with the sibling DataMIL replay utility. Its defaults match the source paths on `clear-majores`. Run the `episodes`, `loss` and `videos` tasks with a separate output directory using the CUPID Python environment and the DataMIL and CUPID repositories on `PYTHONPATH`. The original 288 MP4s come from DataMIL's seed-0 viewer. The remaining 12 use the same renderer.
- `scripts/prepare_push.py ROOT` consumes the downloaded Toy Push run directory. It uses the sibling TUCO checkout, MuJoCo, Zarr, PyTorch and ffmpeg. On this workstation the preparation command uses `MUJOCO_GL=osmesa` and `~/miniconda/envs/omnireset_release/bin/python`.

MetaWorld preparation uses the saved DataMIL report and the matching prior HDF5 files. `scripts/prepare_metaworld.py` checks the sorted source identities and packs recorded positions. `scripts/score_metaworld.py` verifies the report against the 50 score arrays and measures mean per-episode action negative log likelihood using the target-only seed-0 policy and up to 32 sampled transitions. Each episode's metagradient averages the rounds that scored it, following DataMIL's nonzero-entry convention.

MetaWorld HDF5 episodes contain observations and actions. The local server reconstructs each camera clip from its first observation and logged actions on first access, then caches it. The camera can diverge, particularly for segments beginning mid-episode. **Run details** shows the maximum EE position error against the recording. The local renderer uses the pinned MetaWorld package in the dataset cache, ffmpeg and the CUPID Python environment at `~/miniconda/envs/cupid`. Set `DEMOSCOPE_CUPID_ENV` to use an equivalent environment elsewhere.

## Base Policy Rollout

Open **Base Policy Rollout** to compare green successes and orange failures from the Square MH Holes++ base policies. Each seed uses the same 120 initial poses, balanced across the native world-Y and yaw ranges. The heading chart counts episodes, and the table reports failure rates by gap and outside both gaps. The influence inspector adds a **Gap** column for Square MH and lists new rankings as they finish.

Launch with `python viewer.py --holes-server clear-majores` for the live experiment or with `--holes-report PATH` for a saved report. DemoScope refreshes the live report while it is open.
