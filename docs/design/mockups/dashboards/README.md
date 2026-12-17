# Dashboard mockups: Now, Trends and a day page

Revision: **r1**. Drawn from the spec in
[issue #1396](https://github.com/spy4x/issuemill/issues/1396#issuecomment-7801657072) with the real
preact-components 18.1.3 components, the SPA's stylesheet and fixture data. Nothing here is the
product. Later revisions go to `r2/` and so on.

## Now

The 48 rem column. Held group, failing CI and a waiting item in Stalled; one open decision and one
that expands.

| 390 px, light                               | 390 px, dark                              |
| ------------------------------------------- | ----------------------------------------- |
| ![Now, 390 px, light](r1/now-390-light.png) | ![Now, 390 px, dark](r1/now-390-dark.png) |

![Now, 1440 px, light](r1/now-1440-light.png)

![Now, 1440 px, dark](r1/now-1440-dark.png)

All clear, nothing stalled: Stalled is hidden and Needs you says so.

![Now, all clear, 390 px](r1/now-all-clear-390.png)

## Trends

The 64 rem column. Three charts with their answer as the caption, then the list of days.

| 390 px, light                                     | 390 px, dark                                    |
| ------------------------------------------------- | ----------------------------------------------- |
| ![Trends, 390 px, light](r1/trends-390-light.png) | ![Trends, 390 px, dark](r1/trends-390-dark.png) |

![Trends, 1440 px, light](r1/trends-1440-light.png)

![Trends, 1440 px, dark](r1/trends-1440-dark.png)

Empty state.

![Trends, empty, 390 px](r1/trends-empty-390.png)

## Day page

The 64 rem column. Over the daily limit, one provider busy and one idle.

| 390 px, light                               | 390 px, dark                              |
| ------------------------------------------- | ----------------------------------------- |
| ![Day, 390 px, light](r1/day-390-light.png) | ![Day, 390 px, dark](r1/day-390-dark.png) |

![Day, 1440 px, light](r1/day-1440-light.png)

![Day, 1440 px, dark](r1/day-1440-dark.png)

A busy day, a separate fixture of 15 projects and 40 runs: the top 6 projects and 3 runs each, then
a button for the rest.

![Day, busy, 390 px](r1/day-busy-390.png)

A day nothing ran.

![Day, empty, 390 px](r1/day-empty-390.png)

## How to render again

From the repository root, with Playwright's Chromium installed (the e2e suite uses it):

```sh
timeout 600 deno run -A --node-modules-dir=auto docs/design/mockups/dashboards/render.ts r1
```

The argument is the revision folder, `r1` by default. `render.ts` starts a Vite dev server
(`vite.config.ts`), opens `mock.tsx` in one Chromium for every screen and closes both. Edit the
screens in `mock.tsx` and their fixtures in `data.ts`.
