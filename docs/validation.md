# Validation

## Reproduce the 5.0 experiments

Use Node 24 with a disposable workspace. Run from the repository root.

```sh
for run in 1 2 3 4 5; do npm test || exit 1; done
npm run examples
npm run evidence
npm run gates
node checks/corpus.js 10
node checks/cli-study.js
npm pack --dry-run
```

The [reduction test](../test/search.test.js) exercises saved failure plans. It uses the uninstrumented example shop and a read-only database probe. A six-request batch reduced to two. Twenty additional runs of that pair each found two effects. This is a deterministic missing-constraint example. A timing-sensitive failure can disappear even when reproducing the full batch.

## Synthetic corpus

[Machine metadata and raw outcomes](corpus.tsv) include 10 independent receiver launches for each of 12 configurations. The first 10 exercise single receiver fixtures. The last two use one or both endpoints of a two-process fixture. The processes column counts targeted handlers. Median detection time excludes startup. The claim-first case relies on explicit loss confirmation.

- Expected failure configurations returned exit 1 in 80 of 80 sessions.
- Unique and barrier-protected fixtures returned exit 0 in 20 of 20 sessions.
- A latent race and a synchronous single target returned exit 2 in 20 of 20 sessions.

Each row reports an exact two-sided 95% Clopper–Pearson interval for the fraction returning exit 1, assuming independent sessions with the same probability. Ten detections in ten trials still allow a lower endpoint around 69%. Fixtures share the host and do not represent a sample of production services. Artificial barriers deliberately increase overlap.

The separate [gate run](gates.txt) ended inconclusive for two processes even though the corpus caught duplicates in all ten two-target sessions. Thread scheduling, load and storage timing matter. [Direct CLI study](cli-study.tsv) used a count-only latent race with one and four concurrent sessions. Both groups produced 100 inconclusive results from 100 launches.

## Browser and keyboard checks

The integration workflow runs checks/browser.py and checks/preview.py against local and recorded modes at widths of 390 and 1360 pixels. Tab then Enter moves focus to the main landmark. Enter on a comparison selects its result and moves focus to the details. Checks also cover the dark theme, interval bars, run comparisons and viewport overflow. The workflow reports a separate Lighthouse accessibility result for the recorded page in the job summary. Automated checks cannot establish screen reader usability.

## Archived experiments

The [v4.4.0 release](https://github.com/ashutoshsitaula3/Latchrook/tree/v4.4.0) preserves the earlier calibration, adaptive tables and overview benchmarks. Its fixed-round policy differed from the current default. Keep its results separate from the v5 corpus.
