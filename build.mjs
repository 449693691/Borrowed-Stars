import {writeFile,mkdir} from "node:fs/promises";
import {join} from "node:path";
import {build} from "esbuild";
import {root,siteAssets} from "./assets.mjs";
const assets=await siteAssets();
const source='import {serve} from "./api.mjs";\nconst assets='+JSON.stringify(assets)+';\nexport default {fetch(req,env,ctx){return serve(req,env.DB,assets,env,ctx);}};';
const result=await build({stdin:{contents:source,resolveDir:root,sourcefile:"worker.mjs"},write:false,bundle:true,format:"esm",
  target:"es2022",platform:"browser",conditions:["worker","browser","import"],minify:true});
await mkdir(join(root,"dist/server"),{recursive:true});
await writeFile(join(root,"dist/server/index.js"),result.outputFiles[0].contents);
