import {GameError,hash} from "./http.mjs";
import {canonical,fingerprint,from64,proofAlgorithm,proofCurve,to64,utf8} from "./referee-proof.mjs";

const cache=new WeakMap();
async function protectedSigner(db,wrap){
  const read=()=>db.prepare("SELECT wrapped_signer FROM referee_keyring WHERE id=?").bind(1).first();
  let row=await read();
  const additionalData=utf8("borrowed-stars/site-signing-key/v1");
  if(!row){
    // The signing key is created inside the referee. Concurrent initialization converges on one key.
    const pair=await crypto.subtle.generateKey(proofCurve,true,["sign","verify"]);
    const jwk=await crypto.subtle.exportKey("jwk",pair.privateKey),iv=crypto.getRandomValues(new Uint8Array(12));
    const ciphertext=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData},wrap,utf8(JSON.stringify(jwk)));
    await db.prepare("INSERT OR IGNORE INTO referee_keyring(id,wrapped_signer) VALUES(1,?)").bind(JSON.stringify({iv:to64(iv),ciphertext:to64(ciphertext)})).run();
    row=await read();
  }
  const box=JSON.parse(row.wrapped_signer);
  const clear=await crypto.subtle.decrypt({name:"AES-GCM",iv:from64(box.iv),additionalData},wrap,from64(box.ciphertext));
  const jwk=JSON.parse(new TextDecoder().decode(clear));
  const {kty,crv,x,y}=jwk,publicKey={kty,crv,x,y};
  const [sign,verify,kid]=await Promise.all([crypto.subtle.importKey("jwk",jwk,proofCurve,false,["sign"]),
    crypto.subtle.importKey("jwk",publicKey,proofCurve,false,["verify"]),fingerprint(publicKey)]);
  return {sign,verify,wrap,publicKey,kid};
}
export function refereeKeys(env,db){
  const secret=env.REFEREE_KEYS_V1;
  if(!secret)throw new GameError(503,"裁判服务尚未配置密钥。");
  const saved=cache.get(db);
  if(saved?.secret===secret)return saved.pending;
  const pending=crypto.subtle.importKey("raw",from64(secret),"AES-GCM",false,["encrypt","decrypt"])
    .then(wrap=>protectedSigner(db,wrap)).catch(()=>{cache.delete(db);throw new GameError(503,"裁判密钥暂时不可用。");});
  cache.set(db,{secret,pending});return pending;
}

export async function signEvidence(keys,payload){
  const text=canonical(payload);
  const [digest,signature]=await Promise.all([hash(text),crypto.subtle.sign(proofAlgorithm,keys.sign,utf8(text))]);
  return {payload,digest,signature:to64(signature)};
}

export async function sealCredentials(keys,manifest,values,expires){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const additionalData=utf8(canonical([manifest.digest,expires]));
  const encrypted=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData},keys.wrap,utf8(JSON.stringify(values)));
  return JSON.stringify({expires,iv:to64(iv),ciphertext:to64(encrypted)});
}

export async function unsealCredentials(keys,row){
  const box=JSON.parse(row.referee_box);
  if(box.expires<=Date.now())throw new GameError(409,"授权已到期。");
  const additionalData=utf8(canonical([JSON.parse(row.referee_manifest).digest,box.expires]));
  const clear=await crypto.subtle.decrypt({name:"AES-GCM",iv:from64(box.iv),additionalData},keys.wrap,from64(box.ciphertext));
  return JSON.parse(new TextDecoder().decode(clear));
}
