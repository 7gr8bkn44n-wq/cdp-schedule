// 인터넷이 되면 새 파일을, 안 되면 마지막으로 받은 파일을 쓴다
importScripts('plan.js');
const C='cdp-5',F=['./','app.json','plan.js','manifest.webmanifest','icon-192.png','icon-180.png','badge-96.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(C).then(c=>c.addAll(F)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!=C&&x!='cdp-key').map(x=>caches.delete(x)))).then(()=>self.clients.claim()).then(()=>{ack().catch(()=>{})})));
self.addEventListener('fetch',e=>{const u=new URL(e.request.url);if(e.request.method!='GET'||u.pathname.includes('/ics/')||u.pathname.endsWith('sched.json'))return;
 if(u.origin==location.origin)e.respondWith((async()=>{const c=await caches.open(C);try{const r=await fetch(e.request,{cache:'no-cache',signal:AbortSignal.timeout?.(6000)});if(r.ok)c.put(u.pathname,r.clone());return r}catch{return await c.match(u.pathname)||Response.error()}})());
 else if(u.host.endsWith('.workers.dev')&&u.pathname=='/key')e.waitUntil(put('srv',u.origin).then(()=>ack()).catch(()=>{}));
 else if(u.host=='cdn.jsdelivr.net')e.respondWith((async()=>{const c=await caches.open(C),h=await c.match(e.request);if(h)return h;const r=await fetch(e.request);if(r.ok)c.put(e.request,r.clone());return r})())});
// 알림: 서버는 깨우기만 하고, 내용은 이 기기에 저장된 관심 과정과 메모로 만든다
const kv=()=>new Promise((y,n)=>{const r=indexedDB.open('cdp',1);r.onupgradeneeded=()=>r.result.createObjectStore('kv');r.onsuccess=()=>y(r.result);r.onerror=()=>n(r.error)});
const get=async k=>{const d=await kv();return new Promise((y,n)=>{const r=d.transaction('kv').objectStore('kv').get(k);r.onsuccess=()=>y(r.result);r.onerror=()=>n(r.error)})};
// 테스트 표시는 한 번 쓰면 지운다. 남겨 두면 5분 안에 온 진짜 알림까지 테스트 문구로 바뀐다
const take=async k=>{const d=await kv();return new Promise((y,n)=>{const s=d.transaction('kv','readwrite').objectStore('kv'),r=s.get(k);r.onsuccess=()=>{if(r.result)s.delete(k);y(r.result)};r.onerror=()=>n(r.error)})};
const put=async(k,v)=>{const d=await kv();return new Promise((y,n)=>{const t=d.transaction('kv','readwrite');t.objectStore('kv').put(v,k);t.oncomplete=y;t.onerror=n})};
// 서버에 답한다. got: 예약 알림을 띄웠음. 답이 없으면 서버가 5분 뒤 다시 보낸다
const ack=async got=>{const srv=await get('srv'),s=srv&&await self.registration.pushManager.getSubscription();if(s)await fetch(srv+'/ack',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({endpoint:s.endpoint,keys:s.toJSON().keys,...got&&{got:1}}),signal:AbortSignal.timeout?.(8000)})};
// 앱이 닫혀 있을 때 저장소나 인터넷이 멈춰도 알림은 반드시 띄운다. 7초 안에 내용을 못 만들면 기본 문구로 알린다
const wait=ms=>new Promise(y=>setTimeout(y,ms));
// 다시 보낸 알림이 겹치면 같은 알림(tag) 중 가장 나중 것만 남긴다. 아이폰은 tag가 같아도 스스로 합치지 않는다
const note=async(t,b,tag,data)=>{await self.registration.showNotification(t,{body:b,tag,data:{...data,at:Date.now()+Math.random()},icon:'icon-192.png',badge:'badge-96.png',lang:'ko'});
 try{const L=(await Promise.race([self.registration.getNotifications({tag}),wait(2000).then(()=>[])])).filter(n=>n.tag==tag),m=Math.max(...L.map(n=>n.data?.at||0));for(const n of L)if((n.data?.at||0)<m)n.close()}catch{}};
