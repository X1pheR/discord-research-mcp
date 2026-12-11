'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
let S;try{S=require('../src/supervisor');}catch(e){if(e.code!=='MODULE_NOT_FOUND')throw e;}
test('SDD-DLE-017/018 reconnect repeats identity validation without historical acquisition and auth rejection suspends',async()=>{
 assert.equal(typeof S?.run,'function','unattended lifecycle supervisor is missing');
 const {EventEmitter}=require('node:events');const states=[];let connections=0,reads=0;const stopped={value:false};
 function provider(){const p=new EventEmitter();p.user={id:'999'};p.sessionExpiresAt=Date.now()+10000;
 p.getGuilds=async()=>{reads++;return [{id:'700'}];};p.getChannels=async()=>[{id:'800',type:0}];
 p.subscribe=async()=>({unsubscribe:async()=>{}});p.destroy=async()=>{};
 return p;}
 await S.run({sources:[{guild_id:'700',channel_id:'800'}],connect:async()=>{connections++;if(connections===3){const e=new Error('PRIVATE_CANARY');e.suspend=true;throw e;}return provider();},emit:()=>{},health:v=>states.push(v),stopped,pause:async()=>{},wait:async()=>{}});
 assert.equal(connections,3);assert.equal(reads,2);assert.equal(states.at(-1).status,'suspended');
 assert.equal(JSON.stringify(states).includes('CANARY'),false);assert.equal(states.at(-1).gap,true);
});
test('SDD-DLE-018 identity rejection remains suspended after cleanup',async()=>{
 const {EventEmitter}=require('node:events');const p=new EventEmitter();p.getGuilds=async()=>[];p.destroy=async()=>{};
 const states=[];
 await S.run({sources:[{guild_id:'700',channel_id:'800'}],connect:async()=>p,emit:()=>{},health:v=>states.push(v),stopped:{value:false}});
 assert.equal(states.at(-1).status,'suspended');
});

test('SDD-DLE-017 stalled unsubscribe cannot block shutdown', {timeout:200}, async()=>{
 const {EventEmitter}=require('node:events');const p=new EventEmitter();let destroyed=false;
 p.getGuilds=async()=>[{id:'700'}];p.getChannels=async()=>[{id:'800',type:0}];
 p.subscribe=async()=>({unsubscribe:()=>new Promise(()=>{})});p.destroy=async()=>{destroyed=true;};
 const stopped={value:false};
 await S.run({sources:[{guild_id:'700',channel_id:'800'}],connect:async()=>p,emit:()=>{},health:()=>{},stopped,cleanupTimeout:20,wait:async()=>{stopped.value=true;}});
 assert.equal(destroyed,true);
});

test('SDD-DLE-019 bounded selected-channel reconciliation imports new/edited snapshots once',async()=>{
 const {EventEmitter}=require('node:events');
 const {Session}=require('../src/forward');
 const client=new EventEmitter(),observations=[],states=[];
 client.user={id:'999'};
 client.getGuilds=async()=>[{id:'700'}];
 let body='first';
 client.getChannels=async()=>[{id:'800',guild_id:'700',type:0}];
 client.getChannel=async()=>({id:'800',guild_id:'700',type:0,messages:[
  {id:'900',channel_id:'800',guild_id:'700',timestamp:'2026-11-15T17:00:00Z',author:{id:'901'},content:body,type:0,attachments:[],embeds:[],edited_timestamp:body==='first'?null:'2026-11-15T17:01:00Z'},
 ]});
 client.subscribe=async()=>({unsubscribe:async()=>{}});
 const session=new Session(client,[{guild_id:'700',channel_id:'800'}],x=>observations.push(x),x=>states.push(x));
 await session.start();
 await session.reconcileSnapshots(()=>false);
 assert.equal(observations.length,0);
 await session.reconcileSnapshots();
 assert.equal(observations.length,1);
 assert.equal(observations[0].message.content,'first');
 await session.reconcileSnapshots();
 assert.equal(observations.length,1);
 body='edited';
 await session.reconcileSnapshots();
 assert.equal(observations.length,2);
 assert.equal(observations[1].message.content,'edited');
 assert.equal(states.at(-1).last_observation!==null,true);
 await session.stop();
});

test('two failed reconciliation sweeps reconnect; healthy sweep clears retry debt',async()=>{
 const {wait}=require('../src/supervisor');
 let now=0,calls=0,healthy=0;
 const stopped={value:false};
 const results=[{complete:true,failed:1},{complete:true,failed:0},{complete:true,failed:1},{complete:true,failed:1}];
 const session={state:{active:[1],status:'subscribed'},report(){},async reconcileSnapshots(){return results[calls++];}};
 await assert.rejects(wait({sessionExpiresAt:10000000},session,stopped,{now:()=>now,sleep:async ms=>{now+=ms;},onHealthy:()=>{healthy++;}}),/snapshot_reconciliation_failed/);
 assert.equal(calls,4);assert.equal(healthy,1);
});
test('successful full snapshot sweep repairs snapshot-only degradation, not historical coverage',async()=>{
 const {EventEmitter}=require('node:events');
 const {Session}=require('../src/forward');
 const p=new EventEmitter();p.user={id:'999'};
 p.getGuilds=async()=>[{id:'700'}];p.getChannels=async()=>[{id:'800',type:0}];p.subscribe=async()=>({unsubscribe:async()=>{}});
 let failed=true;p.getChannel=async()=>{if(failed)throw Error('private');return{id:'800',guild_id:'700',type:0,messages:[]};};
 const s=new Session(p,[{guild_id:'700',channel_id:'800'}],()=>{},()=>{});
 await s.start();assert.equal((await s.reconcileSnapshots()).failed,1);assert.equal(s.state.status,'degraded');
 failed=false;assert.equal((await s.reconcileSnapshots()).succeeded,1);assert.equal(s.state.status,'subscribed');assert.equal(s.state.gap,true);
 s.report({status:'degraded',reason:'event_processing_failed'});
 await s.reconcileSnapshots();assert.equal(s.state.reason,'event_processing_failed');
 await s.stop();
});

test('cancelled reconciliation does not create reconnect debt',async()=>{
 const {wait}=require('../src/supervisor');
 let now=0,calls=0;
 const stopped={value:false};
 const session={state:{active:[1],status:'subscribed'},report(){},async reconcileSnapshots(){
  calls++;if(calls===3)stopped.value=true;
  return {complete:false,failed:1};
 }};
 await wait({sessionExpiresAt:10000000},session,stopped,{now:()=>now,sleep:async ms=>{now+=ms;}});
 assert.equal(calls,3);
});
