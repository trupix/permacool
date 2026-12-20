'use strict';
// Standalone operator command. Never run from postinstall, builds, GET, or cron.
const fs=require('node:fs');
const path=require('node:path');
const tables=['lab_archive_devices','lab_archive_parts','lab_archive_members','lab_archive_pilot_proofs'];
const scripts=['20261219194000_lab_archive_tracking','20261219204500_lab_archive_packs','20261220002600_lab_archive_pilot_proofs'];
async function verify(q) {
  const result=await q(`SELECT c.relname::text, c.relrowsecurity AS secured,
    EXISTS (SELECT 1 FROM pg_roles r WHERE rolname IN ('anon','authenticated')
      AND has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')) AS exposed,
    has_table_privilege(current_user,c.oid,'SELECT') AS readable,
    (SELECT indisvalid FROM pg_index WHERE indexrelid=to_regclass('public.lab_archive_pack_keys')) AS indexed
    FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind='r'
      AND c.relname IN (SELECT jsonb_array_elements_text($1::jsonb))`,JSON.stringify(tables));
  if (result.length!==tables.length||result.some(r=>!r.secured||r.exposed||!r.readable||!r.indexed))
    throw Error('Archive schema protection or index check failed');
  await q('SELECT pack_version,pack_keys,pack_recipe,pack_digest FROM public.lab_archive_parts LIMIT 0');
  return {privateTables:result.length,index:true};
}
async function install(exec,q) {
  const existing=await q(`SELECT c.relname::text FROM pg_class c WHERE c.relnamespace='public'::regnamespace
    AND c.relname IN (SELECT jsonb_array_elements_text($1::jsonb))`,JSON.stringify(tables));
  // Refuse a partial installation. No guessing at an in-place upgrade.
  if (existing.length) return {created:false,...await verify(q)};
  for (const id of scripts) {
    const sql=fs.readFileSync(path.join(__dirname,'../prisma/migrations',id,'migration.sql'),'utf8')
      .replace(/^[ \t]*--.*$/gm,'');
    const chunks=sql.split(/(DO \$guard\$[\s\S]*?\$guard\$;)/);
    for (const chunk of chunks) {
      const statements=chunk.startsWith('DO $guard$')?[chunk]:chunk.split(';');
      for (const stmt of statements) if (stmt.trim()) await exec(stmt.trim());
    }
  }
  return {created:true,...await verify(q)};
}
module.exports={install,verify};
