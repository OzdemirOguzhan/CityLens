# <img src="public/favicon.svg" alt="" width="32" height="32" align="top" /> CityLens — CityGML Viewer

CityLens is a browser-based 3D viewer for CityGML 1.0 / 2.0 / 3.0 files (LOD 0–4), built with Vite + Three.js.
Files are read locally in the browser and never uploaded. The public site counts page views with Cloudflare Web
Analytics (no cookies, no personal data); it never sees the files you open.

**Try it online: [ozdemiroguzhan.github.io/CityLens](https://ozdemiroguzhan.github.io/CityLens/)**. Pick a sample on
the start screen, or drop in your own `.gml` file.

![CityLens showing the FZK-Haus sample cut open by a section plane, with the object tree and file overview](docs/screenshot.png)

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # static site in dist/
```

## Features
- Open files via **Open…**, drag & drop, the sample tiles on the start screen, or **Samples…** (any `.gml` in
  `samples/`; see `samples/SOURCES.md`). `?sample=<file name>` opens a bundled sample directly, e.g.
  `?sample=OGC-v3_FZK-Haus_LOD3_interior.gml`. Local test files in `GMLs/` are also listed during `npm run dev`,
  but are never part of the build
- Semantic colouring (Roof / Wall / Floor / Ceiling / Door / Window / Room …), xlink-referenced geometry is drawn once
- **Textures and materials** from the file's appearance (`ParameterizedTexture` with texture coordinates or
  `TexCoordGen`, `GeoreferencedTexture`, `X3DMaterial`), with a picker when the file has several themes. Open the
  texture images together with the GML, or drop the whole folder; images opened later fill in the missing ones.
  **Textures** (`T`) switches back to the semantic colours
- Files in a **geographic CRS** (latitude / longitude, e.g. Japan's PLATEAU in EPSG:6697) are drawn in metres around a
  shared reference point, so neighbouring tiles line up; picked points show latitude / longitude
- Toggle by **LOD** (buttons over the top left of the view) and by **class** (Alt+click = show only that one)
- Object tree with search (id, name, attribute values)
- File overview (version, CRS, counts, LODs, extent, classes) while nothing is selected
- Click to pick: properties, generic attributes, ADE data (values grouped per data type, e.g. a flood risk block), group relations, polygon id, area and point in the source CRS
- **Storey filter** (CityGML 3.0 `Storey` objects): a lift-style picker under the view cube shows one floor at a time, ordered by `sortKey` or height. Each
  file is clipped to its own storey's height band; picking a storey hides ceilings, and "All" restores them
- **View cube**: click a face for that side, an edge for the 45° view between two sides, a corner for the
  isometric view (faces are named by compass direction: CityGML Y is north)
- Horizontal **section** plane for interiors (LOD4), **X-ray**, edges, PNG screenshot
- **Side by side** layout for files that are far apart or in different CRSs

Shortcuts: `F` zoom to selection · `Esc` clear · `Home` fit · `X` X-ray · `E` edges · `T` textures · `PageUp`/`PageDown` storey up/down

## Publishing
- **GitHub Pages**: `.github/workflows/deploy.yml` builds and publishes the site on every push to `main` (or by hand
  from the Actions tab). One-time setup: push the repository to GitHub, then set Settings → Pages → Build and
  deployment → Source to **GitHub Actions**. The workflow passes the Pages address as `SITE_URL` (see below).
- Node `^20.19.0 || >=22.12.0` (what Vite 8 needs); the workflow uses Node 22.
- The build uses relative paths, so `dist/` works from any folder or sub-path (e.g. GitHub Pages).
- Social previews need absolute URLs: build with the site's address to add `og:url` / `og:image`, e.g.
  `SITE_URL=https://<user>.github.io/<repo>/ npm run build`. Without it those two tags are simply left out.
- `npm run capture` (with `npm run dev` running) re-renders `docs/screenshot.png`, `public/og-image.png` and the
  PNG icons with a local headless Chrome or Edge (`CHROME=/path/to/browser` to pick one). The social card's layout
  is `scripts/social-card.html`; the icons come from `public/favicon.svg`.
- **Visitor counts** (optional): add the site in Cloudflare → Web Analytics (manual JS snippet setup), then save the
  token from the snippet as the repository variable `CF_BEACON_TOKEN` (Settings → Secrets and variables → Actions →
  Variables) and re-run the deploy. Only builds with the variable include the beacon; `npm run dev` never does.
- On GitHub, `public/og-image.png` can also be uploaded as the repository's social preview (Settings → General).

## Code
- `src/parser.js` – DOM-based CityGML parser + earcut triangulation into LOD/class buckets
- `src/appearance.js` – appearance themes: textures, materials and texture coordinates per polygon
- `src/atlas.js` – packs the many small facade photos of city models onto a few texture pages
- `src/geographic.js` – latitude / longitude to local metres for geographic CRSs
- `src/viewer.js` – Three.js scene, materials, picking, highlighting, clipping
- `src/main.js` – UI: panels, tree, properties, loading
- `src/colors.js` – semantic colour scheme
- `src/navcube.js` – CSS 3D view cube that follows the camera
- `src/icons.js` – inline SVG icon set

## Feedback & contact
Found a file that doesn't render right, or missing a feature? [Open an issue](https://github.com/OzdemirOguzhan/CityLens/issues/new/choose)
using the bug report or feature request form. The speech-bubble button in the app's toolbar and the link on the start
screen lead there too. Pull requests are welcome.

## License
The code is MIT licensed, see [LICENSE](LICENSE). The sample files in `samples/` are third-party data under their own
terms (Apache-2.0, or no licence stated by the source); sources and details are in [samples/SOURCES.md](samples/SOURCES.md).
