const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const source=fs.readFileSync('tools/weixin-local-assistant/assistant-core.mjs','utf8');
const ast=ts.createSourceFile('core.mjs',source,ts.ScriptTarget.Latest,true);
assert.ok(source.includes('WEIXIN_CORE_PROTOCOL_VERSION = 9'), 'updated core has a distinct protocol version');
assert.ok(fs.readFileSync('tools/weixin-local-assistant/cloud-function-wrapper.mjs','utf8').includes('REQUIRED_BUCKET_CORE_PROTOCOL_VERSION = 9'), 'loader rejects stale proactive display code');
const names=['weixinBatchWaitRemaining','autoReplyPendingMessages','filterUnavailableStickerMarkers','replyRetryInfo','updateRetryFlag'];
const selected=ast.statements.filter(node=>ts.isFunctionDeclaration(node)&&names.includes(node.name?.text));
let scans=0,downloads=0,failSend=false;
let now=100000,rows=[],flag=null,locked=false,generated=[],sent=0,releases=0;
class ClockDate extends Date {constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}
const context={exports:{},Date:ClockDate,console,REPLY_MAX_AGE_MS:36_000_000,REPLY_MAX_ATTEMPTS:5,REPLY_RETRY_MINUTES:[2,5,15,30,60],
 loadPendingFlag:async()=>flag,reconcileScanDue:()=>false,
 acquireAutoReplyLock:async()=>{if(locked)return null;locked=true;return {id:'lock'};},
 releaseAutoReplyLock:async()=>{locked=false;releases++;},loadCloudMessagesForBot:async()=>{scans++;return rows;},
 savePendingFlag:async(_env,_bot,value)=>{flag=value;},messageTime:message=>message.receivedAt||'',
 startIlinkTyping:async()=>async()=>{},
 generateReply:async(_env,_runtime,_history,pending)=>{generated.push(pending.map(message=>message.externalId));return {text:'合并后的回复',shortcutActions:[]};},
 extractWeixinShortcutRequest:text=>({text}),buildLocalReplyOutbox:async()=>[{type:'text',text:'合并后的回复'}],
 sendLocalReplyItem:async()=>{if(failSend)throw Error("mock offline");sent++;return {ok:true};},
 putObject:async(_env,path,text)=>{const row=rows.find(row=>row.path===path);row.message=JSON.parse(text);},
 storeOutgoingMessage:async()=>{},clearPendingFlagIfCovered:async()=>{flag={pending:false};},
 errorMessage:error=>String(error),sleep:async()=>{},
};
vm.runInNewContext(ts.transpileModule(selected.map(node=>node.getText(ast)).join('\n')+'\nexports.wait=weixinBatchWaitRemaining;exports.reply=autoReplyPendingMessages;',
 {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
const iso=ms=>new Date(ms).toISOString();
function receive(id){rows.push({path:id,message:{externalId:id,direction:'inbound',needsReply:true,receivedAt:iso(now),raw:{context_token:'mock'}}});flag={pending:true,pendingMarkedAt:iso(now)};}
(async()=>{
 assert.equal(context.exports.wait([],iso(now),now),8000);
 assert.equal(context.exports.wait([],iso(now),now+7999),1);
 assert.equal(context.exports.wait([],iso(now),now+8000),0);
 assert.equal(context.exports.wait([{receivedAt:iso(now+3000)}],iso(now),now+8000),3000,'later inbound resets quiet period');
 assert.equal(context.exports.wait([{createdAt:iso(now+100000000)}],undefined,now),0,'user clock cannot extend waiting');
 assert.equal(context.exports.wait([{}],undefined,now),0,'legacy messages without receipt metadata remain usable');
 const runtime={bot:{id:'bot',botToken:'mock'}};
 receive('one');assert.equal((await context.exports.reply({},runtime)).status,'collecting');assert.equal(generated.length,0);assert.equal(locked,false);
 now+=4000;receive('two');now+=4000;receive('three');
 now+=7999;assert.equal((await context.exports.reply({},runtime,{force:true})).status,'collecting','debug does not bypass batching');assert.equal(generated.length,0);
 now++;await Promise.all(Array.from({length:20},()=>context.exports.reply({},runtime)));
 assert.equal(generated.length,1);assert.equal(generated[0].join(','),'one,two,three');assert.equal(sent,1);assert.equal(locked,false);
 await context.exports.reply({},runtime);assert.equal(generated.length,1,'replied batch is not regenerated');
 now+=1000;receive('four');flag=null;assert.equal((await context.exports.reply({},runtime)).status,'collecting','under-lock check protects a missing pending flag');assert.equal(locked,false);
 now+=8000;await context.exports.reply({},runtime);assert.equal(generated.length,2);assert.equal(generated[1].join(','),'four');assert.equal(sent,2);
 const opts={loadRuntime:async()=>{downloads++;return runtime}};
 failSend=true;
 now+=1000;receive('failure');now+=8000;
 for(let attempt=1;attempt<=5;attempt++){
   await assert.rejects(context.exports.reply({},runtime,opts),/mock offline/);
   assert.equal(rows.at(-1).message.autoReplyAttempts,attempt);
   assert.equal(downloads,attempt);
   const prevScans=scans;
   if (attempt<5) {
     for(let i=0;i<3;i++) assert.equal((await context.exports.reply({},runtime,opts)).status,'retry_wait');
     assert.equal(scans,prevScans,'backoff only reads the small pending marker');
     now=Date.parse(rows.at(-1).message.autoReplyNextAt);
   }
 }
 flag=null;await context.exports.reply({},runtime,opts);
 assert.equal(downloads,5,'sixth attempt never loads the full runtime');
 now+=1000;receive('expired');now+=36_000_000;flag=null;
 await context.exports.reply({},runtime,opts);
 assert.equal(downloads,5,'at exactly 10h the old message never loads the runtime');
 failSend=false;receive('fresh');now+=8000;
 await context.exports.reply({},runtime,opts);
 assert.equal(generated.at(-1).join(','),'fresh','stopped historical rows never join fresh replies');
 assert.equal(sent,3);
 console.log('PASS: 8-second quiet period resets on each receipt; 3 messages -> one generation; 20 concurrent polls -> one reply; no reply while collecting; debug/flag loss protected; replied batches not replayed; future user timestamps do not block replies; 5-failure and 10-hour cutoffs stop old messages without blocking fresh replies. No real model calls or WeChat sends.');
})();
