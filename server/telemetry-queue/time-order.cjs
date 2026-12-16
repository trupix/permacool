'use strict';

// Source text stays in immutable queue_history. Only the SQL projection is UTC.
function instant(value) {
  const parts = typeof value === 'string' && /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/.exec(value);
  if (!parts || parts[2] === '-00:00' || !Number.isFinite(Date.parse(value)) ||
      new Date(parts[1] + 'T00:00:00Z').toISOString().slice(0,10) !== parts[1])
    throw Error('Invalid timestamp, UTC or explicit offset required');
  const iso = new Date(value).toISOString();
  if (!/^\d{4}-/.test(iso)) throw Error('Invalid timestamp, year outside receiver range');
  return iso;
}

// The local collector persists a session UUID and sequence in SQLite across
// restarts. A replacement session needs explicit enrollment before cutover.
// Never rank unrelated sessions by UUID, arrival order, or wall-clock time.
function order(record, signal, prior) {
  const {session,sequence,observedAt}=record;
  if (typeof session!=='string' || !session || session.length>128 ||
      !Number.isSafeInteger(sequence) || sequence<1) throw Error('Invalid capture identity');
  const old=prior?.body?._capture;
  if (prior && (!old || old.session!==session)) throw Error('Capture session conflict');
  const latest=!old || sequence>old.sequence;
  const numeric=signal.quality==='good' && sequence>(old?.numericSequence??0);
  const cursor={
    session, sequence:latest ? sequence : old.sequence,
    numericSequence:numeric ? sequence : old?.numericSequence??0,
    numericAt:numeric ? observedAt : old?.numericAt??null
  };
  const t=Date.parse(observedAt);
  const uncertain=t>Date.now()+5000 || (prior && t<=new Date(prior.observed_at).getTime());
  // A valid measurement is still useful in history during a clock anomaly.
  // The current-value display must see the clock flag, including System On.
  const body=latest ? {...signal,quality:uncertain && signal.quality==='good' ? 'clock' : signal.quality}
                    : prior.body;
  return {latest,numeric,previousNumericAt:old?.numericAt??null,body:{...body,_capture:cursor}};
}
module.exports={instant,order};