// 알림을 누르면 열 과정과 회차
const dat=L=>({c:[...new Set(L.map(i=>i.c))],k:L.map(i=>i.c+'|'+i.k)});
const make=async()=>{
 const T=await take('test'),pre=T?.next&&Date.now()-T.t<300000;if(!pre&&Date.now()-(T||0)<300000)return['알림이 잘 옵니다','이렇게 접수일과 시험일을 알려드립니다.','test',,1];
 const j=f=>fetch(f+'?'+Date.now(),{cache:'no-store'}).then(r=>r.json()),[base,sched]=await Promise.all([j('base.json'),j('sched.json')]),picks=await get('picks')||[],memo=await get('memo')||{};
 let{today,slot}=CDP.kst(Date.now()),L=[];
 if(pre){const n=CDP.next(base,sched,picks,Date.now());if(!n)return['예정된 알림이 없습니다','날짜가 확정된 관심 과정이 생기면 알려드립니다.','test'];({today,slot,L}=n)}
 else L=CDP.mine(CDP.due(base,sched,today,slot),picks);
 const tail=pre?`\n(미리보기: ${CDP.md(today)} 오전 ${slot=='a'?'8:30':'11:30'}에 올 알림)`:'';
 for(const i of L)if(i.t=='x1')i.b=memo[i.c+'|'+i.k]||'수험표에서 시험 장소와 시간을 확인하고 신분증을 챙기세요.';
 if(L.length==1){const i=L[0];return[`${i.n} ${i.r}`.trim()+' '+i.h,i.b+tail,today+slot,dat(L),pre]}
 if(L.length)return[`확인할 일정 ${L.length}건`,L.map(i=>`${i.n} ${i.r}`.trim()+': '+i.h+(i.t=='x1'?' ('+i.b+')':'')).join('\n')+tail,today+slot,dat(L),pre]
 return null};
// 전체 알림(신호가 'n'): 문구를 서버에서 가져온다. 못 가져오면 기본 문구로 알린다
const news=async()=>{const s=await self.registration.pushManager.getSubscription(),r=await fetch(await get('srv')+'/notice',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({endpoint:s.endpoint})}),d=await r.json();if(!d.t)throw 0;return[d.t,d.b,'news'+d.no,{c:[],k:[],tab:d.tab},1]};
const NEWS=['CDP 일정 알리미 소식','앱에서 새로운 내용을 확인하세요.','news',{c:[],k:[]},1];
self.addEventListener('push',e=>{const n=e.data?.text()=='n';e.waitUntil(Promise.race([(n?news():make()).catch(()=>null),wait(7000)]).then(r=>n&&!r?NEWS:r).then(r=>note(...(r||['CDP 일정을 확인하세요','관심 과정에 확인할 일정이 있습니다.','cdp',{c:[],k:[]}])).then(()=>r?.[4]||ack(1).catch(()=>{}))))});
// 알림을 누르면 앱의 '내 관심'에서 그 과정을 보여 준다. 주소, 메시지, 저장소 세 길로 넘겨 하나가 막혀도 열린다
const save=v=>put('open',v);
self.addEventListener('notificationclick',e=>{const d=e.notification.data,go=d?.c&&{...d,t:Date.now()},u='./'+(go?'#go='+encodeURIComponent(JSON.stringify(go)):'');e.notification.close();
 const s=go?Promise.race([save(go).catch(()=>0),wait(3000)]):0;
 e.waitUntil(Promise.all([s,self.clients.matchAll({type:'window',includeUncontrolled:true}).then(w=>{if(!w[0])return self.clients.openWindow(u);if(go)w[0].postMessage({go});return w[0].focus().catch(()=>self.clients.openWindow(u))})]))});
