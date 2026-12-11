'use strict';
const fs=require('node:fs');
function healthy(collector,archive,now=Date.now()){
 const fresh=state=>state&&Number.isFinite(Date.parse(state.updated_at))&&now-Date.parse(state.updated_at)<90000;
 const interactionFresh=!collector?.reconciliation_enabled ||
  (Number.isFinite(Date.parse(collector.last_interaction)) && now-Date.parse(collector.last_interaction)<300000);
 return Boolean(fresh(collector)&&fresh(archive)&&interactionFresh&&collector.status==='subscribed'&&archive.status==='ready'&&collector.selected?.length&&JSON.stringify(collector.selected)===JSON.stringify(collector.active));
}
function healthyFiles(collectorFile,archiveFile,now=Date.now()){
 try {
  const collector=JSON.parse(fs.readFileSync(collectorFile,'utf8'));
  const archive=JSON.parse(fs.readFileSync(archiveFile,'utf8'));
  return healthy(collector,archive,now);
 } catch {return false;}
}
function functionalHealth(collector,archive,now=Date.now()){
 const fresh=state=>state&&Number.isFinite(Date.parse(state.updated_at))&&now-Date.parse(state.updated_at)>=-5000&&now-Date.parse(state.updated_at)<90000;
 const nonnegative=value=>Number.isFinite(value)&&value>=0;
 const timestamp=value=>Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;
 const unknown={severity:'unknown',reason:'missing_or_stale_telemetry'};
 if(!fresh(collector)||!fresh(archive)||!Array.isArray(collector.selected)||!Array.isArray(collector.active)||
  !['ok','warning','critical'].includes(archive.functional_severity)||!Number.isInteger(archive.pending_files)||archive.pending_files<0||
  (archive.pending_files>0&&!nonnegative(archive.oldest_pending_seconds)))return unknown;
 const sourceKey=source=>source&&typeof source.guild_id==='string'&&typeof source.channel_id==='string'?JSON.stringify([source.guild_id,source.channel_id]):null;
 const expected=new Set(collector.selected.map(sourceKey)),active=new Set(collector.active.map(sourceKey));
 if(expected.has(null)||active.has(null))return unknown;
 const missing=[...expected].filter(key=>!active.has(key)).length;
 const unexpected=[...active].filter(key=>!expected.has(key)).length;
 let severity=archive.functional_severity;
 const raise=level=>{if(level==='critical'||(level==='warning'&&severity==='ok'))severity=level;};
 const sourceWarnings=[],sourceCritical=[];
 if(!expected.size||!active.size){raise('critical');sourceCritical.push('subscriptions_unavailable');}
 else if(missing||unexpected){raise('warning');sourceWarnings.push('subscription_mismatch');}
 if(collector.reconciliation_enabled&&(!timestamp(collector.last_interaction)||now-Date.parse(collector.last_interaction)>300000)){
  raise('critical');sourceCritical.push('source_interaction_stale');
 }
 if(collector.status!=='subscribed'&&!missing){
  raise('critical');
  sourceCritical.push(['snapshot_reconciliation_failed','snapshot_identity_mismatch','provider_disconnected','provider_unavailable'].includes(collector.reason)?collector.reason:'source_degraded');
 }
 const coverage=Array.isArray(collector.source_coverage)?collector.source_coverage:[];
 const reasonCodes=new Set(['oldest_pending','no_progress','queue_growth','import_errors']);
 const reasons=values=>Array.isArray(values)?values.filter(value=>reasonCodes.has(value)):[];
 const optionalNumber=value=>nonnegative(value)?value:null;
 return {severity,subscriptions:{expected:expected.size,active:active.size,missing,unexpected},
  queue:{pending_files:archive.pending_files,oldest_pending_seconds:optionalNumber(archive.oldest_pending_seconds),
   no_progress_seconds:optionalNumber(archive.no_progress_seconds)},
  import:{status:archive.status==='ready'?'ready':'degraded',last_success:timestamp(archive.last_import),
   acknowledged_observations_total:optionalNumber(archive.acknowledged_observations_total),
   counter_started_at:timestamp(archive.counter_started_at),observations_per_minute:optionalNumber(archive.observations_per_minute),
   error_duration_seconds:optionalNumber(archive.error_duration_seconds),failure_kind:['archive_timeout','archive_import_failed','archive_invocation_failed','invalid_pending_observation'].includes(archive.failure_kind)?archive.failure_kind:null},
  source:{last_interaction:timestamp(collector.last_interaction),last_observation:timestamp(collector.last_observation)},
  coverage:{historical_complete:false,unsupported_forums:coverage.filter(row=>row?.coverage==='unsupported_forum_children').length,
   incomplete_sources:coverage.filter(row=>row?.complete===false).length},
  warning_reasons:[...reasons(archive.warning_reasons),...sourceWarnings],critical_reasons:[...reasons(archive.critical_reasons),...sourceCritical]};
}
function functionalHealthFiles(collectorFile,archiveFile,now=Date.now()){
 try{return functionalHealth(JSON.parse(fs.readFileSync(collectorFile,'utf8')),JSON.parse(fs.readFileSync(archiveFile,'utf8')),now);}
 catch{return {severity:'unknown',reason:'missing_or_stale_telemetry'};}
}
module.exports={healthy,healthyFiles,functionalHealth,functionalHealthFiles};
if(require.main===module){
 process.exitCode=healthyFiles(process.env.DISCORD_HEALTH_FILE,process.env.DISCORD_IMPORT_HEALTH_FILE)?0:1;
}
