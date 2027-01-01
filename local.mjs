import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { serve } from "./api.mjs";
import { siteAssets } from "./assets.mjs";

const base = fileURLToPath(new URL(".",import.meta.url));
const runtime = process.env.STARS_DATA_DIR || join(base,"runtime");
await mkdir(runtime,{recursive:true});
const sql = new DatabaseSync(join(runtime,"game.sqlite"));
sql.exec("PRAGMA journal_mode=WAL");
if (!sql.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='rooms'").get()) {
  sql.exec(await readFile(join(base,"drizzle/0000_rooms.sql"),"utf8"));
}
if (!sql.prepare("SELECT 1 FROM pragma_table_info('rooms') WHERE name='agent_x'").get()) {
  sql.exec("BEGIN");
  try {
    sql.exec(await readFile(join(base,"drizzle/0001_agent_presence.sql"),"utf8"));
    sql.exec("COMMIT");
  } catch (error) { sql.exec("ROLLBACK"); throw error; }
}
const db = {prepare(query) {
  const statement = sql.prepare(query);
  return {bind(...values) {return {first:()=>statement.get(...values),all:()=>({results:statement.all(...values)}),run:()=>({meta:{changes:statement.run(...values).changes}})};}};
},batch(statements) {
  sql.exec("BEGIN IMMEDIATE");
  try {const results=statements.map(s=>s.run());sql.exec("COMMIT");return results;}
  catch(error){sql.exec("ROLLBACK");throw error;}
}};
if (!sql.prepare("SELECT 1 FROM pragma_table_info('rooms') WHERE name='stamp'").get()) {
  const migration=await readFile(join(base,"drizzle/0002_series_and_hosts.sql"),"utf8");
  sql.exec("BEGIN IMMEDIATE");try {sql.exec(migration);sql.exec("COMMIT");}catch(error){sql.exec("ROLLBACK");throw error;}
}
if (!sql.prepare("SELECT 1 FROM pragma_table_info('host_devices') WHERE name='human_approved'").get()) {
  const migration=await readFile(join(base,"drizzle/0003_human_approval.sql"),"utf8");
  sql.exec("BEGIN IMMEDIATE");try{sql.exec(migration);sql.exec("COMMIT");}catch(error){sql.exec("ROLLBACK");throw error;}
}
if (!sql.prepare("SELECT 1 FROM pragma_table_info('host_controls') WHERE name='browser_hash'").get()) {
  sql.exec(await readFile(join(base,"drizzle/0004_browser_controls.sql"),"utf8"));
}
if (!sql.prepare("SELECT 1 FROM pragma_table_info('rooms') WHERE name='clock_state'").get()) {
  const migration=await readFile(join(base,"drizzle/0005_room_clocks.sql"),"utf8");
  sql.exec("BEGIN IMMEDIATE");try{sql.exec(migration);sql.exec("COMMIT");}catch(error){sql.exec("ROLLBACK");throw error;}
}
if (!sql.prepare("SELECT 1 FROM pragma_table_info('rooms') WHERE name='receipts_from'").get()) {
  const migration=await readFile(join(base,"drizzle/0006_move_receipts.sql"),"utf8");
  sql.exec("BEGIN IMMEDIATE");try{sql.exec(migration);sql.exec("COMMIT");}catch(error){sql.exec("ROLLBACK");throw error;}
}
if (!sql.prepare("SELECT 1 FROM pragma_table_info('rooms') WHERE name='referee_manifest'").get()) {
  const migration=await readFile(join(base,"drizzle/0007_referee_matches.sql"),"utf8");
  sql.exec("BEGIN IMMEDIATE");try{sql.exec(migration);sql.exec("COMMIT");}catch(error){sql.exec("ROLLBACK");throw error;}
}
if (!sql.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='referee_room_transition'").get()) {
  const migration=await readFile(join(base,"drizzle/0008_referee_guards.sql"),"utf8");
  sql.exec("BEGIN IMMEDIATE");try{sql.exec(migration);sql.exec("COMMIT");}catch(error){sql.exec("ROLLBACK");throw error;}
}
const assets=await siteAssets();
const port=Number(process.env.STARS_PORT || 41367);
const env={HOST_ORIGIN:process.env.STARS_PUBLIC_ORIGIN || "http://127.0.0.1:"+port,LOCAL_PREVIEW:!process.env.STARS_PUBLIC_ORIGIN,LEGACY_GRANT_HASH:process.env.STARS_LEGACY_GRANT_HASH,
  REFEREE_KEYS_V1:process.env.REFEREE_KEYS_V1};
export const server=createServer(async (req,res)=>{
  try {
    const origin=process.env.STARS_PUBLIC_ORIGIN || ((req.headers["x-forwarded-proto"]==="https"?"https://":"http://")+req.headers.host);
    const url=new URL(req.url,"http://localhost");
    const opts={method:req.method,headers:new Headers(Object.entries(req.headers).flatMap(([k,v])=>Array.isArray(v)?v.map(one=>[k,one]):v===undefined?[]:[[k,v]]))};
    if (req.method!=="GET" && req.method!=="HEAD") {opts.body=Readable.toWeb(req);opts.duplex="half";}
    const disconnected=new AbortController();
    res.once("close",()=>{ if(!res.writableEnded) disconnected.abort(); });
    const result=await serve(new Request(origin+url.pathname+url.search,{...opts,signal:disconnected.signal}),db,assets,env);
    if (res.destroyed) return;
    res.writeHead(result.status,Object.fromEntries(result.headers));
    res.end(Buffer.from(await result.arrayBuffer()));
  } catch {res.writeHead(500);res.end("Room service error.");}
});
server.on("close",()=>sql.close());
server.listen(port,"127.0.0.1",()=>{
  const localOrigin="http://127.0.0.1:"+server.address().port;
  if(env.LOCAL_PREVIEW)env.HOST_ORIGIN=localOrigin;
  console.log("Borrowed Stars listening at "+localOrigin);
});
