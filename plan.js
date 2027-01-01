// 앱(서비스 워커)과 알림 서버가 함께 쓰는 규칙: 어느 날 무엇을 알릴지 정한다
globalThis.CDP=(()=>{
const hid=s=>{let n=5381;for(const c of s)n=(n*33^c.codePointAt(0))>>>0;return n.toString(36)},rk=s=>String(s||'').replace(/^제|\s/g,'');
const ms=d=>Date.parse(d+'T00:00:00Z'),iso=t=>new Date(t).toISOString().slice(0,10),add=(d,n)=>iso(ms(d)+n*864e5);
const month=d=>{const[y,m,a]=d.split('-').map(Number),l=new Date(Date.UTC(y,m-1,0)).getUTCDate();return iso(Date.UTC(y,m-2,Math.min(a,l)))};
const dow=d=>new Date(ms(d)).getUTCDay(),md=(d,t)=>(t&&t.slice(0,4)!=d.slice(0,4)?d.slice(2,4)+'년 ':'')+ +d.slice(5,7)+'월 '+ +d.slice(8)+'일 ('+'일월화수목금토'[dow(d)]+')';
const merge=(base,add)=>{const a=base.map(r=>({...r})),L=new Map();for(const d of add){const k=rk(d.r)||d.s,o=L.get(k);if(!o||(o.at||'')<=(d.at||''))L.set(k,d)}
 for(const d of L.values()){let i=a.findIndex(p=>!p.at&&rk(p.r)==rk(d.r));if(i<0){const c=a.map((p,i)=>[p.S?Math.abs((ms(p.S[0])+ms(p.S[1]))/2-ms(d.s))/864e5:1e9,i]).sort((x,y)=>x[0]-y[0])[0];i=c&&c[0]<60?c[1]:-1}
  const r=d.r||a[i]?.r||'';if(i>=0)a.splice(i,1);a.push({r,s:d.s,e:d.e,x:d.x||'',f:d.f||'',q:d.q||'',at:d.at||'0'})}return a};
// slot a = 오전 8시 30분(접수 당일), b = 오전 11시 30분(나머지). w: todo 신청 전인 사람, done 신청한 사람, all 모두
const due=(base,sched,today,slot)=>{const to=(a,b)=>'~ '+md(b,a.slice(0,4)==b.slice(0,4)||b.slice(5)<a.slice(5)&&b.slice(0,4)==today.slice(0,4)?b:'0');const by={},o=[];for(const d of sched.sched||[])(by[d.n]??=[]).push(d);
 for(const n in base){const ex=base[n].k=='시험';for(const r of merge(base[n].r,by[n]||[])){if(r.S||!r.s)continue;const put=(t,w,h,b)=>o.push({n,c:hid(n),k:rk(r.r)||r.s,r:r.r,t,w,h,b});
  const when=`접수 ${md(r.s,today)} ${to(r.s,r.e)}`+(r.x?`\n${ex?'시험':'연수'} ${md(r.x,today)}`:'');
  if(slot=='a'){if(r.s==today)put('s0','todo','오늘 접수 시작',when);continue}
  if(add(r.s,-14)==today)put('s14','todo','접수 시작 2주 전',when);if(add(r.s,-7)==today)put('s7','todo','접수 시작 1주 전',when);if(add(r.s,-1)==today)put('s1','todo','내일 접수 시작',when);
  if(add(r.e,-1)==today&&r.e!=r.s)put('e1','todo','내일 접수 마감',when);
  if(r.at>'1'&&add(r.at,1)==today&&r.e>=today&&![14,7,1].some(x=>add(r.s,-x)==today)&&add(r.e,-1)!=today)put('new','todo','일정이 나왔습니다',when);
  if(!r.x)continue;
  if(ex){if(month(r.x)==today)put('x30','all','시험 한 달 전','시험 '+md(r.x,today));if(add(r.x,-14)==today)put('x14','all','시험 2주 전','시험 '+md(r.x,today));if(add(r.x,-1)==today)put('x1','all','내일 시험','')}
  else{if(r.q>'1'&&r.q<'9'&&add(r.q,-7)==today)put('q7','all','시험 1주 전',`시험 ${md(r.q,today)}. 금융연수원 강의실에서 시험 장소를 확인하세요.`);if(add(r.x,-1)==today)put('t1','all','내일 연수 시작','연수 '+md(r.x,today)+(r.f?' '+to(r.x,r.f):''));if(r.f&&today>=r.x&&today<=r.f&&today!=r.x&&(dow(today)==2||dow(today)==4))put('t2','done','연수 진행 중',`${md(r.f,today)}까지입니다. 남은 강의를 확인하세요.`)}}}
 return o};
const mine=(items,picks)=>items.filter(i=>{const p=picks.find(p=>p.c==i.c);if(!p)return false;const d=p.done.includes(i.k);return i.w=='all'||(i.w=='done')==d});
const kst=t=>{const d=new Date(t+324e5);return{today:d.toISOString().slice(0,10),slot:d.getUTCHours()<10?'a':'b'}};
// 지금 이후 처음 올 알림. 관심 과정만 골라서 계산한다
const next=(base,sched,picks,t)=>{const B=Object.fromEntries(Object.entries(base).filter(([n])=>picks.some(p=>p.c==hid(n)))),n0=kst(t),m=new Date(t+324e5),hm=m.getUTCHours()*60+m.getUTCMinutes();
 for(let i=0;i<400;i++){const d=add(n0.today,i);for(const s of'ab'){if(!i&&hm>=(s=='a'?510:690))continue;const L=mine(due(B,sched,d,s),picks);if(L.length)return{today:d,slot:s,L}}}return null};
return{next,hid,rk,merge,due,mine,kst,md}})();
