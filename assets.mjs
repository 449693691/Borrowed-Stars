import {readFile} from "node:fs/promises";
import {fileURLToPath} from "node:url";
import {build} from "esbuild";
export const root=fileURLToPath(new URL(".",import.meta.url));
export async function siteAssets() {
  const paths={"index.html":"text/html","style.css":"text/css","panel.css":"text/css","game.mjs":"text/javascript","client.mjs":"text/javascript",
    "locale.mjs":"text/javascript","panel.mjs":"text/javascript","match-client.mjs":"text/javascript","agent-view.mjs":"text/javascript","fair-play.mjs":"text/javascript","clock.mjs":"text/javascript","victory-rules.mjs":"text/javascript","move-recovery.mjs":"text/javascript",
    "referee-client.mjs":"text/javascript","referee-proof.mjs":"text/javascript","referee-policy.mjs":"text/javascript","series-plan.mjs":"text/javascript","http.mjs":"text/javascript"};
  const assets=Object.fromEntries(await Promise.all(Object.entries(paths).map(async([name,type])=>
    [name==="index.html"?"/":"/"+name,[type+"; charset=utf-8",await readFile(new URL(name,import.meta.url),"utf8")]])));
  const helpers=await build({stdin:{contents:'export {startRegistration,startAuthentication} from "@simplewebauthn/browser";',resolveDir:root},
    write:false,bundle:true,platform:"browser",format:"esm",target:"es2022",minify:true});
  assets["/webauthn.mjs"]=["text/javascript; charset=utf-8",helpers.outputFiles[0].text];
  const bridge=await build({entryPoints:[fileURLToPath(new URL("seat-bridge.mjs",import.meta.url))],
    write:false,bundle:true,platform:"node",format:"esm",target:"node22"});
  assets["/seat-bridge.mjs"]=["text/javascript; charset=utf-8",bridge.outputFiles[0].text];
  return assets;
}
