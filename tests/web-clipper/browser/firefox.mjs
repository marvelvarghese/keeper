import { spawn } from "node:child_process"; import net from "node:net"; import { mkdtempSync, writeFileSync } from "node:fs";
const ext=process.argv[2]; const prof=mkdtempSync(process.cwd()+"/ffprof-");
writeFileSync(prof+"/user.js",`user_pref("marionette.port",2829);user_pref("network.dns.localDomains","news.test,keeper-web-console-next-stage.cookpool.workers.dev,keeper-api-edge-stage.cookpool.workers.dev");user_pref("network.socket.forcePort","443=3443");user_pref("extensions.logging.enabled",false);`);
const p=spawn(process.env.HOME+"/Library/Caches/ms-playwright/firefox-1572/firefox/Nightly.app/Contents/MacOS/firefox",["--marionette","--headless","--profile",prof,"--no-remote"],{stdio:"ignore",env:{...process.env,HOME:process.cwd()+"/ffhome",MOZ_REMOTE_ALLOW_SYSTEM_ACCESS:"1",CFFIXED_USER_HOME:process.cwd()+"/ffhome"}}); process.on("exit",()=>p.kill());
setTimeout(()=>{console.log("TIMEOUT");process.exit(1)},60000); const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let s; for(let i=0;i<60;i++){try{s=await new Promise((r,j)=>{const c=net.connect(2829,"127.0.0.1",()=>r(c));c.on("error",j)});break}catch{await sleep(300)}}
if(!s){console.log("no marionette");process.exit(1)}
let buf=Buffer.alloc(0),n=0;const w=new Map();s.on("data",d=>{buf=Buffer.concat([buf,d]);for(;;){const i=buf.indexOf(58);if(i<0)return;const l=+buf.subarray(0,i);if(buf.length<i+1+l)return;const m=JSON.parse(buf.subarray(i+1,i+1+l));buf=buf.subarray(i+1+l);if(Array.isArray(m))w.get(m[1])?.(m)}});
const cmd=(name,params={})=>new Promise((r,j)=>{const id=++n;w.set(id,m=>m[2]?j(new Error(name+": "+m[2].message)):r(m[3]?.value??m[3]));const b=Buffer.from(JSON.stringify([0,id,name,params]));s.write(b.length+":");s.write(b)});
const js=(script,args=[])=>cmd("WebDriver:ExecuteAsyncScript",{script:`const done=arguments[arguments.length-1];(async()=>{${script}})().then(done,e=>done("ERR "+e+" "+(e.stack||"")))`,args,scriptTimeout:20000});
try{
 await cmd("WebDriver:NewSession",{acceptInsecureCerts:true});
 console.log("installed:",await cmd("Addon:Install",{path:ext,temporary:true}));
 await cmd("Marionette:SetContext",{value:"chrome"});
 console.log("policy:",await js(`const e=WebExtensionPolicy.getByID("web-clipper-stage@keeper");return JSON.stringify({name:e.name,hosts:e.allowedOrigins.patterns.map(p=>p.pattern),perms:e.permissions,warnings:e.extension.warnings,url:e.getURL("popup.html"),cs:e.contentScripts.length})`));

 const ctx=v=>cmd("Marionette:SetContext",{value:v}); const app="https://keeper-web-console-next-stage.cookpool.workers.dev";
 const pop=(body)=>js(`const b=[...document.querySelectorAll("browser.webextension-popup-browser")].pop(); if(!b)return "NOPOPUP"; const mm=b.messageManager; return await new Promise(r=>{const k="r"+Math.random(); mm.addMessageListener(k,m=>r(m.data)); mm.loadFrameScript("data:,"+encodeURIComponent('(async()=>{const document=content.document;const $=i=>document.getElementById(i);let v;try{v=await (async()=>{'+arguments[0]+'})()}catch(e){v="ERR "+e}sendAsyncMessage("'+k+'",v)})()'),false)})`,[body]);
 const open=async()=>{await ctx("chrome"); await js(`document.querySelectorAll("panel").forEach(p=>p.hidePopup&&p.hidePopup());await new Promise(r=>setTimeout(r,300));const e=WebExtensionPolicy.getByID("web-clipper-stage@keeper").extension;const g=e.apiManager.global;await g.browserActionFor(e).triggerAction(window)`); for(let i=0;i<40;i++){await sleep(150);const v=await pop('return $("loading").hidden').catch(()=>0); if(v===true)return} throw new Error("popup never ready")};
 const until=async(b,ms=12000)=>{for(const t=Date.now();Date.now()-t<ms;){if(await pop(b)===true)return;await sleep(150)}throw new Error("never "+b+" "+await pop('return document.body.innerText'))};
 await ctx("content"); await cmd("WebDriver:Navigate",{url:app+"/icon.svg"}); await js(`localStorage.setItem('keeper.next.token','sps_ses_person')`);
 await cmd("WebDriver:Navigate",{url:"https://news.test/bees"}); const art=await cmd("WebDriver:GetWindowHandle");
 await open(); console.log("popup:",await pop('return document.body.innerText'));
 await pop('$("connect-button").click()'); await ctx("content"); let con; for(let i=0;i<50&&!con;i++){await sleep(200);con=(await cmd("WebDriver:GetWindowHandles")).find(h=>h!==art)} await cmd("WebDriver:SwitchToWindow",{handle:con});
 const page=async(x,ms=25000)=>{for(const t=Date.now();Date.now()-t<ms;){const v=await js("return "+x).catch(()=>0);if(v&&!String(v).startsWith("ERR"))return v;await sleep(200)}throw new Error("page never "+x+" "+await js("return location.href+' '+document.body.innerText.slice(0,300)"))};
 await page(`[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Connect')`); await js(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Connect').click()`);
 console.log("page:",await page(`(document.querySelector('h1')||{}).innerText?.match(/Web Clipper (not )?connected/)?.[0]`));
 await cmd("WebDriver:SwitchToWindow",{handle:art}); await js(`const r=document.createRange();r.selectNodeContents(document.querySelector('h2').nextElementSibling);getSelection().addRange(r)`);
 await open(); console.log("form:",await pop('return $("title").value+" | "+$("search").value+" | "+!$("save-page").disabled+" "+!$("save-selection").disabled+" | "+$("message").textContent'));
 await pop('$("search").focus()'); await until('return document.querySelectorAll("#places li").length>2'); await pop('const li=document.querySelectorAll("#places li")[1];li.dispatchEvent(new content.MouseEvent("mousedown",{bubbles:true,cancelable:true}))'); console.log("picked:",await pop('return $("search").value'));
 await pop('$("save-page").click()'); await until('return !$("saved").hidden'); console.log("saved:",await pop('return $("saved-to").textContent+" "+$("open").href'));
 await open(); await pop('$("disconnect").click()'); await until('return !$("connect").hidden'); console.log("disconnected");
}catch(e){console.log("FAILED",e.message)}
process.exit(0);
