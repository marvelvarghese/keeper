import { spawn } from "node:child_process"; import { writeFileSync, mkdtempSync, readFileSync } from "node:fs";
const ext=process.argv[2]; const dark=process.argv[3]==="dark";
const bin=process.env.HOME+"/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const dir=mkdtempSync(process.cwd()+"/prof-");
const p=spawn(bin,["--headless=new","--remote-debugging-port=9333",`--user-data-dir=${dir}`,"--no-first-run","--enable-unsafe-extension-debugging","--ignore-certificate-errors","--host-resolver-rules=MAP * 127.0.0.1:3443",`--disable-extensions-except=${ext}`,`--load-extension=${ext}`,"--window-size=1000,760",...(dark?["--force-dark-mode"]:[]),"about:blank"],{stdio:"ignore"});
const kill=()=>p.kill(); process.on("exit",kill); setTimeout(()=>{console.log("TIMEOUT");process.exit(1)},80000);
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const J=async(u,o)=>(await fetch("http://127.0.0.1:9333"+u,o)).json();
let v; for(let i=0;i<60&&!v;i++){try{v=await J("/json/version")}catch{await sleep(250)}}
const ws=new WebSocket(v.webSocketDebuggerUrl); await new Promise(r=>ws.onopen=r); let n=0; const wait=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.id)wait.get(m.id)?.(m); else if(m.method==="Runtime.exceptionThrown")console.log("EXC",m.params.exceptionDetails.exception?.description?.slice(0,300)); else if(m.method==="Log.entryAdded"&&m.params.entry.level==="error")console.log("LOG",m.params.entry.text.slice(0,250))};
const cdp=(method,params={},sessionId)=>new Promise((r,j)=>{const id=++n;wait.set(id,m=>m.error?j(new Error(method+": "+m.error.message)):r(m.result));ws.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}))});
const targets=async()=>(await cdp("Target.getTargets")).targetInfos;
const find=async(f,ms=15000)=>{for(const t=Date.now();Date.now()-t<ms;){const x=(await targets()).find(f);if(x)return x;await sleep(150)}throw new Error("no target "+f)};
const attach=async(t)=>{const {sessionId:s}=await cdp("Target.attachToTarget",{targetId:t.targetId,flatten:true});await cdp("Runtime.enable",{},s);await cdp("Log.enable",{},s).catch(()=>{});return s};
const ev=async(s,x,g=false)=>{const r=await cdp("Runtime.evaluate",{expression:x,awaitPromise:true,returnByValue:true,userGesture:g},s);if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);return r.result.value};
const until=async(s,x,ms=30000)=>{for(const t=Date.now();Date.now()-t<ms;){try{const v=await ev(s,x);if(v)return v}catch{}await sleep(150)}throw new Error("never: "+x+"\n"+await ev(s,"document.body.innerText.slice(0,600)"))};
const shot=async(s,name)=>writeFileSync(name+(dark?"-dark":"")+".png",Buffer.from((await cdp("Page.captureScreenshot",{format:"png"},s)).data,"base64"));
const key=async(s,k)=>{for(const type of["keyDown","keyUp"])await cdp("Input.dispatchKeyEvent",{type,key:k,code:k,...(k==="Enter"?{windowsVirtualKeyCode:13,text:type==="keyDown"?"\r":undefined}:k==="ArrowDown"?{windowsVirtualKeyCode:40}:{})},s)};
try{
 let sw,id; for(let k=0;k<40&&!sw;k++){for(const x of (await targets()).filter(t=>t.type==="service_worker")){const s=await attach(x);if(/Web Clipper/.test(await ev(s,"chrome.runtime.getManifest().name").catch(()=>""))){sw=s;id=x.url.split("/")[2]}} if(!sw)await sleep(250)} if(!sw)throw new Error("no worker: "+JSON.stringify((await targets()).map(t=>[t.type,t.url])));
 const {targetId}=await cdp("Target.createTarget",{url:"https://news.test/bees"}); const art=await attach({targetId});
 await until(art,"document.readyState==='complete'&&!!document.getElementById('first')");
 let how; const popup=async()=>{await cdp("Target.activateTarget",{targetId}); await sleep(300); for(const o of (await targets()).filter(t=>t.url.endsWith("/popup.html")))await cdp("Target.closeTarget",{targetId:o.targetId}).catch(()=>{}); await sleep(300);
  try{const tabs=(await cdp("Target.getTargets",{filter:[{type:"tab"}]})).targetInfos; const tab=tabs.find(x=>x.url.startsWith("https://news.test/")); await cdp("Extensions.triggerAction",{id,targetId:tab.targetId});how="toolbar action"}catch(e){how="openPopup ("+e.message+")";await ev(sw,"chrome.action.openPopup()",true)} const s=await attach(await find(t=>t.url===`chrome-extension://${id}/popup.html`)); await until(s,"document.getElementById('loading').hidden"); return s};
 let pop=await popup(); await shot(pop,"1-connect"); console.log("opened by",how); console.log("popup:",await ev(pop,"document.body.innerText"));
 // the person is signed in to the app
 const app="https://keeper-web-console-next-stage.cookpool.workers.dev";
 const home=await attach({targetId:(await cdp("Target.createTarget",{url:app+"/icon.svg"})).targetId}); await sleep(800); await ev(home,"localStorage.setItem('keeper.next.token','sps_ses_person')");
 pop=await popup();
 await ev(pop,"document.getElementById('connect-button').click()",true).catch(()=>{});
 const page=await find(t=>t.url.startsWith(app+"/clipper/connect")); const con=await attach(page);
 await until(con,"[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Connect')",45000); await sleep(400); await shot(con,"2-page"); console.log("page:",await ev(con,"document.querySelector('main').innerText"));
 await ev(con,"[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Connect').click()",true);
 await until(con,"/Web Clipper (not )?connected/.test(document.body.innerText)"); await shot(con,"3-done"); console.log("after:",await ev(con,"document.querySelector('h1').innerText"));
 // a page the clipper did not open
 const other=await attach({targetId:(await cdp("Target.createTarget",{url:app+"/clipper/connect?nonce="+"n".repeat(43)})).targetId}); await until(other,"/Open this from/.test(document.body.innerText)"); console.log("stray:",await ev(other,"document.querySelector('h1').innerText"));
 await ev(art,"(()=>{const r=document.createRange();r.selectNodeContents(document.querySelector('h2').nextElementSibling);getSelection().addRange(r)})()");
 pop=await popup(); await sleep(300); await shot(pop,"4-form"); console.log("form:",await ev(pop,"JSON.stringify({title:document.getElementById('title').value,to:document.getElementById('search').value,page:!document.getElementById('save-page').disabled,sel:!document.getElementById('save-selection').disabled,msg:document.getElementById('message').textContent})"));
 await ev(pop,"document.getElementById('search').focus()"); await until(pop,"document.querySelectorAll('#places li').length>2"); await sleep(200); await shot(pop,"5-places");
 await ev(pop,"(()=>{const s=document.getElementById('search');s.value='rea';s.dispatchEvent(new Event('input'))})()"); await until(pop,"document.querySelectorAll('#places li').length===1"); await key(pop,"Enter"); console.log("picked:",await ev(pop,"document.getElementById('search').value+' '+document.getElementById('places').hidden"));
 await ev(pop,"document.getElementById('save-page').click()",true); await until(pop,"!document.getElementById('saved').hidden||document.getElementById('message').textContent.length>10"); await sleep(200); await shot(pop,"6-saved"); console.log("saved:",await ev(pop,"document.body.innerText+' '+document.getElementById('open').href"));
 pop=await popup(); console.log("remembered:",await ev(pop,"document.getElementById('search').value")); await ev(pop,"document.getElementById('save-selection').click()",true); await until(pop,"!document.getElementById('saved').hidden");
 pop=await popup(); await ev(pop,"document.getElementById('disconnect').click()",true); await until(pop,"!document.getElementById('connect').hidden"); console.log("disconnected; storage:",await ev(sw,"chrome.storage.local.get().then(JSON.stringify)"));
}catch(e){console.log("FAILED",e.message)}
process.exit(0);
