-- An operator-assisted recovery is evidence, NOT coverage. No FK into the
-- archive job registry and no way for this table to suppress a future copy.
CREATE TABLE public.lab_archive_pilot_proofs (
  device_id text NOT NULL,
  site_id text NOT NULL,
  window_start timestamptz NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  compressed_sha256 text NOT NULL CHECK (compressed_sha256 ~ '^[a-f0-9]{64}$'),
  compressed_bytes integer NOT NULL CHECK (compressed_bytes BETWEEN 1 AND 33554432),
  points integer NOT NULL CHECK (points BETWEEN 0 AND 12000),
  records integer NOT NULL CHECK (records BETWEEN 0 AND 300),
  CHECK (points+records>0),
  file_id text NOT NULL UNIQUE CHECK (file_id ~ '^[A-Za-z0-9_-]{1,200}$'),
  folder_id text NOT NULL CHECK (folder_id ~ '^[A-Za-z0-9_-]{1,200}$'),
  pack_version smallint NOT NULL CHECK (pack_version=1),
  pack_keys text[] NOT NULL CHECK (cardinality(pack_keys) BETWEEN 1 AND 12300),
  pack_recipe bytea NOT NULL,
  pack_digest bytea NOT NULL CHECK (octet_length(pack_digest)=32),
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (device_id,sha256)
);
ALTER TABLE public.lab_archive_pilot_proofs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lab_archive_pilot_proofs FROM PUBLIC;
DO $guard$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN
    REVOKE ALL ON public.lab_archive_pilot_proofs FROM anon;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN
    REVOKE ALL ON public.lab_archive_pilot_proofs FROM authenticated;
  END IF;
END
$guard$;
