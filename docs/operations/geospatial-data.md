# Geospatial Data Operations

The geospatial stack runs from the `geo` Docker Compose profile. It requires a real Ethiopia OpenStreetMap extract plus generated tile/routing/search data.

## Required inputs

- OSM extract: `infrastructure/geo/osm/ethiopia-latest.osm.pbf`
- Vector tiles: `infrastructure/geo/data/ethiopia.mbtiles`
- Online map archive: ignored `infrastructure/geo/data/ethiopia.pmtiles`
- Static glyphs and sprite: ignored `infrastructure/geo/public/`

Partial downloads must never be treated as valid inputs. Check the PBF header before building:

```powershell
$path = 'infrastructure/geo/osm/ethiopia-latest.osm.pbf'
$stream = [System.IO.File]::OpenRead($path)
try {
  $header = New-Object byte[] 4
  [void]$stream.Read($header, 0, 4)
  $length = ($header[0] -shl 24) -bor ($header[1] -shl 16) -bor ($header[2] -shl 8) -bor $header[3]
  $block = New-Object byte[] $length
  [void]$stream.Read($block, 0, $length)
  [System.Text.Encoding]::ASCII.GetString($block)
} finally {
  $stream.Dispose()
}
```

A valid file starts with `OSMHeader`.

## Build vector tiles

```powershell
docker compose --profile geo-build run --rm planetiler
```

Planetiler also needs OpenMapTiles source datasets. If `osmdata.openstreetmap.de` is unreachable, the build stops before reading the PBF. Download those datasets on a reliable network, place them in `infrastructure/geo/data/sources/`, and rerun:

- `natural_earth_vector.sqlite.zip` from `https://dev.maptiler.download/geodata/omt/natural_earth_vector.sqlite.zip`
- `lake_centerline.shp.zip` from `https://dev.maptiler.download/geodata/omt/lake_centerline.shp.zip`
- `water-polygons-split-3857.zip` from `https://osmdata.openstreetmap.de/download/water-polygons-split-3857.zip`

Because the build cache is mounted at `/data`, existing files in `infrastructure/geo/data/sources/` are reused instead of downloaded. For a landlocked Ethiopia extract, the smaller global `simplified-water-polygons-split-3857.zip` can be saved as `water-polygons-split-3857.zip`; use the full dataset for coastal extracts. `--download` can time out against slow mirrors, so pre-populating the cache is usually more reliable.

## Start services

```powershell
docker compose --profile geo up -d
docker compose ps
```

If `ghcr.io` is unreachable, build the Martin image locally from the official musl binary:

```powershell
$url = 'https://github.com/maplibre/martin/releases/download/martin-v1.15.0/martin-x86_64-unknown-linux-musl.tar.gz'
$dir = "$env:TEMP\martin-bin"
New-Item -ItemType Directory -Force -Path $dir | Out-Null
curl.exe -L --fail --retry 3 -o "$dir\martin.tar.gz" $url
tar -xzf "$dir\martin.tar.gz" -C $dir
@'
FROM scratch
COPY martin /usr/local/bin/martin
ENTRYPOINT ["/usr/local/bin/martin"]
'@ | Set-Content "$dir\Dockerfile"
docker build -t ghcr.io/maplibre/martin:1.15.0 $dir
docker compose --profile geo up -d --no-deps martin
```

Services:

- Martin: `http://localhost:8080`
- Valhalla: `http://localhost:8002`
- Nominatim: `http://localhost:8081`
- TiTiler: `http://localhost:8000` (optional; start with `--profile geo-imagery`)
- Geo gateway: `http://localhost:8090`

