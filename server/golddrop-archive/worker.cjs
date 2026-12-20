'use strict';
function database(db) {
  return {transaction:(readOnly,fn)=>db.$transaction(async tx=>{
    // Prisma must set isolation when starting the interactive transaction.
    // A later SET TRANSACTION ISOLATION LEVEL can fail with SQLSTATE 25001.
    if (readOnly) await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
    await tx.$executeRawUnsafe("SET LOCAL TIME ZONE 'UTC'");
    await tx.$executeRawUnsafe("SET LOCAL DateStyle='ISO, YMD'");
    await tx.$executeRawUnsafe("SET LOCAL extra_float_digits=3");
    await tx.$executeRawUnsafe("SET LOCAL statement_timeout='10s'");
    await tx.$executeRawUnsafe("SET LOCAL lock_timeout='1s'");
    return fn((sql,...args)=>tx.$queryRawUnsafe(sql,...args));
  },{isolationLevel:'RepeatableRead',timeout:25_000})};
}

module.exports = {database};
