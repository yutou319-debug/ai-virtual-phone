// Adapted from Float-API's engine.py / studio.py (AGPL-3.0-only).
// Sound banks are device-local. Only dry text ever reaches the configured MiniMax API.
export const STUDIO_CUES = ["轻笑", "笑声", "吸气", "呼气", "叹气", "喘息", "耳语", "亲吻", "响动", "水声", "底声"] as const;
export type StudioCue = typeof STUDIO_CUES[number];
export interface StudioClip { id: string; cue: StudioCue; name: string; blob: Blob; duration: number; }
type EventCue = StudioCue | "停底声";
export interface StudioEvent { cue: EventCue; pos: number; clip?: StudioClip; }
export interface StudioPlan { text: string; events: StudioEvent[]; }
const aliases: Record<string, EventCue> = {
    chuckle:"轻笑", chuckles:"轻笑", laughs:"笑声", inhale:"吸气", inhales:"吸气",
    exhale:"呼气", exhales:"呼气", breath:"吸气", "换气":"吸气", sighs:"叹气",
    panting:"喘息", whispers:"耳语", kiss:"亲吻", hit:"响动", wet:"水声", bed:"底声", dry:"停底声",
};
const native: Partial<Record<StudioCue,string>> = { "轻笑":"轻笑", "笑声":"笑声", "吸气":"吸气", "呼气":"呼气", "叹气":"叹气" };
const cues = /〔([^〔〕\n]{1,30})〕|【([^【】\n]{1,30})】|\[([^\[\]\n]{1,30})\]|（([^（）\n]{1,30})）|\(([^()\n]{1,30})\)/g;
const lastByCue = new Map<StudioCue,string>();
function cueFor(raw: string): EventCue | undefined {
    const key = raw.trim().toLowerCase();
    return key === "停底声" || (STUDIO_CUES as readonly string[]).includes(key)
        ? key as EventCue : Object.prototype.hasOwnProperty.call(aliases, key) ? aliases[key] : undefined;
}
const countText = (text: string) => Array.from(text.replace(/\[[^\]]+\]|【[^】]+】|\([^()]+\)|\s/g, "")).length;
export function planStudioSpeech(text: string, clips: StudioClip[], choose: () => number = Math.random): StudioPlan {
    let out = "", start = 0;
    const pending: {cue: EventCue; at: number; clip?: StudioClip}[] = [];
    for (const match of text.matchAll(cues)) {
        const cue = cueFor(match.slice(1).find(v => v != null) || "");
        if (!cue) continue;
        out += text.slice(start, match.index);
        start = match.index! + match[0].length;
        if (cue === "停底声") {
            if (pending.length < 12) pending.push({ cue, at: countText(out) });
            continue;
        }
        const bank = clips.filter(c => c.cue === cue);
        const available = bank.filter(c => c.id !== lastByCue.get(cue));
        const pool = available.length ? available : bank;
        const clip = pool[Math.min(pool.length - 1, Math.max(0, Math.floor(choose() * pool.length)))];
        if (clip && pending.length < 12) {
            lastByCue.set(cue, clip.id);
            pending.push({ cue, at: countText(out), clip });
        } else if (native[cue]) {
            // Existing MiniMax 2.8 native-tags logic handles fallback; older models strip the cue.
            out += "【" + native[cue] + "】";
        }
        // Unsupported effect without a clip: omit rather than read its name aloud.
    }
    out += text.slice(start);
    const len = Math.max(1, countText(out.replace(/【[^】]+】/g,"")));
    return { text: out.trim(), events: pending.map(e => ({ cue:e.cue, clip:e.clip, pos: Math.min(1,e.at/len) })) };
}
// Context mode: infer only from the spoken line, with no new network requests.
// Keep explicitly marked lines authoritative, and don't guess in quotations,
// hypothetical speech, or instructions to somebody else.
export const DEFAULT_AUTO_STUDIO_CUES: readonly StudioCue[] = ["轻笑","笑声","吸气","呼气","叹气"];
export function autoStudioCueSet(selected?: readonly string[]): Set<StudioCue> {
    return new Set(STUDIO_CUES.filter(c => (selected ?? DEFAULT_AUTO_STUDIO_CUES).includes(c)));
}
const autoMarker = /〔自动音效[：:]([^〔〕\n]{1,20})〕/g;
export function stripAutoStudioMarkers(text: string): string {
    return text.replace(autoMarker,"");
}
// Uses the current chat model's existing conversation context and response.
// It never starts a second request, and sends only effect names, not audio.
export function studioContextPrompt(selected: readonly string[] | undefined, isCall: boolean): string {
    const names=[...autoStudioCueSet(selected)];
    if (!names.length) return "";
    const target=isCall?"本轮实际要说出口的台词":"仅在你本来就要发语音条时的语音正文（不要在普通文字消息中使用，也不要因此改为发送语音）";
    return `【语音工作室】根据当前对话情境自然选择音效。在${target}中，若确有合适的声音动作，可在相应位置插入〔自动音效:名称〕，名称仅限：${names.join("、")}。最多两个不同音效，不要重复笑声或连续喘气。大多数普通台词不需要任何音效，严肃或需要安静的内容不乱加；不要将他人动作、引用、假设或过去发生的声音当成自己当前动作。这些标记只是合成控制符（不是动作描写），保持原有回复格式和角色，不解释标记，不用标记代替句子。`;
}
export function applyAutoStudioMarkers(text: string, selected: ReadonlySet<StudioCue>): string {
    const hasManual=[...text.matchAll(cues)].some(m=>cueFor(m.slice(1).find(v=>v!=null)||""));
    const used=new Set<StudioCue>();
    let last=-100;
    return text.replace(autoMarker,(whole,name:string,offset:number)=>{
        const cue=cueFor(name);
        if(hasManual||!cue||cue==="停底声"||!selected.has(cue)||used.size>=2||used.has(cue)||offset-last<5) return "";
        if ((cue==="轻笑"||cue==="笑声")&&(used.has("轻笑")||used.has("笑声"))) return "";
        used.add(cue);last=offset+whole.length;return "〔"+cue+"〕";
    });
}
type AutoRule = { cue: StudioCue; pattern: RegExp; replace?: boolean };
const autoRules: AutoRule[] = [
    {cue:"笑声",pattern:/[（(](?:忍不住|突然|不由得)?(?:大笑|笑出声|笑了起来)[）)]/g,replace:true},
    {cue:"轻笑",pattern:/[（(](?:轻轻|低低|温柔地|忍不住)?(?:笑了笑|笑了一声|笑出一声|笑着|轻笑|低笑)[）)]/g,replace:true},
    {cue:"叹气",pattern:/[（(](?:轻轻|无奈地|深深|长长地)?(?:叹了口气|叹了气|叹息|叹气)[）)]/g,replace:true},
    {cue:"吸气",pattern:/[（(](?:轻轻|深深|缓缓)?(?:吸了口气|吸一口气|深呼吸|吸气)[）)]/g,replace:true},
    {cue:"呼气",pattern:/[（(](?:轻轻|缓缓|长长地)?(?:呼了口气|吐了口气|松了口气|呼气)[）)]/g,replace:true},
    {cue:"喘息",pattern:/[（(](?:微微|轻轻|有些)?(?:喘着气|喘了口气|气喘吁吁)[）)]/g,replace:true},
    {cue:"耳语",pattern:/[（(](?:压低声音|凑近耳边|小声说|轻声耳语)[）)]/g,replace:true},
    {cue:"亲吻",pattern:/[（(](?:轻轻)?(?:亲了一下|亲了亲|亲一口|吻了一下)[）)]/g,replace:true},
    {cue:"响动",pattern:/[（(](?:传来一声响动|门响了一声|敲门声响起)[）)]/g,replace:true},
    {cue:"水声",pattern:/[（(](?:传来水声|水声响起|水流声响起)[）)]/g,replace:true},
    {cue:"底声",pattern:/[（(](?:背景音响起|环境音响起)[）)]/g,replace:true},
    {cue:"笑声",pattern:/(?:^|(?<=[。！？!？\n]))\s*(?:哈哈哈+|笑死我了)(?=[，、。！？!？…\s]|$)/g},
    {cue:"轻笑",pattern:/(?:^|(?<=[。！？!？\n]))\s*(?:哈哈|嘿嘿+)(?=[，、。！？!？…\s]|$)/g,replace:true},
    {cue:"轻笑",pattern:/(?:真|也太|真的太|实在太)好笑了|(?:把我|被你)逗笑了|你可真逗/g},
    {cue:"叹气",pattern:/(?:真是|实在是)?(?:拿你没办法|真让人无奈)(?=[，。！？…\s]|$)/g},
    {cue:"叹气",pattern:/(?:^|(?<=[。！？!？\n]))\s*(?:唉|唉呀)(?=[，、。！？!？…\s]|$)/g,replace:true},
    {cue:"呼气",pattern:/(?:^|(?<=[。！？!？\n]))\s*呼(?=[，、。！？!？…\s]|$)/g,replace:true},
    {cue:"呼气",pattern:/(?:我也?终于|总算|终于)(?:忙完|结束|弄好|搞定|完成|考完|赶上|过去)了?[^。！？\n]{0,8}(?:松了口气|松口气|可以歇会儿了)/g},
];
export function inferStudioCues(text: string, selected: ReadonlySet<StudioCue>): string {
    if (text.length > 4000 || [...text.matchAll(cues)].some(m => cueFor(m.slice(1).find(v=>v!=null)||""))) return text;
    // Quotes and reported/imagined actions are intentionally left alone.
    const unsafe = /(?:[“”「」『』《》"]|不要|别(?:笑|叹气|吸气|呼气|喘气|亲吻)|没有|没在|不(?:笑|叹气|喘气)|如果|假如|比如|例如|曾经|刚才|明天|等会|他说|她说|你说|让你|要你|学会|怎么|什么意思)/;
    const hits: {start:number; end:number; cue:StudioCue; replace:boolean}[] = [];
    for (const rule of autoRules) {
        if (!selected.has(rule.cue)) continue;
        for (const m of text.matchAll(rule.pattern)) {
            const start=m.index!, end=start+m[0].length;
            // Assess the local clause, including text just before the cue.
            const prev=Math.max(text.lastIndexOf("。",start-1),text.lastIndexOf("！",start-1),text.lastIndexOf("？",start-1),text.lastIndexOf("\n",start-1));
            const suffix=text.slice(end).search(/[。！？\n]/);
            const clause=text.slice(prev+1,suffix<0?text.length:end+suffix);
            if (unsafe.test(clause) || /[“”「」『』"]/.test(text)) continue;
            hits.push({start,end,cue:rule.cue,replace:rule.replace===true});
        }
    }
    hits.sort((a,b)=>a.start-b.start||b.end-a.end);
    const used=new Set<StudioCue>();
    let out="", cursor=0, last=-100;
    for (const hit of hits) {
        if (used.size>=2 || used.has(hit.cue) || hit.start<cursor || hit.start-last<5) continue;
        // Avoid piling up laughter variants in one turn.
        if ((hit.cue==="轻笑"||hit.cue==="笑声") && (used.has("轻笑")||used.has("笑声"))) continue;
        out += text.slice(cursor,hit.start);
        if (!hit.replace) out += text.slice(hit.start,hit.end);
        out += "〔"+hit.cue+"〕";
        cursor=hit.end; last=hit.start; used.add(hit.cue);
    }
    return out+text.slice(cursor);
}

let dbPromise: Promise<IDBDatabase> | undefined;
function database(): Promise<IDBDatabase> {
    if (!dbPromise) dbPromise = new Promise<IDBDatabase>((resolve,reject) => {
        if (typeof indexedDB === "undefined") { reject(new Error("此浏览器不支持素材储存")); return; }
        const req = indexedDB.open("FloatSpeechStudioLocal", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("clips", {keyPath:"id"});
        req.onsuccess = () => {
            req.result.onversionchange = () => { req.result.close(); dbPromise = undefined; };
            resolve(req.result);
        };
        req.onerror = () => reject(req.error);
    }).catch(e => { dbPromise = undefined; throw e; });
    return dbPromise!;
}
export async function listStudioClips(): Promise<StudioClip[]> {
    const db = await database();
    return new Promise((resolve,reject) => {
        const req = db.transaction("clips").objectStore("clips").getAll();
        req.onsuccess = () => resolve(req.result as StudioClip[]);
        req.onerror = () => reject(req.error);
    });
}
async function decode(blob: Blob, sampleRate = 44100): Promise<Float32Array> {
    if (typeof OfflineAudioContext === "undefined") throw new Error("此浏览器不支持本地音频解码");
    const ctx = new OfflineAudioContext(1,1,sampleRate);
    const buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
    if (!buffer.length || !Number.isFinite(buffer.duration)) throw new Error("无法解码音频");
    const out = new Float32Array(buffer.length);
    for (let c = 0; c < buffer.numberOfChannels; c++) {
        const data = buffer.getChannelData(c);
        for (let i = 0; i < out.length; i++) out[i] += data[i] / buffer.numberOfChannels;
    }
    return out;
}
export async function importStudioClip(cue: StudioCue, file: File): Promise<StudioClip> {
    if (!STUDIO_CUES.includes(cue) || !file.size || file.size > 2*1024*1024) throw new Error("每段素材须小于 2 MB");
    const decoded = await decode(file);
    if (decoded.length > 8*44100) throw new Error("每段素材最长 8 秒");
    const clip: StudioClip = { id:crypto.randomUUID(), cue, name:file.name.slice(0,160), blob:file, duration:decoded.length/44100 };
    const db = await database();
    await new Promise<void>((resolve,reject) => {
        const tx = db.transaction("clips","readwrite"), store = tx.objectStore("clips");
        const all = store.getAll();
        all.onsuccess = () => {
            if ((all.result as StudioClip[]).filter(c => c.cue === cue).length >= 16) {
                reject(new Error("每类最多 16 条素材")); tx.abort(); return;
            }
            store.add(clip);
        };
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(tx.error ?? new Error("素材保存失败"));
    });
    return clip;
}
export async function deleteStudioClip(id: string): Promise<void> {
    const db = await database();
    await new Promise<void>((resolve,reject) => {
        const tx = db.transaction("clips","readwrite");
        tx.objectStore("clips").delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = tx.onabort = () => reject(tx.error);
    });
}
export async function prepareStudioSpeech(text: string, auto?: { enabled: boolean; selected?: readonly string[]; nativeAvailable?: boolean }): Promise<StudioPlan> {
    if (!auto?.enabled) text=stripAutoStudioMarkers(text);
    const marked = [...text.matchAll(cues)].some(m => cueFor(m.slice(1).find(v => v != null) || ""));
    if (!marked && !auto?.enabled) return {text,events:[]};
    let clips: StudioClip[] = [];
    try { clips = await listStudioClips(); } catch { /* Native cues still work if storage is unavailable. */ }
    if (auto?.enabled) {
        const selected=autoStudioCueSet(auto.selected);
        for (const cue of selected) {
            if (!clips.some(c=>c.cue===cue) && !(auto.nativeAvailable && native[cue])) selected.delete(cue);
        }
        text=applyAutoStudioMarkers(text,selected);
        text=inferStudioCues(text,selected);
    }
    return planStudioSpeech(text,clips);
}
export interface RenderEvent { cue: EventCue; pos: number; samples?: Float32Array; }
function peakOf(x: Float32Array) {
    let peak = 0; for (const value of x) peak = Math.max(peak, Math.abs(value)); return peak;
}
export function renderStudioMix(dry: Float32Array, events: RenderEvent[], rate: number, gain = 0.7): Float32Array {
    const base = dry.length, reference = Math.max(peakOf(dry), 0.08);
    if (!base) {
        // Audio-only cues work without a billed TTS call.
        const selected = events.filter(e => e.samples?.length && e.cue !== "停底声").slice(0,12);
        const result = new Float32Array(selected.reduce((total,e)=>total+e.samples!.length,0));
        let offset=0; for (const e of selected) {
            const clip=e.samples!, n=Math.min(Math.round(rate*.004), Math.floor(clip.length/2));
            for(let i=0;i<clip.length;i++) result[offset+i]=clip[i]*gain*Math.min(1,n?i/n:1,n?(clip.length-1-i)/n:1);
            offset+=clip.length;
        }
        return result;
    }
    const tracks: {at:number;samples:Float32Array; bed:boolean}[] = [];
    let total = base;
    for (const [i,e] of events.slice(0,12).entries()) {
        if (!e.samples?.length || e.cue === "停底声") continue;
        const clip = e.samples, bed = e.cue === "底声" || e.cue === "水声";
        let at = Math.floor(Math.min(1,Math.max(0,e.pos))*base);
        let length = clip.length;
        if (bed) {
            const stop = events.slice(i+1).find(x=>["底声","水声","停底声"].includes(x.cue));
            length = (stop? Math.floor(stop.pos*base):base) - at;
            if (length <= 0) continue;
        } else if (e.cue === "吸气") at = Math.max(0,at-length-Math.round(rate*0.08));
        else if (e.cue === "响动") at = Math.max(0,at-Math.round(rate*0.12));
        const samples = new Float32Array(length), p = Math.max(peakOf(clip),1e-6);
        // Relative level, fade and bounded output from the supplied studio.
        const amp = reference * gain * 10 ** ((bed?-12:-5)/20) / p;
        const fi = Math.min(Math.round(rate*(bed?0.5:0.004)), Math.floor(length/2));
        const fo = Math.min(Math.round(rate*(bed?1.4:0.004)), Math.floor(length/2));
        for(let j=0;j<length;j++) samples[j]=clip[j%clip.length]*amp*Math.min(1,fi?j/fi:1,fo?(length-1-j)/fo:1);
        tracks.push({at,samples,bed}); total=Math.max(total,at+length);
    }
    const result = new Float32Array(total); result.set(dry);
    for(const {at,samples} of tracks) for(let i=0;i<samples.length;i++) result[at+i]+=samples[i];
    return result;
}
export function studioWav(samples: Float32Array, rate: number): Blob {
    const buf = new ArrayBuffer(44 + samples.length*2), view=new DataView(buf);
    const word=(off:number,s:string)=>{for(let i=0;i<s.length;i++) view.setUint8(off+i,s.charCodeAt(i));};
    word(0,"RIFF");view.setUint32(4,buf.byteLength-8,true);word(8,"WAVE");word(12,"fmt ");
    view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);
    view.setUint32(24,rate,true);view.setUint32(28,rate*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);
    word(36,"data");view.setUint32(40,samples.length*2,true);
    const norm=Math.max(1,peakOf(samples)/0.985);
    for(let i=0;i<samples.length;i++) view.setInt16(44+i*2,Math.round(samples[i]/norm*32767),true);
    return new Blob([buf],{type:"audio/wav"});
}
export async function mixStudioSpeech(dry: Blob | null, events: StudioEvent[], gain = 0.7): Promise<Blob | null> {
    if (!events.some(e=>e.clip)) return dry;
    try {
        const rate=44100;
        const speech=dry?await decode(dry,rate):new Float32Array();
        if(speech.length>rate*30) return dry; // avoid large WAVs and mobile memory pressure
        const rendered: RenderEvent[]=[];
        for(const e of events.slice(0,12)) {
            try { rendered.push({cue:e.cue,pos:e.pos,samples:e.clip?await decode(e.clip.blob,rate):undefined}); }
            catch { /* Skip unreadable clip, retain speech. */ }
        }
        if(!rendered.some(e=>e.samples?.length)) return dry;
        const output=renderStudioMix(speech,rendered,rate,Math.max(0,Math.min(1,gain)));
        return output.length?studioWav(output,rate):dry;
    } catch { return dry; } // Mixing never triggers another paid TTS call.
}
