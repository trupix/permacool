-- Additive and offline until reviewed. Existing per-row ledgers remain readable.
-- A NULL format identifies a pre-pack part. A compact part without a complete
-- pack must never fall back to a missing or empty legacy member list.
ALTER TABLE public.lab_archive_parts
  ADD COLUMN pack_version smallint CHECK (pack_version = 1),
  ADD COLUMN pack_keys text[],
  ADD COLUMN pack_recipe bytea,
  ADD COLUMN pack_digest bytea,
  ADD CONSTRAINT lab_archive_complete_pack CHECK (
    (pack_version IS NULL AND pack_keys IS NULL AND pack_recipe IS NULL AND pack_digest IS NULL)
    OR (pack_version IS NOT NULL AND pack_keys IS NOT NULL AND pack_recipe IS NOT NULL
      AND pack_digest IS NOT NULL AND octet_length(pack_digest)=32
      AND cardinality(pack_keys) BETWEEN 1 AND 12300)
  );

-- Only for finding potential overlaps across windows. A hit is NEVER proof
-- of coverage. The archive worker checks the original typed identities.
CREATE INDEX lab_archive_pack_keys ON public.lab_archive_parts USING gin(pack_keys)
  WITH (fastupdate=off) WHERE pack_version=1;
