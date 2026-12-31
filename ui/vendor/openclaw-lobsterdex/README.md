# Bundled Lobsterdex artwork

Source: [OpenClaw](https://github.com/openclaw/openclaw/tree/bc061f935bfd79ad09e3e98c6df9f2e8f1e28bea/ui/src/components).
Revision: `bc061f935bfd79ad09e3e98c6df9f2e8f1e28bea`. Release: 2026.11.5-beta.1.
License: MIT; see source/LICENSE and public/lobsterdex/NOTICE.txt.

The source snapshot retains the artwork modules used by the upstream image exporter. It is reference source, not a second console runtime. The console serves 49 generated SVG files from public/lobsterdex/. It does not fetch artwork from OpenClaw or a CDN. No Solid runtime enters the platform bundle.

The upstream loadLobsterImage function exports the canonical, neutral SVG pose. It retains the upstream geometry, colours and palette details. The export uses a fixed 18 November 2026 clock for the moon phase. The platform does not copy the upstream visitor log, rarity weights, visitor tracking or wandering-pet behaviour. Assignments use the existing console database. A new agent gets a random least-used palette in its account. All 49 palettes are used before repetition. Existing agents get an assignment on their first authorized list request. The saved assignment survives reloads, renames, user changes and browser changes. Pixel style remains a server-side option, off by default. No setting or mutation endpoint enables it yet.

## Regenerate

From ui, run:

```sh
CHROMIUM_PATH=<chromium> node vendor/openclaw-lobsterdex/export.mjs <upstream-package-root>
```

The exporter checks dist/build-info.json for the pinned commit. Supply an upstream package with its built Control UI assets. It uses that release's upstream loadLobsterImage export. Review the source and output before changing the revision. Regenerate SHA256SUMS after an intentional update.

The export also derives shell-colors.json from the same upstream palette source. The avatar and its card image area use the same palette lookup. The image area mixes the shell colour at 10% with transparency. The optional pixel style retains the console accent colour.

The regular platform build copies the committed SVG assets. It needs no upstream checkout and no OpenClaw process.

## Limits

Without the optional console database, cards show the upstream crimson lobster. That minimal install does not store random assignments. Migrate the database before deploying the Worker. Migration 0014 owns only agent appearance. No live change occurs during export.
