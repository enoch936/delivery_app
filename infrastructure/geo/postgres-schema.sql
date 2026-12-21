CREATE TABLE IF NOT EXISTS map_tiles (
  zoom_level smallint NOT NULL CHECK (zoom_level BETWEEN 0 AND 22),
  tile_column integer NOT NULL CHECK (tile_column >= 0),
  tile_row integer NOT NULL CHECK (tile_row >= 0),
  tile_data bytea NOT NULL,
  PRIMARY KEY (zoom_level, tile_column, tile_row)
);

CREATE TABLE IF NOT EXISTS map_assets (
  asset_path text PRIMARY KEY,
  content_type text NOT NULL,
  content bytea NOT NULL,
  etag text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
