'use strict';
// Recorded Nov 11 sanitized flow; NOT a fresh on-device verification.
const measurements={superheat:'delta_degF',suction_pressure:'psig',suction_temperature:'degF',saturation_temperature:'degF',valve_position:'%'};
const flags='pac_read_ok communication_connected fahrenheit_verified data_valid status_valid alarms_valid external_system_off_channel3 controller_on valve_manual alarm_active'.split(' ');
const alarms='sensor_pressure sensor_inlet sensor_suction sensor_air high_superheat low_superheat high_temperature low_temperature pump_down compressor_short_cycle lpco power_fail'.split(' ');
const ke2={...measurements,reader_result:'code',read_sequence:'count',reader_error_count:'count',quality_reason:'code',system_status_code:'code',alarm_mask:'bitmask',alarm_unknown_bits:'bitmask',observed_at_ms:'ms'};
for(const key of [...flags,...alarms.map(a=>'alarm_'+a),...Object.keys(measurements).map(k=>k+'_valid')])ke2[key]='bool';
module.exports={
 scope:'epic-golddrop-golddrop-epic-01-4oic',siteId:'site-golddrop',deviceId:'epic-golddrop-golddrop-epic-01-4oic',
 mappings:[
  ['ch1_temperature_c','CH1_Temperature','F','measurement'],
  ['ch1_setpoint_c','CH1_TemperatureSetpointC_pstv','F','setting'],
  ['ch1_high_pressure','CH1_HighPressure','psi','measurement'],
  ['ch1_low_pressure','CH1_LowPressure','psi','measurement'],
  ['ch1_chiller_run','CH1_ChillerRun','bool','command'],
  ['ch1_system_on','CH1_SystemOn','bool','command'],
  ['ch1_high_pressure_stop','CH1_HighPressureStop','bool','status'],
  ['ch1_compressor_runtime_min','CH1_CompressorTotalRunTimeMin','min','counter'],
  ['golddrop_liquid_pump_on','CH2_doLiquidPump','bool','command']
 ,...Object.entries(ke2).map(([k,u])=>['ke2_'+k,'KE2:'+k,u,k in measurements?'measurement':'status'])
 ].map(([key,source,unit,semantics])=>({key,source,unit,semantics})),
 pump:{source:'CH2_doLiquidPump',channel:10,semantics:'command'},
 evidence:'Nov 11 CH1-before-no-credentials.flow.json; customer channel-10 record',
 limitations:'KE2 via validated PAC tables; no serial polling here. Actual read-node binding and fresh live mapping verification pending.'
};
