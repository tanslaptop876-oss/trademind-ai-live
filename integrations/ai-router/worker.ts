/** Shared AI router starter. Deploy separately as Cloudflare Worker.
 * Secrets: ROUTER_TOKEN and provider API keys. Never expose them in frontend.
 * Generates drafts only; does not commit or deploy generated code.
 */
export interface Env {
 ROUTER_TOKEN:string; GEMINI_API_KEY?:string; DEEPSEEK_API_KEY?:string;
 NVIDIA_API_KEY?:string; NVIDIA_MODEL?:string; NVIDIA_VIDEO_MODEL?:string;
 GROQ_API_KEY?:string; OPENROUTER_API_KEY?:string;
 GEMINI_MODEL?:string; DEEPSEEK_MODEL?:string; GROQ_MODEL?:string; OPENROUTER_MODEL?:string;
}
type Provider="gemini"|"deepseek"|"groq"|"openrouter"|"nvidia";
const providers:Provider[]=["gemini","deepseek","groq","openrouter","nvidia"];
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json","cache-control":"no-store"}});
const config=(env:Env,p:Provider)=>{
 switch(p){
 case "nvidia":return {key:env.NVIDIA_API_KEY,model:env.NVIDIA_MODEL||"nvidia/nemotron-3.5-bolt-e4b",url:"https://integrate.api.nvidia.com/v1/chat/completions"};
 case "gemini":return {key:env.GEMINI_API_KEY,model:env.GEMINI_MODEL||"gemini-2.5-flash",url:""};
 case "deepseek":return {key:env.DEEPSEEK_API_KEY,model:env.DEEPSEEK_MODEL||"deepseek-chat",url:"https://api.deepseek.com/chat/completions"};
 case "groq":return {key:env.GROQ_API_KEY,model:env.GROQ_MODEL||"llama-3.3-70b-versatile",url:"https://api.groq.com/openai/v1/chat/completions"};
 case "openrouter":return {key:env.OPENROUTER_API_KEY,model:env.OPENROUTER_MODEL||"openrouter/auto",url:"https://openrouter.ai/api/v1/chat/completions"};
 }
};
async function generate(env:Env,p:Provider,task:string,project:string,route?:string,video?:string){
 const c=config(env,p);if(!c.key)throw new Error("NOT_CONFIGURED");
 if(video)c.model=env.NVIDIA_VIDEO_MODEL||"nvidia/nemotron-3-nano-omni-30b-a3b-reasoning";
 const instructions=route==="marketing.caption"
   ?"Draft a Bengali social caption. Use only supplied business facts."
   :route==="marketing.video_analysis"
   ?"Describe the clip hook, pacing and visuals. Suggest an original reel brief."
   :route==="trade.explain_signal"
   ?"Explain the scanner result in plain language. Do not output prices, replacement signals, or trading instructions. The app displays the original values separately."
   :"Provide reviewable code suggestions only; never claim code was tested, committed, or deployed.";
 const prompt=`Project: ${project}\nTask: ${task}\n${instructions}`;
 const gemini=p==="gemini";
 const url=gemini?`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(c.model)}:generateContent`:c.url;
 const body=gemini?{contents:[{parts:[{text:prompt}]}],generationConfig:{maxOutputTokens:4096}}:{model:c.model,messages:[{role:"user",content:video?[{type:"text",text:prompt},{type:"video_url",video_url:{url:video}}]:prompt}],max_tokens:4096};
 const ctrl=new AbortController();const timer=setTimeout(()=>ctrl.abort(),30000);
 try{
 const res=await fetch(url,{method:"POST",headers:gemini?{"content-type":"application/json","x-goog-api-key":c.key}:{"content-type":"application/json",authorization:`Bearer ${c.key}`},body:JSON.stringify(body),signal:ctrl.signal});
 if(!res.ok)throw new Error(`PROVIDER_HTTP_${res.status}`);
 const data:any=await res.json();
 const output=gemini?(data.candidates?.[0]?.content?.parts||[]).map((v:any)=>v.text||"").join("\n"):data.choices?.[0]?.message?.content;
 if(typeof output!=="string"||!output.trim())throw new Error("EMPTY_OUTPUT");
 return {provider:p,model:c.model,output,status:"draft_requires_review"};
 }finally{clearTimeout(timer)}
}
export default {async fetch(request:Request,env:Env):Promise<Response>{
 const url=new URL(request.url);
 if(url.pathname==="/health"&&request.method==="GET")return reply({ok:true,service:"multi-ai-router",providers:providers.map(p=>({name:p,configured:!!config(env,p).key}))});
 if(url.pathname!=="/api/ai/generate"||request.method!=="POST")return reply({error:"Not found"},404);
 if(!env.ROUTER_TOKEN||request.headers.get("authorization")!==`Bearer ${env.ROUTER_TOKEN}`)return reply({error:"Unauthorized"},401);
 let data:any;
 try{
   const raw=await request.text();
   if(raw.length>1400000)return reply({error:"Request too large"},413);
   data=JSON.parse(raw);
 }catch{return reply({error:"Invalid JSON"},400)}
 if(typeof data?.task!=="string"||!data.task.trim()||data.task.length>12000)return reply({error:"Invalid task"},400);
 if(!["TradeMind","MarketingMind"].includes(data.project))return reply({error:"Invalid project"},400);
 const selected=data.provider||"auto";
 if(selected!=="auto"&&!providers.includes(selected))return reply({error:"Invalid provider"},400);
 const route=data.route;
 const marketing=route==="marketing.caption"||route==="marketing.video_analysis";
 const trade=route==="trade.explain_signal";
 if(route!==undefined&&!(marketing&&data.project==="MarketingMind"||trade&&data.project==="TradeMind"))
   return reply({error:"Invalid route for project"},400);
 let video:string|undefined;
 if(route==="marketing.video_analysis"){
   if(selected!=="auto"&&selected!=="nvidia")return reply({error:"Video analysis requires NVIDIA"},400);
   if(typeof data.video!=="string"||!/^data:video\/mp4;base64,[A-Za-z0-9+/]+={0,2}$/.test(data.video))
     return reply({error:"Provide an approved MP4 clip as a base64 data URI"},400);
   video=data.video;
 }
 let signal;
 if(trade){
   const s=data.signal;
   if(!s||!["BUY","SELL","WAIT"].includes(s.side)||
     (s.side!=="WAIT"&&![s.entry,s.stopLoss,s.target].every(v=>typeof v==="number"&&Number.isFinite(v)&&v>0)))
     return reply({error:"Provide a valid scanner signal"},400);
   signal=s.side==="WAIT"?{side:s.side}:{side:s.side,entry:s.entry,stopLoss:s.stopLoss,target:s.target};
 }
 const choices:Provider[]=video?["nvidia"]:selected==="auto"?(route?["nvidia","gemini"]:providers):[selected];
 const errors:string[]=[];
 for(const p of choices){if(!config(env,p).key){errors.push(p+":not_configured");continue}
 try{return reply({...await generate(env,p,signal?data.task+"\nScanner result: "+JSON.stringify(signal):data.task,data.project,route,video),...(signal?{signal}:{})})}catch(e){errors.push(p+":"+String(e instanceof Error?e.message:e))}}
 return reply({error:"No provider succeeded",attempts:errors},502);
}};
