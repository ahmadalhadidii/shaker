/* Stream authorized publication downloads. No persistent storage or visitor data. */
importScripts("./book-download-config.js");
const ENDPOINT=globalThis.BOOK_DOWNLOAD_ENDPOINT;
const CHUNK=4*1024*1024, jobs=new Map();
self.addEventListener('install',e=>e.waitUntil(self.skipWaiting()));
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('message',e=>{
 const p=e.data||{},port=e.ports[0];
 if(p.type!=='book-download'||!port||!e.source?.url||new URL(e.source.url).origin!==self.location.origin)return;
 for(const [key,j] of jobs)if(j.expires<Date.now())jobs.delete(key);
 if(jobs.size>=20||!/^[a-z0-9-]{12,100}$/i.test(p.id)||typeof p.token!=='string'||p.token.length>1500||!Number.isSafeInteger(p.size)||p.size<5||p.size>100*1024*1024||!['prompt-engineering','design-concept','digital-transformation','architectural-decision'].includes(p.book)){port.postMessage({ok:false});return}
 jobs.set(p.id,{token:p.token,size:p.size,book:p.book,expires:Date.now()+30000});
 port.postMessage({ok:true});
});
async function chunk(job,offset,signal){
 for(let attempt=0;attempt<3;attempt++){
  const controller=new AbortController(),abort=()=>controller.abort();
  signal.addEventListener('abort',abort,{once:true});
  if(signal.aborted)abort();
  const timer=setTimeout(abort,45000);
  try{
   const response=await fetch(ENDPOINT,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'chunk',token:job.token,offset}),redirect:'error',credentials:'same-origin',cache:'no-store',signal:controller.signal});
   if(response.status===410||response.status===429)return Promise.reject(Error('Download unavailable'));
   if(!response.ok)throw Error('HTTP '+response.status);
   const p=await response.json();
   if(p.ok!==true||p.offset!==offset||typeof p.base64!=='string')throw Error('Invalid chunk');
   const raw=atob(p.base64);
   if(raw.length!==Math.min(CHUNK,job.size-offset)||(offset===0&&raw.slice(0,5)!=='%PDF-'))throw Error('Invalid PDF bytes');
   const bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
   return bytes;
  }catch(err){if(attempt===2||signal.aborted)throw err;await new Promise(r=>setTimeout(r,250*(attempt+1)))}
  finally{clearTimeout(timer);signal.removeEventListener('abort',abort)}
 }
}
self.addEventListener('fetch',e=>{
 const u=new URL(e.request.url),prefix=new URL('__book_download__/',self.registration.scope).pathname;
 if(e.request.method!=='GET'||u.origin!==self.location.origin||!u.pathname.startsWith(prefix))return;
 const match=/^([a-z0-9-]{12,100})\.pdf$/i.exec(u.pathname.slice(prefix.length));
 if(!match)return;
 const id=match[1];
 const job=jobs.get(id);
 if(!job||job.expires<Date.now()){e.respondWith(new Response('Download expired. Return to the form.',{status:410,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}}));return}
 jobs.delete(id);
 const abort=new AbortController(),pending=new Map();let next=0,offset=0;
 function fill(){while(next<job.size&&pending.size<3){const n=next;next+=CHUNK;pending.set(n,chunk(job,n,abort.signal).then(bytes=>({bytes}),error=>({error})))}}
 const stream=new ReadableStream({
  start(){fill()},
  async pull(controller){
   try{const r=await pending.get(offset);if(!r||r.error)throw r?.error||Error('Missing chunk');pending.delete(offset);offset+=r.bytes.length;controller.enqueue(r.bytes);if(offset===job.size){controller.close();return}fill()}
   catch(err){abort.abort();controller.error(err)}
  },
  cancel(){abort.abort();pending.clear()}
 });
 e.respondWith(Promise.resolve(new Response(stream,{headers:{'Content-Type':'application/pdf','Content-Disposition':'attachment; filename="'+job.book+'.pdf"','Content-Length':String(job.size),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}})));
});
