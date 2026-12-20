-- Explicit opt-in only. No seed, trigger, source-table change or cleanup permission.
CREATE TABLE public.lab_archive_devices (
  device_id text PRIMARY KEY CHECK (device_id ~ '^[A-Za-z0-9_-]{1,160}$'),
  site_id text NOT NULL CHECK (site_id ~ '^[A-Za-z0-9_-]{1,160}$'),
  folder_id text UNIQUE NOT NULL CHECK (folder_id ~ '^[A-Za-z0-9_-]{1,200}$'),
  owned_from timestamptz NOT NULL,
  owned_until timestamptz CHECK (owned_until > owned_from),
  enabled boolean NOT NULL DEFAULT false,
  forward_from timestamptz,
  audit_from timestamptz,
  audit_first boolean NOT NULL DEFAULT false,
  lease_id text,
  lease_until timestamptz,
  attempted_at timestamptz,
  last_verified_at timestamptz,
  last_status text NOT NULL DEFAULT 'not_run',
  UNIQUE (device_id,site_id,folder_id)
);

CREATE TABLE public.lab_archive_parts (
  part_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  device_id text NOT NULL,
  site_id text NOT NULL,
  folder_id text NOT NULL,
  FOREIGN KEY (device_id,site_id,folder_id)
    REFERENCES public.lab_archive_devices(device_id,site_id,folder_id),
  UNIQUE (device_id,part_id),
  pathname text NOT NULL UNIQUE,
  file_id text NOT NULL UNIQUE CHECK (file_id ~ '^[A-Za-z0-9_-]{1,200}$'),
  window_start timestamptz NOT NULL,
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  compressed_sha256 text NOT NULL CHECK (compressed_sha256 ~ '^[a-f0-9]{64}$'),
  compressed_bytes integer NOT NULL CHECK (compressed_bytes > 0),
  points integer NOT NULL CHECK (points >= 0),
  records integer NOT NULL CHECK (records >= 0),
  verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (points + records > 0)
);
CREATE INDEX lab_archive_day ON public.lab_archive_parts(device_id,window_start,part_id);

-- Points and raw records may have the same ID. No values or credentials in this index.
CREATE TABLE public.lab_archive_members (
  device_id text NOT NULL,
  kind char(1) NOT NULL CHECK (kind IN ('p','r')),
  source_id text NOT NULL,
  row_sha256 bytea NOT NULL CHECK (octet_length(row_sha256)=32),
  part_id bigint NOT NULL,
  PRIMARY KEY (device_id,kind,source_id),
  FOREIGN KEY (device_id,part_id) REFERENCES public.lab_archive_parts(device_id,part_id)
);
CREATE INDEX lab_archive_by_part ON public.lab_archive_members(part_id);

ALTER TABLE public.lab_archive_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lab_archive_parts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.lab_archive_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lab_archive_devices, public.lab_archive_parts, public.lab_archive_members FROM PUBLIC;
DO $guard$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN
    REVOKE ALL ON public.lab_archive_devices, public.lab_archive_parts, public.lab_archive_members FROM anon;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN
    REVOKE ALL ON public.lab_archive_devices, public.lab_archive_parts, public.lab_archive_members FROM authenticated;
  END IF;
END
$guard$;