Geocoding defaults to `GEOCODING_PROVIDER=none`. Set `nominatim_self` to use the local instance at `NOMINATIM_URL`. The public Nominatim endpoint is an explicit opt-in: set `nominatim_public`, a descriptive app/version `NOMINATIM_USER_AGENT` with a real contact URL/email, and `REDIS_URL`. Public requests use a shared Redis request slot at 1.1 second intervals and cached responses for at least 30 days; the API refuses this provider when Redis, its identifying User-Agent, or the cache TTL is missing. Search requests happen only after a user submits a search, not on each typed character. Read the current [Nominatim usage policy](https://operations.osmfoundation.org/policies/nominatim/) before enabling this donated public service. When the API is started through the npm workspace, `dotenv` loads `services/api/.env`; keep `NOMINATIM_URL`, `VALHALLA_URL`, and `MAP_TILE_SERVER_URL` aligned with the root `.env` used by Compose.

## Publish the standard online map

The hosted clients use the standard vector style and read the archive directly with HTTP byte-range requests. Web clients register the PMTiles protocol; Flutter MapLibre reads the PMTiles style source natively. Keep the MBTiles, PMTiles, generated glyphs, and sprite out of Git.

1. Convert the existing MBTiles archive with the `pmtiles` CLI on `PATH`, or the official pinned Windows CLI. If using the executable directly, set `PMTILES_CLI` to its path; the script uses Docker as a fallback when neither is available.

   ```powershell
   npm run geo:convert-pmtiles
   ```

   Protomaps publishes the [PMTiles CLI releases](https://github.com/protomaps/go-pmtiles/releases); use the v1.31.2 Windows x86_64 archive on this workstation.

2. Generate the Noto Sans Ethiopic glyph ranges, sprite atlas, and font license:

   ```powershell
   npm run geo:build-map-assets
   ```

   The glyph build includes Latin and Ethiopic ranges used by Amharic and Tigrinya labels. The Noto Sans Ethiopic font is distributed under SIL OFL 1.1; its license is uploaded beside the glyph files.

3. In Cloudflare, make the map bucket publicly readable through its custom domain. Set the bucket CORS rules from `infrastructure/geo/r2-cors.json` so browser requests can use `GET`/`HEAD` and `Range`/`If-Range`, and expose range response headers. Wrangler command:

   ```powershell
   npx wrangler r2 bucket cors set <bucket-name> --file infrastructure/geo/r2-cors.json
   ```

4. Set `CLOUDFLARE_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, and `R2_PUBLIC_BASE_URL` in the current secure shell or deployment secret store, then upload:

   ```powershell
   npm run geo:upload-map-assets
   ```

   Objects receive `Cache-Control: public, max-age=86400` so replacements become visible without a long immutable URL cache. The upload script streams the archive with the S3-compatible `PutObject`; no local map files are added to Git.

5. Set these API service variables to the public custom domain in the preview environment:

   ```text
   MAP_DEFAULT_STYLE=standard
   MAP_PMTILES_URL=https://maps.example.com/ethiopia.pmtiles
   MAP_GLYPHS_URL=https://maps.example.com/fonts/{fontstack}/{range}.pbf
   MAP_SPRITE_URL=https://maps.example.com/sprites/map
   MAP_ATTRIBUTION=© OpenStreetMap contributors
   ```

   `MAP_TILE_SERVER_URL` stays unset in a hosted service. It remains a development fallback for the optional local Martin profile. The API reports tile, glyph, geocoding, and routing capabilities in `/api/v1/maps/config`; there are no satellite or hybrid styles.

6. Verify the public domain with a `HEAD` request and a byte-range request. The ranged response must be `206 Partial Content` with `Content-Range`, and the browser origin must be permitted by the bucket CORS policy.

## Database targets

The API uses the local PostgreSQL instance from `.env` at `localhost:5432`. Compose database `db` publishes `5433` and is a separate dataset. Martin defaults to the local app database through `GEO_DATABASE_URL`; keep this aligned with the API:

```powershell
docker compose run --rm --no-deps db psql "postgresql://delivery_app:delivery_app@host.docker.internal:5432/delivery_app" -c "SELECT count(*) FROM orders;"
```

## Apply geospatial migrations

```powershell
npm run db:migrate:plan
npm run db:migrate:one -- infrastructure/postgres/migrations/0031_geospatial_intelligence.sql
```

The migration runner checks the checksum ledger and requires every earlier migration to be recorded before applying one file. For a legacy database with no ledger, first verify a restored clone and use the reviewed baseline procedure in [database deployment](deployment.md); do not run migration SQL directly against a shared database.

## Import buildings

Full national extraction streams the Ethiopia PBF through a temporary SQLite node index:

```powershell
node scripts/extract-osm-buildings.mjs infrastructure/geo/osm/ethiopia-latest.osm.pbf infrastructure/geo/data/buildings-full.geojsonseq
node --env-file=.env scripts/import-geojson-buildings.mjs infrastructure/geo/data/buildings-full.geojsonseq osm
```

The extractor writes one GeoJSON Feature per line, so the importer never loads the full national dataset into memory. The importer validates the dataset source, repairs geometries, computes `area_sqm`, upserts by `(source_id, source_feature_id)`, and updates dataset import metadata. Only import real licensed data.

Verified full import from `ethiopia-latest.osm.pbf`: `28,702,872` nodes, `3,333,757` ways, `2,656,214` building ways, `2,656,212` written footprints, `2` skipped unclosed ways, `0` missing-node ways, `1,077,850,374` bytes, `244s`. Database totals: `2,656,212` footprints, `194.08 km²`, `73.1 m²` average, extent `32.9627258,3.3616757` to `47.9431839,14.809186`.

## Validation

- PBF starts with `OSMHeader`
- `ethiopia.mbtiles` exists and is larger than a placeholder. The verified Ethiopia build is `191,291,392` bytes with `259,655` tiles, zoom `0-14`, and metadata format `pbf`/`OpenMapTiles`.
- `ethiopia.pmtiles` is generated locally, ignored by Git, and responds to HTTP byte-range requests after publication.
- Map style labels use Noto Sans Ethiopic glyph PBFs; OpenStreetMap attribution is visible on the map.
- Martin `/health`, MBTiles tile, and `building_footprints` tile endpoints respond
- Valhalla route request returns distance/duration
- Nominatim `/search` and `/reverse` return real place data
- Geo gateway `/tiles`, `/routing`, and `/geocode` proxies respond
- API `/api/v1/maps/config` reports the configured provider, tileset, routing, and geocoding state
- Migrations `0031` exist in both target databases
- No PBF/MBTiles/GeoTIFF artifacts are committed
