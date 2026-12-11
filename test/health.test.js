'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
let H;try{H=require('../src/health');}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
test('SDD-DLE-018 acquisition health requires fresh subscription and healthy importer',()=>{
 assert.equal(typeof H?.healthy,'function','acquisition health contract is missing');
 const now=Date.now();const fresh={updated_at:new Date(now).toISOString()};
 const collector={...fresh,status:'subscribed',selected:[{guild_id:'700',channel_id:'800'}],active:[{guild_id:'700',channel_id:'800'}],gap:true};
 const archive={...fresh,status:'ready'};
 assert.equal(H.healthy(collector,archive,now),true);
 assert.equal(H.healthy({...collector,status:'degraded'},archive,now),false);
 assert.equal(H.healthy(collector,{...archive,status:'degraded'},now),false);
 assert.equal(H.healthy(collector,archive,now+120000),false);
 assert.equal(H.healthy({...collector,active:[]},archive,now),false);
 assert.equal(H.healthy({...collector,coverage:'partial_selected_sources',source_coverage:[{guild_id:'700',channel_id:'800',channel_type:15,coverage:'unsupported_forum_children',complete:false}]},archive,now),true);
 assert.equal(H.healthy({...collector,reconciliation_enabled:true,last_interaction:new Date(now).toISOString()},archive,now),true);
 assert.equal(H.healthy({...collector,reconciliation_enabled:true,last_interaction:new Date(now-360000).toISOString()},archive,now),false);
});
test('acquisition monitor fails closed on missing or stale state files',()=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'discord-health-'));
 const collectorFile=path.join(dir,'acquisition.json'),archiveFile=path.join(dir,'import.json');
 const now=Date.now(),updated_at=new Date(now).toISOString();
 try {
  assert.equal(H.healthyFiles(collectorFile,archiveFile,now),false);
  fs.writeFileSync(collectorFile,JSON.stringify({status:'subscribed',updated_at,last_interaction:updated_at,reconciliation_enabled:true,selected:[{guild_id:'700',channel_id:'800'}],active:[{guild_id:'700',channel_id:'800'}]}));
  fs.writeFileSync(archiveFile,JSON.stringify({status:'ready',updated_at}));
  assert.equal(H.healthyFiles(collectorFile,archiveFile,now),true);
  assert.equal(H.healthyFiles(collectorFile,archiveFile,now+360000),false);
 } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
test('functional health separates queue severity, subscription coverage and silent channels',()=>{
 const now=Date.now(), updated_at=new Date(now).toISOString();
 const pair={guild_id:'700',channel_id:'800'};
 const collector={updated_at,status:'subscribed',selected:[pair],active:[pair],gap:true,coverage:'partial_selected_sources',last_observation:null,source_coverage:[{...pair,channel_type:15,coverage:'unsupported_forum_children',complete:false}]};
 const importer={updated_at,status:'ready',functional_severity:'ok',pending_files:0,oldest_pending_seconds:null,warning_reasons:[],critical_reasons:[],acknowledged_observations_total:10,last_import:null};
 let result=H.functionalHealth(collector,importer,now);
 assert.equal(result.severity,'ok');
 assert.equal(result.subscriptions.expected,1);
 assert.equal(result.subscriptions.active,1);
 assert.equal(result.coverage.unsupported_forums,1);
 assert.equal(result.queue.pending_files,0);
 assert.equal(H.functionalHealth(collector,{...importer,functional_severity:'warning',pending_files:1,oldest_pending_seconds:650,warning_reasons:['oldest_pending']},now).severity,'warning');
 assert.equal(H.functionalHealth(collector,{...importer,functional_severity:'critical',pending_files:1,oldest_pending_seconds:1900,critical_reasons:['oldest_pending']},now).severity,'critical');
 assert.equal(H.functionalHealth({...collector,active:[]},importer,now).severity,'critical');
 assert.equal(H.functionalHealth({...collector,selected:[pair,{guild_id:'700',channel_id:'801'}]},importer,now).severity,'warning');
});
test('functional health cannot report green with missing or stale telemetry',()=>{
 const now=Date.now(),updated_at=new Date(now).toISOString();
 const pair={guild_id:'700',channel_id:'800'};
 const collector={updated_at,status:'subscribed',selected:[pair],active:[pair]};
 assert.equal(H.functionalHealth(collector,{updated_at,status:'ready'},now).severity,'unknown');
 assert.equal(H.functionalHealth(null,null,now).severity,'unknown');
 assert.equal(H.functionalHealth(collector,{updated_at,status:'ready',functional_severity:'ok',pending_files:0,oldest_pending_seconds:null},now+120000).severity,'unknown');
});

test('source critical severity carries a safe explicit reason',()=>{
 const now=Date.now(),updated_at=new Date(now).toISOString(),pair={guild_id:'700',channel_id:'800'};
 const importer={updated_at,status:'ready',functional_severity:'ok',pending_files:0};
 const collector={updated_at,status:'degraded',reason:'snapshot_reconciliation_failed',reconciliation_enabled:true,last_interaction:new Date(now-600000).toISOString(),selected:[pair],active:[pair]};
 const h=H.functionalHealth(collector,importer,now);
 assert.equal(h.severity,'critical');assert.deepEqual(h.critical_reasons,['source_interaction_stale','snapshot_reconciliation_failed']);
});
