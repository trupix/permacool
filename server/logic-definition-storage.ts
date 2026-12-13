import { db } from '@/lib/db';
import { hasDatabaseUrl } from '@/lib/env';
import { defaultLogicDefinitions, type LogicDefinitionSeed } from '@/lib/equipment/logic-catalog';

let storageInitialization: Promise<boolean> | undefined;

async function initializeLogicDefinitionStorage() {
  try {
    await db.$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS "LogicDefinition" (
        "id" TEXT NOT NULL,
        "slug" TEXT NOT NULL,
        "category" TEXT NOT NULL,
        "title" TEXT NOT NULL,
        "signalKey" TEXT,
        "definition" TEXT NOT NULL,
        "behavior" TEXT NOT NULL,
        "implementationStatus" TEXT NOT NULL DEFAULT 'draft',
        "sortOrder" INTEGER NOT NULL DEFAULT 0,
        "updatedBy" TEXT,
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "LogicDefinition_pkey" PRIMARY KEY ("id")
      )
    `);
    await db.$executeRawUnsafe(
      'CREATE UNIQUE INDEX IF NOT EXISTS "LogicDefinition_slug_key" ON "LogicDefinition"("slug")'
    );
    await db.$executeRawUnsafe(
      'CREATE INDEX IF NOT EXISTS "LogicDefinition_category_sortOrder_idx" ON "LogicDefinition"("category", "sortOrder")'
    );

    // A cold start is not an edit. Preserve both the operator's edits and the
    // actual modification times of unchanged system definitions.
    const current = new Map((await db.logicDefinition.findMany()).map(row => [row.slug, row]));
    const missing = defaultLogicDefinitions.filter(row => !current.has(row.slug));
    if (missing.length) {
      await db.logicDefinition.createMany({ data: missing, skipDuplicates: true });
    }
    for (const definition of defaultLogicDefinitions) {
      const row = current.get(definition.slug);
      if (!row || row.updatedBy !== 'System catalog') continue;
      if ((Object.keys(definition) as (keyof LogicDefinitionSeed)[]).every(key => row[key] === definition[key])) continue;
      const { slug, ...systemDefinition } = definition;
      await db.logicDefinition.updateMany({
        where: {
          slug,
          updatedBy: 'System catalog'
        },
        data: systemDefinition
      });
    }
    return true;
  } catch (error) {
    console.error('Logic definition storage is not ready.', error);
    return false;
  }
}

export async function ensureLogicDefinitionStorage() {
  if (!hasDatabaseUrl()) return false;
  storageInitialization ??= initializeLogicDefinitionStorage();
  const ready = await storageInitialization;
  if (!ready) storageInitialization = undefined;
  return ready;
}
