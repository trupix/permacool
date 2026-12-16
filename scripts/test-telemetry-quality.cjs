const assert=require('node:assert/strict');
const {allowsCurrentReading,numericCommand,readingQualityLabel}=require('../lib/telemetry-quality.ts');
assert.equal(allowsCurrentReading({}),true);
assert.equal(allowsCurrentReading({quality:'good'}),true);
for(const quality of ['invalid','missing','stale','unknown','uncommissioned','clock','unexpected']){
 assert.equal(allowsCurrentReading({quality}),false);assert.ok(readingQualityLabel({quality}));
}
assert.equal(numericCommand(0),false);assert.equal(numericCommand(1),true);
for(const value of [NaN,Infinity,-1,2,0.5])assert.equal(numericCommand(value),null);
console.log('PASS: quality metadata, legacy compatibility, unknown labels and strict 0/1 commands');
