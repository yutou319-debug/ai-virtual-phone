const assert = require('node:assert/strict');
const fs = require('node:fs');
const { stripTypeScriptTypes } = require('node:module');
const load = source => import('data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source)).toString('base64'));
(async () => {
    const studio = fs.readFileSync('lib/speech-studio.ts','utf8');
    const expression = fs.readFileSync('lib/speech-expression.ts','utf8');
    const ambience = fs.readFileSync('lib/speech-ambience.ts','utf8');
    const service = fs.readFileSync('lib/tts-service.ts','utf8').split('// ── iOS audio playback')[0]
        .replace(/^import .*;\n/gm,'').replace(/export type VoiceApiConfigResolved = VoiceApiConfig;/,'')
        .replace(/export function resolveVoiceConfig[\s\S]*?\n}\n/,'');
    const mod = await load(studio+'\n'+expression+'\n'+ambience+'\n'+service);
    const clip = {id:'a',cue:'轻笑',name:'fake.wav',blob:new Blob(['fake']),duration:0.1};
    const clip2 = {...clip,id:'b'};
    const bed = {...clip,id:'bed',cue:'底声'};
    const plan = mod.planStudioSpeech('你〔轻笑〕好〔底声〕啊〔停底声〕。〔亲吻〕', [clip,clip2,bed],()=>0);
    assert.equal(plan.text,'你好啊。');
    assert.equal(plan.events[0].pos,0.25);
    assert.equal(plan.events[1].pos,0.5);
    assert.equal(plan.events[2].pos,0.75);
    assert.equal(mod.planStudioSpeech('〔轻笑〕你好',[clip,clip2],()=>0).events[0].clip.id,'b');
    assert.equal(mod.planStudioSpeech('〔轻笑〕【未知】你好',[]).text,'【轻笑】【未知】你好');
    assert.equal(mod.planStudioSpeech('〔响动〕你好',[]).text,'你好');
    assert.equal(mod.planStudioSpeech('〔轻笑〕'.repeat(20),[clip]).events.length,12);
    const dry=new Float32Array(1000).fill(.3), sample=new Float32Array(100).fill(.2);
    const mixed=mod.renderStudioMix(dry,[{cue:'底声',pos:0,samples:sample},{cue:'停底声',pos:.5},{cue:'轻笑',pos:.8,samples:sample}],1000);
    assert.equal(mixed.length,1000);assert.ok(mixed[50]>.3);assert.equal(mixed[600],dry[600]);assert.ok(mixed[850]>.3);
    const rawOnly=mod.renderStudioMix(new Float32Array(),[{cue:'轻笑',pos:0,samples:sample}],1000);
    assert.equal(rawOnly.length,100);const wav=mod.studioWav(mixed,1000);
    assert.equal(Buffer.from(await wav.arrayBuffer()).subarray(0,4).toString(),'RIFF');
    // Browser APIs mocked: simulate a local bank, no real network; check exact MiniMax request and caching.
    global.indexedDB={open(){const request={result:{transaction(){return {objectStore(){return {getAll(){const r={result:[clip,bed]};queueMicrotask(()=>r.onsuccess());return r;}}}}}}};queueMicrotask(()=>request.onsuccess());return request;}};
    global.OfflineAudioContext=class {async decodeAudioData(){const x=new Float32Array(4410).fill(.2);return {duration:.1,length:x.length,numberOfChannels:1,getChannelData:()=>x};}};
    let requests=0, body;
    global.fetch=async(url,opts)=>{requests++;body=JSON.parse(opts.body);return new Response(JSON.stringify({data:{audio:'010203'}}));};
    const config={provider:'Minimax',model:'speech-2.8-hd',apiKey:'mock',defaultVoice:'existing-voice',speechStudioEnabled:true};
    const local=await mod.synthesizeSpeech('〔轻笑〕',config);assert.equal(requests,0);assert.equal(local.type,'audio/wav');
    const speech=await mod.synthesizeSpeech('你〔轻笑〕好',config);assert.equal(requests,1);assert.equal(body.text,'你好');assert.equal(body.voice_setting.voice_id,'existing-voice');assert.equal(speech.type,'audio/wav');
    await mod.synthesizeSpeech('你好',config);assert.equal(requests,1,'same dry speech is reused');
    await mod.synthesizeSpeech('你好',{...config,speechStudioEnabled:false});assert.equal(requests,1,'toggling mix does not bill again');
    global.OfflineAudioContext=class {async decodeAudioData(){throw new Error('decode failure');}};
    const fallback=await mod.synthesizeSpeech('你〔轻笑〕好',config);assert.equal(fallback.type,'audio/mpeg');assert.equal(requests,1,'mix failure never regenerates');
    console.log('PASS: local tags, fallback, rotation, background stop, WAV, local-only effect, current MiniMax voice, deduplication, disabled/failure behavior; no paid calls.');
})().catch(e=>{console.error(e);process.exit(1)});
