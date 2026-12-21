# Geospatial Data Operations

The geospatial stack runs from the `geo` Docker Compose profile. It requires a real Ethiopia OpenStreetMap extract plus generated tile/routing/search data.

## Required inputs

- OSM extract: `infrastructure/geo/osm/ethiopia-latest.osm.pbf`
- Vector tiles: `infrastructure/geo/data/ethiopia.mbtiles`
- Online map source: dedicated PostgreSQL database, imported from `infrastructure/geo/data/ethiopia.mbtiles`
- Static glyphs and sprite: generated under ignored `infrastructure/geo/public/` and imported into the same database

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

Hosted clients use a standard XYZ tile source served by the API. The API reads the source tiles and Noto Sans Ethiopic glyph/sprite assets from a dedicated PostgreSQL database, separate from delivery data. Keep the MBTiles archive and generated files out of Git.

1. Generate the Ethiopic glyph ranges, sprite atlas, and font license:

   ```powershell
   npm run geo:build-map-assets
   ```

2. Create the `maps` database, apply the checked-in schema, and import the existing MBTiles and generated assets. Use a direct connection for the import:

   ```powershell
   psql "$env:MAP_TILES_DATABASE_URL" -f infrastructure/geo/postgres-schema.sql
   npm run geo:import-map-tiles
   ```

   The importer stages both tables and swaps them atomically. Tiles retain the MBTiles `(zoom_level, tile_column, tile_row, tile_data)` structure; the API converts XYZ rows to TMS on lookup. The API should use a separate read-only database role.

3. Configure the preview API with:

   ```text
   MAP_TILES_DATABASE_URL=postgresql://map_reader:...@.../maps?sslmode=require
   PUBLIC_API_BASE_URL=https://<preview-api-host>
   MAP_DEFAULT_STYLE=standard
   MAP_ATTRIBUTION=© OpenStreetMap contributors
   GEOCODING_PROVIDER=none
   ```

   Leave `MAP_TILE_SERVER_URL` and `VALHALLA_URL` unset on hosted services. The API reports tile, glyph, geocoding, and routing capabilities in `/api/v1/maps/config`; satellite and hybrid styles are not served.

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
- The map PostgreSQL database contains `259,655` tiles and glyph/sprite assets; the API serves standard XYZ endpoints.
- Map style labels use Noto Sans Ethiopic glyph PBFs; OpenStreetMap attribution is visible on the map.
- Martin `/health`, MBTiles tile, and `building_footprints` tile endpoints respond
- Valhalla route request returns distance/duration
- Nominatim `/search` and `/reverse` return real place data
- Geo gateway `/tiles`, `/routing`, and `/geocode` proxies respond
- API `/api/v1/maps/config` reports the configured provider, tileset, routing, and geocoding state
- Migrations `0031` exist in both target databases
- No PBF/MBTiles/GeoTIFF artifacts are committed
