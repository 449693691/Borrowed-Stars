import {generateRegistrationOptions,generateAuthenticationOptions,verifyRegistrationResponse,verifyAuthenticationResponse} from "@simplewebauthn/server";
import {GameError,randomHex,hash,smallJson} from "./http.mjs";
import {fetchRoom,version,createRoom,view,configure,modelAction,verifiedReset,seatFor,bearer,requireOpenRoom} from "./series.mjs";
import {authorizeReferee,createReferee,stopReferee} from "./referee.mjs";

const denied=(message="此操作需要本房间独立的房主权限。")=>new GameError(403,message);
const invalid=()=>new GameError(403,"设备验证无效、已用过或已过期，请重新验证。");
const b64=bytes=>btoa(Array.from(bytes,b=>String.fromCharCode(b)).join("")).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const bytes=s=>Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")),c=>c.charCodeAt(0));
const handle=host=>Uint8Array.from(host.match(/../g),h=>parseInt(h,16));
function privateJson(data,status=200,cookie=null) {
  const headers={"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","Vary":"Cookie, Origin","Referrer-Policy":"no-referrer"};
  if(cookie)headers["Set-Cookie"]=cookie;
  return new Response(JSON.stringify(data),{status,headers});
}
function cookieName(origin){return origin.startsWith("https://")?"__Host-BSOrganizer":"BSOrganizerLocal";}
function sessionCookie(origin,key){return cookieName(origin)+"="+key+"; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000"+(origin.startsWith("https://")?"; Secure":"");}
async function device(db,request,origin,create=false,fresh=false) {
  const name=cookieName(origin);
  const cookie=(request.headers.get("cookie")||"").split(";").map(v=>v.trim()).find(v=>v.startsWith(name+"="));
  let key=cookie?.slice(name.length+1),record,sessionHash;
  if(/^[a-f0-9]{64}$/.test(key||"")){
    sessionHash=await hash(key);
    record=await db.prepare("SELECT d.* FROM host_sessions s JOIN host_devices d ON d.id=s.host_id WHERE s.id=?").bind(sessionHash).first();
    const control=request.headers.get("x-bs-organizer")||"";
    if(record&&/^[a-f0-9]{64}$/.test(control)){
      const active=await db.prepare("SELECT d.* FROM host_controls c JOIN host_devices d ON d.id=c.host_id WHERE c.id=? AND c.browser_hash=?").bind(await hash(control),sessionHash).first();
      if(active)record=active;
    }
  }
  if((record&&!fresh)||!create)return {record,cookie:null,sessionHash};
  const sharedBrowser=!!record;
  if(!sharedBrowser){key=randomHex(32);sessionHash=await hash(key);}
  const id=randomHex(32),admin=randomHex(32);
  const inserts=[db.prepare("INSERT INTO host_devices(id) VALUES(?)").bind(id),
    db.prepare("INSERT INTO host_controls(id,host_id,browser_hash) VALUES(?,?,?)").bind(await hash(admin),id,sessionHash)];
  if(!sharedBrowser)inserts.push(db.prepare("INSERT INTO host_sessions(id,host_id) VALUES(?,?)").bind(sessionHash,id));
  await db.batch(inserts);
  return {record:{id,counter:0},cookie:sharedBrowser?null:sessionCookie(origin,key),admin,sessionHash};
}
async function hasControl(db,request,host) {
  const admin=request.headers.get("x-bs-organizer")||"";
  return !!host && /^[a-f0-9]{64}$/.test(admin) && !!await db.prepare("SELECT 1 AS ok FROM host_controls WHERE id=? AND host_id=?").bind(await hash(admin),host.id).first();
}
function owner(row,host){if(!host||row.host_id!==host.id)throw denied();}
function ensureTopLevel(response,origin) {
  try {
    const data=JSON.parse(new TextDecoder().decode(bytes(response.response.clientDataJSON)));
    if(data.crossOrigin===true || (data.topOrigin && data.topOrigin!==origin))throw invalid();
  }catch{throw invalid();}
}
async function grantFor(db,host,raw,env,rootOnly=false) {
  if(typeof raw!=="string"||!/^[a-f0-9]{64}$/.test(raw))throw denied("需要人类房主的专用授权邀请。");
  const digest=await hash(raw);
  if(env.LEGACY_GRANT_HASH && digest===env.LEGACY_GRANT_HASH){
    const bound=await db.prepare("SELECT id FROM host_devices WHERE legacy_grant=?").bind(digest).first();
    if(bound&&bound.id!==host.id)throw denied("这份所有者授权已绑定其他设备。");
    return {digest,root:true};
  }
  if(!rootOnly) {
    const valid=await db.prepare("SELECT 1 AS ok FROM human_grants WHERE id=? AND used_by IS NULL AND expires>=?").bind(digest,Date.now()).first();
    if(valid)return {digest,root:false};
  }
  throw denied("人类房主授权无效、已用过或已过期。");
}
async function makeChallenge(db,host,input,request,origin,env) {
  const action=input.action,rpID=new URL(origin).hostname;
  let row=null,grantHash=null;
  if(action==="register"){
    if(host.credential_id)throw new GameError(409,"房主设备已登记。");
  }else if(action!=="recover"){
    if(!host.credential_id)throw denied("请先登记房主设备。");
    if(action==="legacy"||action==="human"){
      const grant=await grantFor(db,host,input.grant,env,action==="legacy");
      if(grant.root!==(action==="legacy"))throw denied("授权类型不匹配。");grantHash=grant.digest;
    }else if(action==="issue"){
      if(!host.legacy_grant || !host.human_approved)throw denied("只有已验证的站点所有者可以签发人类房主邀请。");
    }else if(action==="claim" || action==="reset"){
      row=await fetchRoom(db,input.room);
      requireOpenRoom(row);
      if(action==="reset"){
        owner(row,host);if(!host.human_approved)throw denied("请先启用独立的人类房主授权。");
      }
      else {
        if(row.host_id || !host.human_approved)throw denied("请先启用人类房主管理。");
        const seat=await seatFor(row,bearer(request));
        if(!host.legacy_grant && await seatFor(row,input.other_seat_key)===seat)throw denied("认领旧房间需要原开房者持有的两个席位。");
      }
      if(input.revision!==version(row))throw new GameError(409,"局面已更新，请重试。");
    }else if(action==="practice"){
      if(!host.human_approved)throw denied("请先启用独立的人类房主授权。");
    }else throw new GameError(400,"Unknown device action.");
  }
  const options=action==="register"?await generateRegistrationOptions({rpName:"借星 · 房主",rpID,userID:handle(host.id),userName:"借星房主 "+host.id.slice(0,8),
    attestationType:"none",supportedAlgorithmIDs:[-7,-257],authenticatorSelection:{userVerification:"required",residentKey:"required"},timeout:90000}):
    await generateAuthenticationOptions({rpID,allowCredentials:action==="recover"?[]:[{id:host.credential_id}],userVerification:"required",timeout:90000});
  const now=Date.now();
  await db.batch([
    db.prepare("DELETE FROM host_challenges WHERE expires<?").bind(now),
    db.prepare("INSERT INTO host_challenges(nonce,host_id,action,room_id,epoch,binding_version,expires,grant_hash) VALUES(?,?,?,?,?,?,?,?)")
      .bind(options.challenge,host.id,action,row?.id??null,row?.epoch??null,row?version(row):null,now+100000,grantHash)
  ]);
  return {options};
}
async function completeChallenge(db,host,input,origin,sessionHash) {
  const q=await db.prepare("SELECT * FROM host_challenges WHERE nonce=? AND host_id=? AND expires>=?").bind(input.nonce||"",host.id,Date.now()).first();
  if(!q || input.action!==q.action)throw invalid();
  const response=input.response,rpID=new URL(origin).hostname;ensureTopLevel(response,origin);
  const common={response,expectedChallenge:q.nonce,expectedOrigin:origin,expectedRPID:rpID,requireUserVerification:true};
  const expiry=Date.now();
  const consume=db.prepare("DELETE FROM host_challenges WHERE nonce=? AND host_id=?").bind(q.nonce,host.id);
  if(q.action==="register"){
    if(host.credential_id)throw invalid();
    let checked;try{checked=await verifyRegistrationResponse({...common,requireUserPresence:true,supportedAlgorithmIDs:[-7,-257]});}catch{throw invalid();}
    const info=checked.registrationInfo;
    if(!checked.verified||!info?.userVerified||!info.credential)throw invalid();
    const reg=info.credential;
    const batch=await db.batch([
      db.prepare("UPDATE host_devices SET credential_id=?,public_key=?,counter=? WHERE id=? AND credential_id IS NULL AND EXISTS(SELECT 1 FROM host_challenges WHERE nonce=? AND host_id=? AND action='register' AND expires>=?)")
        .bind(reg.id,b64(reg.publicKey),reg.counter,host.id,q.nonce,host.id,expiry),consume
    ]);
    if(batch[0].meta.changes!==1)throw invalid();
    return {registered:true};
  }
  const initiatingHost=host.id;
  if(q.action==="recover"){
    host=await db.prepare("SELECT * FROM host_devices WHERE credential_id=?").bind(response.id||"").first();
  }
  if(!host?.credential_id||response.id!==host.credential_id||response.rawId!==host.credential_id)throw invalid();
  if(response.response.userHandle && response.response.userHandle!==b64(handle(host.id)))throw invalid();
  let assertion;
  try {assertion=await verifyAuthenticationResponse({...common,credential:{id:host.credential_id,publicKey:bytes(host.public_key),counter:host.counter}});}catch{throw invalid();}
  if(!assertion.verified || !assertion.authenticationInfo.userVerified)throw invalid();
  const trusted=["reset","practice","claim","issue"].includes(q.action);
  const condition="EXISTS (SELECT 1 FROM host_challenges c, host_devices d WHERE c.nonce=? AND c.host_id=? AND c.expires>=? AND d.id=? AND d.counter=? AND d.credential_id=?"+(trusted?" AND d.human_approved=1":"")+")";
  const values=[q.nonce,initiatingHost,Date.now(),host.id,host.counter,host.credential_id];
  const updateCounter=db.prepare("UPDATE host_devices SET counter=? WHERE id=? AND "+condition).bind(assertion.authenticationInfo.newCounter,host.id,...values);
  const proof={host:host.id,condition,values,consume:[updateCounter,consume]};
  if(q.action==="recover"){
    const admin=randomHex(32);
    const result=await db.batch([
      db.prepare("INSERT INTO host_controls(id,host_id,browser_hash) SELECT ?,?,? WHERE "+condition).bind(await hash(admin),host.id,sessionHash,...values),
      ...proof.consume
    ]);
    if(result[0].meta.changes!==1)throw invalid();
    return privateJson({recovered:true,admin,registered:true,approved:!!host.human_approved,legacy:!!host.legacy_grant});
  }
  if(q.action==="reset"){
    if(!host.human_approved)throw denied();
    return view(await verifiedReset(db,await fetchRoom(db,q.room_id),q,proof),origin);
  }
  if(q.action==="practice"&&!host.human_approved)throw denied();
  if(q.action==="issue"){
    if(!host.legacy_grant||!host.human_approved)throw denied();
    const ticket=randomHex(32);
    const saved=await db.batch([
      db.prepare("INSERT INTO human_grants(id,issued_by,expires) SELECT ?,?,? WHERE "+condition)
        .bind(await hash(ticket),host.id,Date.now()+7*86400000,...values),...proof.consume]);
    if(saved[0].meta.changes!==1)throw invalid();return {grant:ticket};
  }
  if(q.action==="human"){
    const time=Date.now();
    const saved=await db.batch([
      db.prepare("UPDATE host_devices SET human_approved=1 WHERE id=? AND EXISTS(SELECT 1 FROM human_grants WHERE id=? AND used_by IS NULL AND expires>=?) AND "+condition)
        .bind(host.id,q.grant_hash,time,...values),
      db.prepare("UPDATE human_grants SET used_by=? WHERE id=? AND used_by IS NULL AND expires>=? AND "+condition)
        .bind(host.id,q.grant_hash,time,...values),...proof.consume]);
    if(saved[0].meta.changes!==1||saved[1].meta.changes!==1)throw invalid();return {verified:true,approved:true};
  }
  let mutation;
  if(q.action==="claim"){
    if(!host.human_approved)throw denied();
    mutation=db.prepare("UPDATE rooms SET host_id=? WHERE id=? AND epoch=? AND COALESCE(stamp,revision)=? AND host_id IS NULL AND "+condition)
      .bind(host.id,q.room_id,q.epoch,q.binding_version,...values);
  }else if(q.action==="legacy"){
    const used=await db.prepare("SELECT id FROM host_devices WHERE legacy_grant=?").bind(q.grant_hash).first();
    if(used&&used.id!==host.id)throw denied("这份授权已经绑定到一台房主设备。");
    mutation=db.prepare("UPDATE host_devices SET human_approved=1,legacy_grant=? WHERE id=? AND NOT EXISTS(SELECT 1 FROM host_devices WHERE legacy_grant=? AND id<>?) AND "+condition)
      .bind(q.grant_hash,host.id,q.grant_hash,host.id,...values);
  }
  const list=mutation?[mutation,...proof.consume]:proof.consume;
  const result=await db.batch(list);
  if(result[0].meta.changes!==1)throw invalid();
  return {verified:true,action:q.action};
}
export async function hostRoute(request,db,env,url,parts) {
  const configured=env.HOST_ORIGIN;
  if(!configured)throw new GameError(503,"Set HOST_ORIGIN to the public origin of this deployment.");
  const local=env.LOCAL_PREVIEW===true && url.protocol==="http:" && ["127.0.0.1","localhost"].includes(url.hostname) && new URL(configured).port===url.port;
  const origin=local?url.origin:configured;
  if(url.origin!==origin || request.method!=="POST" || request.headers.get("origin")!==origin)throw denied();
  const [, , route, id, action]=parts;
  const newOwner=route==="session"&&id==="new";
  const session=await device(db,request,origin,route==="session",newOwner);
  const host=session.record;
  const controlled=!!session.admin||await hasControl(db,request,host);
  if(route==="session"){
    if(id==="activate"&&!controlled&&!host.credential_id){
      const input=await smallJson(request);await grantFor(db,host,input.grant,env);
      const admin=randomHex(32);
      await db.prepare("INSERT INTO host_controls(id,host_id,browser_hash) VALUES(?,?,?)").bind(await hash(admin),host.id,session.sessionHash).run();
      return privateJson({registered:false,controlled:true,admin},200,session.cookie);
    }
    return privateJson({registered:!!host.credential_id,approved:!!host.human_approved,legacy:!!host.legacy_grant,controlled,admin:session.admin},200,session.cookie);
  }
  if(route==="rooms"&&id&&action==="access"){
    const row=await fetchRoom(db,id);
    return privateJson({host:controlled&&row.host_id===host?.id,unclaimed:!row.host_id,legacy:controlled&&!!host?.legacy_grant,
      approved:controlled&&!!host?.human_approved,registered:!!host?.credential_id,managed:!!row.host_id});
  }
  if(!host)throw denied();
  if(route==="referee-rooms"&&!id){
    if(!controlled)throw denied();
    return privateJson(await createReferee(db,origin,host.id,await smallJson(request),env),201,session.cookie);
  }
  if(route==="rooms"&&!id){
    if(!controlled)throw denied();
    const input=await smallJson(request);
    return privateJson(await createRoom(db,origin,host.id,input.settings??null),201,session.cookie);
  }
  if(route==="options"||route==="finish"){
    const input=await smallJson(request,route==="finish"?49152:8192);
    if(!controlled&&input.action!=="recover")throw denied();
    if(route==="options")return privateJson(await makeChallenge(db,host,input,request,origin,env));
    const data=await completeChallenge(db,host,input,origin,session.sessionHash);
    return data instanceof Response?data:privateJson(data);
  }
  if(route!=="rooms"||!id)throw new GameError(404,"Not found.");
  const row=await fetchRoom(db,id);
  if(!controlled)throw denied();
  owner(row,host);
  if(action==="reset")throw denied("重置需要本次房主设备签名。");
  const input=await smallJson(request);
  if(action==="referee-start")return privateJson(await authorizeReferee(db,origin,row,input,env));
  if(action==="referee-stop")return privateJson(await stopReferee(db,origin,row,env));
  if(["configure","pause","next"].includes(action))return privateJson(view(await configure(db,row,action,input),origin));
  if(["model-ready","claim-model","model-move","model-error","model-receipt"].includes(action)){
    const data=await modelAction(db,row,action,input);
    return privateJson(["claim-model","model-receipt"].includes(action)?data:view(data,origin));
  }
  throw new GameError(404,"Not found.");
}
