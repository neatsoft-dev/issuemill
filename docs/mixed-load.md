# Choose the agents' CPU settings

How much agent work each CPU setting finishes, what the desktop feels meanwhile, and which setting
to use. Measured on 22 and 24 December 2026 on one workstation with 16 threads and 91 GiB of memory.

**You need** a Linux host with systemd, cgroup v2, Docker, rootless Podman, KDE Plasma,
`sudo -n` and a dotfiles checkout for `heavy.sh`, but only to measure again.

## Use this setting

**A CPU weight of 50, no CPU quota, four Deno workers per test command and five heavy slots.** With
six agents the desktop answered faster than under the ten-CPU quota in both runs. The agents
finished as many changes per hour as under the quota with three slots. On a busy host the quota with
five slots finished more, 337 an hour against 295, though the two ranges overlap.

Once someone saves CPU budgets, the dispatcher sets the slice's quota itself and undoes a quota set
by hand within seconds ([Shared CPU budget](engine-runs.md#shared-cpu-budget)): then leave the quota
to it and set only the weight.

1. On a host with the dotfiles `desktop-activity.timer`, stop it first. While the desktop is
   unlocked it puts the quota back every five seconds:

   ```sh
   systemctl --user disable --now desktop-activity.timer
   ```

2. Give the agents' slice a low weight and no quota:

   ```sh
   systemctl --user set-property app-issuemill.slice CPUWeight=50 CPUQuota= CPUQuotaPeriodSec=100ms
   ```

3. Check it. This prints `CPUWeight=50` and `CPUQuotaPerSecUSec=infinity`:

   ```sh
   systemctl --user show app-issuemill.slice -p CPUWeight -p CPUQuotaPerSecUSec
   ```

Four workers is already the default: each run inherits `DENO_JOBS=4`. `heavy.sh --slots` in
dotfiles prints today's slot count, and `HEAVY_SLOTS=5` in the runs' environment sets five.

This setting is recommended, not applied. No batch ran with the desktop unlocked, so try it for a
day of normal use first.

### Roll back

```sh
systemctl --user set-property app-issuemill.slice CPUWeight=200 CPUQuota=1000% CPUQuotaPeriodSec=20ms
systemctl --user enable --now desktop-activity.timer
```

Both take effect at once and stop no running agent.

## What was compared

Each simulated agent does one change: a parallel Deno test, a lint with a cold type check, a Deno
test in Docker and a Postgres load in Podman. A change is green when all four pass. Every setting
ran three times with three agents and three times with six, in a different order each time.

| Setting           | Quota   | Weight | Deno workers | Heavy slots |
| ----------------- | ------- | ------ | ------------ | ----------- |
| `open`            | none    | 100    | default      | 5           |
| `unlocked`        | 10 CPUs | 200    | 4            | 3           |
| `unlocked-5slots` | 10 CPUs | 200    | 4            | 5           |
| `locked`          | none    | 200    | 4            | 5           |
| `low-weight`      | none    | 50     | 4            | 5           |
| `two-workers`     | 10 CPUs | 200    | 2            | 5           |

`unlocked` is the policy in force before the slot fix. The quota made `nproc` print 10, so the
heavy-command limiter gave three slots instead of five, and a `wave` lead started fewer agents.
To give five slots under a quota, the limiter has to count the host's threads with `nproc --all`.

## Results with six agents

Each cell is the median of three batches, with the lowest and highest in brackets. Other work kept
the host nearly full in the first run, on 22 December, and left more CPU free in the second. The
repository's tests changed in between, so compare settings within a run, not the two runs.

**Busy host**

| Setting           | Green changes/h | Longest queue s  | Desktop p95 ms | Browser p95 ms | Peak GiB         |
| ----------------- | --------------- | ---------------- | -------------- | -------------- | ---------------- |
| `open`            | 300 (297–317)   | 0.2 (0.2–0.3)    | 49 (40–54)     | 54 (53–54)     | 15.4 (14.1–15.8) |
| `unlocked`        | 281 (267–281)   | 22.9 (22.8–24.8) | 64 (60–75)     | 70 (63–78)     | 9.4 (9.3–10.4)   |
| `unlocked-5slots` | 337 (334–388)   | 0.2 (0.2–0.3)    | 60 (53–67)     | 66 (55–70)     | 10.8 (10.2–11.2) |
| `locked`          | 380 (329–445)   | 0.2 (0.1–0.2)    | 60 (46–61)     | 61 (56–78)     | 10.8 (9.8–11.4)  |
| `low-weight`      | 295 (270–366)   | 0.2 (0.2–0.2)    | 36 (29–41)     | 43 (37–54)     | 9.8 (9.8–12.3)   |
| `two-workers`     | 320 (312–377)   | 0.2 (0.2–0.2)    | 57 (45–59)     | 61 (51–62)     | 9.1 (9.1–9.2)    |

**Quieter host**

| Setting           | Green changes/h | Longest queue s  | Desktop p95 ms | Browser p95 ms | Peak GiB         |
| ----------------- | --------------- | ---------------- | -------------- | -------------- | ---------------- |
| `open`            | 482 (426–564)   | 0.1 (0.1–0.1)    | 29 (25–33)     | 38 (37–41)     | 15.3 (15.1–16.3) |
| `unlocked`        | 483 (458–512)   | 12.1 (12.1–12.1) | 37 (30–42)     | 46 (38–46)     | 9.2 (8.6–9.4)    |
| `unlocked-5slots` | 456 (364–551)   | 0.1 (0.1–0.1)    | 43 (31–45)     | 52 (39–62)     | 9.9 (9.9–13.4)   |
| `locked`          | 508 (492–575)   | 0.1 (0.1–0.1)    | 36 (32–41)     | 42 (37–43)     | 11.2 (10.1–11.6) |
| `low-weight`      | 484 (476–504)   | 0.1 (0.1–2.1)    | 20 (17–25)     | 33 (32–34)     | 10.0 (9.9–10.0)  |
| `two-workers`     | 510 (473–523)   | 0.1 (0.1–0.1)    | 26 (25–28)     | 35 (34–40)     | 9.2 (8.9–9.3)    |

- **Weight.** `low-weight` had the lowest median latency in both runs. On the busy host `locked`
  finished more changes, 380 an hour against 295, but the two ranges overlap.
- **Slots.** With three slots the longest wait in a batch was 12 to 25 seconds. Five slots finished
  about 20% more changes on the busy host and no more on the quieter one.
- **Workers.** Four workers per command cut the peak by about a third against `open`. Two workers
  saved up to 2 GiB more and finished about as much.
- **Quota.** With six agents it throttled no batch on the busy host. On the quieter one it throttled
  2% to 6% of its periods. It mostly takes effect when there is CPU to spare.
- **Three agents.** The ranges of changes per hour and of desktop latency overlap in both runs, so
  they rank no setting. The medians ran from 210 to 321 changes an hour and the desktop p95 from
  24 to 43 ms.

No job failed, was retried or timed out in 78 batches.

## Where the work goes

One batch of six changes under `low-weight`, on the quieter host:

| Workload           | CPU s       | Run s            | Peak GiB      | Disk read MiB | Disk written MiB |
| ------------------ | ----------- | ---------------- | ------------- | ------------- | ---------------- |
| Test (`scope`)     | 84 (79–85)  | 4.3 (3.1–5.2)    | 1.4 (1.4–1.5) | 0 (0–1)       | 0 (0–0)          |
| Lint and types     | 95 (89–104) | 11.3 (8.7–14.0)  | 2.4 (2.3–2.4) | 0 (0–10)      | 2 (2–11)         |
| Docker test        | 92 (91–93)  | 5.6 (5.3–5.7)    | 4.2 (4.1–4.2) | 0 (0–1)       | 0 (0–0)          |
| Postgres in Podman | 21 (21–21)  | 17.8 (13.3–22.2) | 2.1 (2.0–2.1) | 0 (0–2)       | 1261 (1218–1270) |

- **Swap.** Traffic was zero in every batch but one, which moved a few KiB.
- **Disk.** In the second run everything else on the host wrote 1.2 to 4.6 GiB during a six-agent
  batch, against 1.1 to 1.3 GiB by the jobs. The first run did not record the host's total.
- **Pressure.** During six-agent batches some task on the host waited for CPU 65% to 86% of the time
  on the busy host, and 25% to 49% on the quieter one. I/O pressure stayed between 15% and 33%, and
  memory pressure at about 3% or less.

## Continuous integration

From the last 300 Issuemill pipelines, 5267 to 5591, up to late 21 December UTC. The queue is apart
from the run.

| Workflow     | Runs | Median queue s | Median run s |
| ------------ | ---- | -------------- | ------------ |
| `ci`         | 105  | 458            | 471          |
| `ci-browser` | 66   | 835            | 742          |
| `wip`        | 78   | 120            | 214          |

- 11% of the run time repeated a workflow that had already passed on an identical tree.
- The longest browser steps are `e2e-smoke`, a median of 470 seconds, and `browser`, 392 seconds.

## What this misses

- **Dropped batches.** A first try at the second run was stopped after two batches with agents, to
  change how the slice's quota is read. They are left out.
- **Desktop state.** The desktop was locked in all 78 batches, and the real agents' slice had no
  quota when the second run's batches ended. The unlocked and unknown states were not measured. In
  both, the desktop policy sets the ten-CPU quota.
- **Containers.** Docker and rootless Podman jobs run outside the agents' slice, so neither its
  weight nor its quota holds them. CI is outside it too.
- **Latency.** Each desktop sample starts a small program in `app.slice` that calls KWin, so it
  shows how fast an app gets the CPU, not how smooth KWin's drawing is.
- **Peak memory.** It adds each workload's own peak, so the true peak is lower or equal.
- **Work.** Six agents for a minute are not a day of browser suites and builds.

## Measure again

```sh
deno task bench:mixed-load --out runs.jsonl --reps 3 --levels 3,6 \
  --settings open,unlocked,unlocked-5slots,locked,low-weight,two-workers
deno task bench:mixed-load --summary runs.jsonl
```

The first command takes about 35 minutes. It works in slices of its own and removes them after.

## Next

- [Shared CPU budget](engine-runs.md#shared-cpu-budget): the slice the agents share.
- [Every task](development.md): the other measuring tasks.
