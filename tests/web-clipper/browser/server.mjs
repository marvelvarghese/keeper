import https from "node:https"; import http from "node:http"; import { readFileSync, appendFileSync, writeFileSync } from "node:fs";
const words = "Plenty of words, so that it reads as an article and not a menu, with commas, and more of them. ".repeat(5);
const article = `<!doctype html><html><head><title>How bees dance | News</title></head><body><nav><a href=/>Menu</a></nav><article><h1>How bees dance</h1><p id=first>${words}</p><h2>The waggle</h2><p>See <a href="/more">more</a>. ${words}</p><ul><li>One</li><li>Two</li></ul><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table><p><img src="/bee.png" alt="A bee"></p><p>${words}</p></article></body></html>`;
writeFileSync("log.jsonl",""); const log=(o)=>appendFileSync("log.jsonl",JSON.stringify(o)+"\n");
const DEL="sps_ses_delegated0123456789"; let sessions=[]; 
https.createServer({key:readFileSync("k.pem"),cert:readFileSync("c.pem")},async(q,s)=>{
  const host=q.headers.host;
  if(host.startsWith("keeper-web-console")){ const p=http.request({port:3111,path:q.url,method:q.method,headers:{...q.headers}},r=>{s.writeHead(r.statusCode,r.headers);r.pipe(s)}); p.on("error",()=>{s.writeHead(502);s.end()}); q.pipe(p); return; }
  if(!host.startsWith("keeper-api-edge")){ s.writeHead(200,{"content-type":"text/html; charset=utf-8"}); s.end(article); return; }
  let b="";for await(const c of q)b+=c; const u=new URL(q.url,"https://x"); const auth=(q.headers.authorization??"").slice(7);
  const cors={"access-control-allow-origin":q.headers.origin?.startsWith("https://keeper-web")?q.headers.origin:"null","access-control-allow-headers":"authorization,content-type,idempotency-key,x-request-id,traceparent","access-control-allow-methods":"*, DELETE, PATCH","content-type":"application/json"};
  if(q.method==="OPTIONS"){s.writeHead(204,cors);return s.end()}
  log({m:q.method,p:u.pathname+u.search,who:auth===DEL?"clipper":auth?"person":"none",origin:q.headers.origin,b:b&&JSON.parse(b)});
  const out=(d,c=200)=>{s.writeHead(c,cors);s.end(JSON.stringify({data:d,meta:{requestId:"r",cursor:null}}))}; const now=new Date().toISOString();
  if(u.pathname==="/v1/auth/profile")return out({user:{id:"usr_1",email:"ada@example.com",displayName:"Ada",createdAt:now}});
  if(u.pathname==="/v1/auth/sessions/delegate"){const x={id:"ses_1",label:JSON.parse(b).label,createdAt:now,lastUsedAt:now,expiresAt:now};sessions=[x];return out({token:DEL,session:x},201)}
  if(u.pathname==="/v1/auth/sessions")return out({sessions});
  if(u.pathname.startsWith("/v1/auth/sessions/")){sessions=[];return out({success:true})}
  if(u.pathname==="/v1/auth/logout"){sessions=[];return out({success:true})}
  if(auth===DEL&&!sessions.length)return out({},401);
  if(u.pathname==="/v1/organizations")return out({organizations:[{id:"org_1",name:"Acme",slug:"acme",status:"active",createdAt:now,role:"owner"},{id:"org_2",name:"Home",slug:"home",status:"active",createdAt:now,role:"owner"}]});
  if(/\/pages$/.test(u.pathname)&&q.method==="POST")return out({page:{id:"pg_"+"a".repeat(32)}},201);
  if(/\/pages$/.test(u.pathname)){const all=["Reading list","Recipes","Research","A page with quite a long name that will not fit on one line of it"].map((t,i)=>({id:"pg_"+i,title:t,kind:"page",icon:i?null:"📚"}));const k=u.searchParams.get("q");return out({pages:all.filter(p=>!k||p.title.toLowerCase().includes(k.toLowerCase()))})}
  out({});
}).listen(3443,()=>console.log("up"));
