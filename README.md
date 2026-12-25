# <img src="public/favicon.svg" alt="" width="32" height="32" align="top" /> CityLens — CityGML Viewer

A browser-based 3D viewer for CityGML 1.0 / 2.0 / 3.0 files (LOD 0–4), built with Vite + Three.js. Files are read in
the browser and never uploaded; the public site only counts page views (Cloudflare Web Analytics, no cookies). The
optional map loads its images from openstreetmap.org (see *Map* below).

**Try it online: [ozdemiroguzhan.github.io/CityLens](https://ozdemiroguzhan.github.io/CityLens/)**. Pick a sample on
the start screen, or drop in your own `.gml` file.

![CityLens showing the FZK-Haus sample cut open by a section plane, with the object tree and file overview](docs/screenshot.png)

```bash
npm install
npm run dev                  # http://localhost:5173
npm run build                # static site in dist/
node --test test/*.test.mjs  # unit tests
```

## Features
- **Open** files with *Open…*, drag & drop or the bundled samples (`?sample=<file name>` opens one directly).
- **Semantic colours** (roof, wall, floor, door, window …), or the file's own **textures and materials**, with a
  picker when it has several appearance themes.
- **Geographic CRSs** (latitude / longitude, e.g. PLATEAU) are drawn in metres, so neighbouring tiles line up.
- **Filters** by LOD, class and storey (CityGML 3.0 `Storey`); an object tree with search.
- **Map:** OpenStreetMap under the model, off by default. While it is on, openstreetmap.org sees your IP address and
  the area shown, but not the file. It needs a CRS that can be placed to about a metre: ETRS89 / WGS 84 UTM, TUREF,
  RGF93 or latitude / longitude; not DHDN Gauss-Krüger or Soldner Berlin. The map is flat, without terrain.
- **Picking:** properties, generic attributes, ADE data, relations, area and the point in the source CRS.
- **View cube**, horizontal **section** plane, X-ray, edges, PNG screenshot and a side-by-side layout for files far
  apart.

Shortcuts: `F` zoom to selection · `Esc` clear · `Home` fit · `X` X-ray · `E` edges · `T` textures ·
`PageUp`/`PageDown` storey

## Sunlight page (demo)
`solar.html` shows how sun and daylight reach the rooms of the FZK-Haus: sun patches, hours of direct sun over a day
or a year, EN 17037 and DIN 5034-1 checks, solar gain and the daylight factor. Open it from the viewer's start screen
(*Sunlight in the FZK-Haus*) or at <http://localhost:5173/solar.html>. Its *Methods* window explains the calculations and their limits.

## Publishing
- Every push to `main` builds the site and publishes it on GitHub Pages (`.github/workflows/deploy.yml`; Settings →
  Pages → Source: *GitHub Actions*). Node `^20.19.0 || >=22.12.0`.
- The build uses relative paths, so `dist/` works from any folder.
- `SITE_URL=https://…/ npm run build` adds what needs an absolute address: canonical links, the
  social preview tags, the schema.org data and `sitemap.xml`.
- Optional visitor counts: set the repository variable `CF_BEACON_TOKEN` to a Cloudflare Web Analytics token (no
  cookies, no personal data). Builds without it, and `npm run dev`, send nothing.
- `npm run capture` (with `npm run dev` running) re-renders `docs/screenshot.png`, the social card and the icons.

## Code
| Path | What it does |
|---|---|
| `src/parser.js` | CityGML parser and triangulation into LOD / class buckets |
| `src/appearance.js`, `src/atlas.js` | Textures, materials, texture coordinates; texture atlas pages |
| `src/geographic.js` | Latitude / longitude to local metres |
| `src/basemap.js` | OpenStreetMap tiles under the model |
| `src/viewer.js` | Three.js scene, picking, highlighting, clipping |
| `src/main.js`, `src/styles.css` | User interface |
| `src/colors.js`, `src/navcube.js`, `src/icons.js`, `src/markdown.js` | Colours, view cube, icons, the sample-sources page |
| `src/sun.js`, `src/geo.js`, `src/solar/`, `solar.html` | The sunlight page |
| `guide.html`, `src/guide.css` | The guide: how to open a CityGML file |
| `scripts/` | Screenshot, social card and icon capture (`npm run capture`) |

## Feedback and license
Bugs and ideas: [open an issue](https://github.com/OzdemirOguzhan/CityLens/issues/new/choose) (also linked in the app).
Pull requests are welcome.

The code is MIT licensed ([LICENSE](LICENSE)). The files in `samples/` are third-party data under their own terms;
see [samples/SOURCES.md](samples/SOURCES.md).
