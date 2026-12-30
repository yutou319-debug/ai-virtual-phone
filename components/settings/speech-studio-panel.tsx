"use client";
import { useEffect, useState, useRef } from "react";
import { Toggle } from "@/components/ui/form";
import type { VoiceApiConfig } from "@/lib/settings-types";
import { STUDIO_CUES, autoStudioCueSet, listStudioClips, importStudioClip, deleteStudioClip, type StudioClip, type StudioCue } from "@/lib/speech-studio";
import { synthesizeSpeech, playAudioBlob } from "@/lib/tts-service";

export function SpeechStudioPanel({config,onChange}:{config:VoiceApiConfig;onChange:(updates:Partial<VoiceApiConfig>)=>void}) {
    const [clips,setClips]=useState<StudioClip[]>([]);
    const [cue,setCue]=useState<StudioCue>("轻笑");
    const selected=autoStudioCueSet(config.speechStudioAutoCues);
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState("");
    const [text,setText]=useState("〔轻笑〕你来了。〔呼气〕今天过得怎么样？");
    const stop=useRef<(()=>void)|null>(null);
    useEffect(()=>{
        let active=true;
        listStudioClips().then(items=>{if(active)setClips(items);}).catch(()=>{if(active)setError("当前浏览器无法访问本地素材库");});
        return ()=>{active=false;stop.current?.();};
    },[]);
    const run=async (fn:()=>Promise<void>)=>{
        if(busy)return;
        setBusy(true);setError("");
        try{await fn();}catch(e){setError(e instanceof Error?e.message:String(e));}
        finally{setBusy(false);}
    };
    const preview=async (blob:Blob)=>{
        stop.current?.();
        const playback=playAudioBlob(blob);
        stop.current=playback.abort;
        await playback.promise;
        if(stop.current===playback.abort)stop.current=null;
    };
    return <div className="flex flex-col gap-2">
        <div className="ui-toggle-row">
            <span className="menu-label font-medium">Float 语音工作室（素材混音）</span>
            <Toggle checked={config.speechStudioEnabled===true} onChange={v=>onChange({speechStudioEnabled:v})}/>
        </div>
        <p className="menu-desc px-1">保留当前 MiniMax 音色。素材仅存于此设备浏览器；不会上传或同步到云端。可随时关闭。</p>
        {config.speechStudioEnabled && <div className="flex flex-col gap-3 p-2">
            <div className="ui-toggle-row">
                <span className="menu-label font-medium">智能音效（随语境自动添加）</span>
                <Toggle checked={config.speechStudioAuto===true} onChange={v=>onChange({speechStudioAuto:v})}/>
            </div>
            <p className="menu-desc">现有聊天模型可根据上下文自行标记音效，未标记的实际台词也可在本机识别笑意、叹气、放松等；每段最多两种自动音效，不添加额外模型请求。有显式标记时以标记为准。无明显线索时保持原声。</p>
            {config.speechStudioAuto && <div className="flex flex-col gap-2">
                <label className="menu-label">允许自动使用的音效（可多选）</label>
                <div className="flex flex-wrap gap-2">
                    {STUDIO_CUES.map(c=><button key={c} type="button" aria-pressed={selected.has(c)}
                        className={`rounded-full border px-3 py-1.5 text-sm transition-colors ${selected.has(c)?"bg-blue-500 border-blue-500 text-white":"border-current opacity-60"}`}
                        onClick={()=>{const next=new Set(selected);if(next.has(c))next.delete(c);else next.add(c);onChange({speechStudioAutoCues:STUDIO_CUES.filter(e=>next.has(e))});}}>{c}</button>)}
                </div>
                <div className="flex flex-wrap gap-2">
                    <button type="button" className="ui-btn ui-btn-soft-action" onClick={()=>onChange({speechStudioAutoCues:[...STUDIO_CUES]})}>全选</button>
                    <button type="button" className="ui-btn ui-btn-soft-action" onClick={()=>onChange({speechStudioAutoCues:[]})}>全不选</button>
                    <button type="button" className="ui-btn ui-btn-soft-action" onClick={()=>onChange({speechStudioAutoCues:undefined})}>恢复默认</button>
                </div>
                <p className="menu-desc">这里仅控制自动音效；手动标记仍可使用全部类别。智能模式接管旧版自动轻笑与叹气，避免重复。</p>
                <button type="button" className="ui-btn ui-btn-soft-action" onClick={()=>setText("哈哈，真好笑。呼，终于忙完了。")}>填入智能试听例句</button>
            </div>}
            <label className="menu-label">素材音量 {Math.round((config.speechStudioGain??0.7)*100)}%</label>
            <input type="range" min="0" max="1" step="0.05" value={config.speechStudioGain??0.7} onChange={e=>onChange({speechStudioGain:Number(e.target.value)})}/>
            <label className="menu-label">素材类别（仅上传分类）</label>
            <select className="ui-select" value={cue} onChange={e=>setCue(e.target.value as StudioCue)}>
                {STUDIO_CUES.map(c=><option key={c} value={c}>{c}</option>)}
            </select>
            <label className="menu-desc">选择有使用权的 MP3、WAV 或其他浏览器可解码音频（每条不超过 8 秒、2 MB；每类最多 16 条）。</label>
            <input type="file" multiple accept="audio/*,.wav,.mp3,.m4a,.ogg,.flac" disabled={busy} onChange={e=>{
                const files=Array.from(e.target.files??[]);e.target.value="";
                if(files.length)void run(async()=>{
                    const failures:string[]=[];
                    for(const file of files)try{await importStudioClip(cue,file);}catch(e){failures.push(file.name+"："+(e instanceof Error?e.message:String(e)));}
                    setClips(await listStudioClips());
                    if(failures.length)throw new Error(failures.join("；"));
                });
            }}/>
            <div className="flex flex-col gap-1">
                {clips.filter(c=>c.cue===cue).map(clip=><div key={clip.id} className="flex items-center gap-2">
                    <span className="menu-desc flex-1 min-w-0 truncate">{clip.name} ({clip.duration.toFixed(1)}s)</span>
                    <button type="button" className="ui-btn ui-btn-soft-action" disabled={busy} onClick={()=>void run(()=>preview(clip.blob))}>试听</button>
                    <button type="button" className="ui-btn ui-btn-soft-action" disabled={busy} onClick={()=>void run(async()=>{await deleteStudioClip(clip.id);setClips(await listStudioClips());})}>删除</button>
                </div>)}
                {!clips.some(c=>c.cue===cue)&&<p className="menu-desc">尚无素材。</p>}
            </div>
            <label className="menu-label">混音试读</label>
            <textarea className="ui-input w-full" rows={3} value={text} maxLength={4000} onChange={e=>setText(e.target.value)} />
            <div className="flex gap-2">
                <button type="button" className="ui-btn ui-btn-soft-action" disabled={busy||!text.trim()} onClick={()=>void run(async()=>{
                    const blob=await synthesizeSpeech(text,config);
                    if(!blob)throw new Error("没有可播放的语音或素材");
                    await preview(blob);
                })}>{busy?"处理中…":"合成试听"}</button>
                <button type="button" className="ui-btn ui-btn-soft-action" onClick={()=>stop.current?.()}>停止</button>
            </div>
            <p className="menu-desc">只写 〔{cue}〕 可试听已导入素材，无需合成语音；普通文字试读使用 MiniMax 额度。无素材时轻笑、叹气等由支持的 MiniMax 模型处理，其他音效省略。〔底声〕、〔水声〕循环至 〔停底声〕 或句末。长于 30 秒的语音保留原声以避免手机内存压力。标记位置按文字比例估算，混音使用 WAV，已有语音不追溯修改。</p>
            {error&&<p className="menu-desc text-red-600" role="alert">{error}</p>}
        </div>}
    </div>;
}
