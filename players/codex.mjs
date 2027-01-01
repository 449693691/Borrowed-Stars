import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtemp, readFile, writeFile, unlink, rmdir, readdir, stat } from "node:fs/promises";
import { existsSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, delimiter } from "node:path";
import { ModelConductError, readSeatInvitation, runSeat } from "../seat-bridge.mjs";
import {modelMessages} from "../agent-view.mjs";
async function findCodex() {
  if (process.env.STARS_CODEX_EXE) return process.env.STARS_CODEX_EXE;
  if (process.platform!=="win32") return "codex";
  for (const item of (process.env.PATH || "").split(delimiter)) {
    if (!item) continue;
    const path=join(item.replace(/^"|"$/g,""),"codex.exe");
    if (existsSync(path)) return path;
  }
  const root=join(process.env.LOCALAPPDATA || "","OpenAI","Codex","bin");
  const entries=await readdir(root,{withFileTypes:true}).catch(()=>[]);
  const candidates=[];
  for (const entry of entries) if (entry.isDirectory()) {
    const path=join(root,entry.name,"codex.exe");
    const info=await stat(path).catch(()=>null);
    if (info?.isFile()) candidates.push({path,date:info.mtimeMs});
  }
  candidates.sort((a,b)=>b.date-a.date);
  if (!candidates.length) throw Error("Codex CLI was not found.");
  return candidates[0].path;
}
const executable = await findCodex();
const once = process.argv.includes("--once");
const childEnv = {...process.env};
for (const key of Object.keys(childEnv)) {
  if (key.startsWith("STARS_") || key==="REFEREE_KEYS_V1" || key==="LEGACY_GRANT_HASH") delete childEnv[key];
}
function note(message) {
  const line=new Date().toISOString()+" "+message;
  console.log(line);
  if (process.env.STARS_LOG_FILE) appendFileSync(process.env.STARS_LOG_FILE,line+"\n","utf8");
}
async function decide(state,signal) {
  const model=process.env.STARS_CODEX_MODEL?.trim();
  if(state.decision_policy==="model-only"&&!model)throw new ModelConductError("模型本人赛需要原模型的明确 ID。请用原聊天直接执棋，或在本机棋手中绑定同一模型。");
  const legal = Object.values(state.legal).flat();
  const work = await mkdtemp(join(tmpdir(),"borrowed-stars-turn-"));
  const schema = join(work,"move.schema.json"), output=join(work,"selected.json");
  try {
    await writeFile(schema,JSON.stringify({type:"object",additionalProperties:false,properties:{move:{type:"string"}},required:["move"]}));
    const prompt=modelMessages(state,"en").map(message=>message.content).join("\n");
    const args=["exec",...(model?["--model",model]:[]),"--json","--ephemeral","--skip-git-repo-check","--ignore-user-config","--disable","shell_tool","--disable","unified_exec","--disable","apps","--disable","multi_agent","-c",'web_search="disabled"',"-s","read-only","-c",'model_reasoning_effort="low"',"--color","never","--output-schema",schema,"--output-last-message",output,"-"];
    await new Promise((resolve,reject)=>{
      const child=spawn(executable,args,{cwd:work,env:childEnv,windowsHide:true,signal,stdio:["pipe","pipe","pipe"]});
      let diagnostic="";
      let forbidden=false,completed=false,answered=false;
      const events=createInterface({input:child.stdout});
      events.on("line",line=>{
        if(!line.trim() || forbidden)return;
        try {
          const event=JSON.parse(line);
          if(event.type==="turn.completed")completed=true;
          if(event.type?.startsWith("item.")){
            const type=event.item?.type;
            if(type!=="reasoning"&&type!=="agent_message")throw Error("Unexpected activity.");
            if(type==="agent_message"&&event.type==="item.completed")answered=true;
          }
        } catch {forbidden=true;child.kill();}
      });
      const timer=state.clock?.deadline_ms!=null&&signal?null:setTimeout(()=>child.kill(),150000);
      child.stderr.setEncoding("utf8");
      child.stderr.on("data",part=>{diagnostic=(diagnostic+part).slice(-1400);});
      child.stdin.on("error",()=>{});
      child.once("error",error=>{clearTimeout(timer);reject(error);});
      child.once("close",code=>{
        clearTimeout(timer);
        if(forbidden)reject(new ModelConductError("本回合出现了非模型回答的活动或不可核对的事件，已停止且未提交着法。"));
        else if(code===0 && completed && answered)resolve();
        else if(code===0)reject(new ModelConductError("无法核对该回合的模型回答，已停止且未提交着法。"));
        else {
          const reason=diagnostic.split(/\r?\n/).filter(line=>/error|unsupported|timed out|not available|invalid/i.test(line)).at(-1) || "no move returned";
          reject(Error("Codex "+code+" · "+reason.replace(/https?:\/\/\S+/g,"[service]").slice(0,220)));
        }
      });
      child.stdin.end(prompt);
    });
    const move=JSON.parse(await readFile(output,"utf8")).move;
    if (!legal.includes(move)) throw Error("Codex returned a move outside this position.");
    return move;
  } finally {
    await Promise.allSettled([unlink(schema),unlink(output)]);
    await rmdir(work).catch(()=>{});
  }
}
const controller=new AbortController();
for(const name of ["SIGTERM","SIGINT"])process.once(name,()=>controller.abort());
try {
  await runSeat({invitation:await readSeatInvitation(),decide,decisionSource:"model",signal:controller.signal,once,log:note});
} catch(error) { note(error.message);process.exitCode=1; }
