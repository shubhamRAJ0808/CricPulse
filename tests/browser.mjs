import { start } from '../server.mjs'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync,rmSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { once } from 'node:events'
import assert from 'node:assert/strict'
const secret = crypto.randomUUID()
const app = await start({file:':memory:', host:'127.0.0.1',port:0,env:{LLM_LOCAL:'',LLM_API_KEY:'',ADMIN_EMAIL:'admin@example.test',ADMIN_PASSWORD:secret}})
const profile=mkdtempSync(join(tmpdir(),'cp-headless-'))
const proc=spawn(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new','--disable-background-networking','--no-first-run','--no-default-browser-check','--remote-debugging-pipe','--user-data-dir='+profile,'about:blank'],{windowsHide:true,stdio:['ignore','ignore','ignore','pipe','pipe']})
let next=0,buf='',sessionId,errors=0
const calls=new Map()
proc.stdio[4].setEncoding('utf8').on('data',chunk=>{
  const parts=(buf+chunk).split('\0')
  buf=parts.pop()
  for(const s of parts){const m=JSON.parse(s);if(m.method==='Runtime.exceptionThrown')errors++;calls.get(m.id)?.(m)}
})
function send(method,params={},session=sessionId){
  return new Promise((ok,fail)=>{
    const id=++next
    const timeout=setTimeout(()=>fail(Error('timeout '+method)),8000)
    calls.set(id,m=>{clearTimeout(timeout);calls.delete(id);m.error?fail(Error(method+' '+m.error.message)):ok(m.result)})
    proc.stdio[3].write(JSON.stringify({id,sessionId:session,method,params})+'\0')
  })
}
async function key(key, code, modifiers=0) {
  for (const type of ['keyDown','keyUp'])
    await send('Input.dispatchKeyEvent',{type,key,code:key,windowsVirtualKeyCode:code,modifiers,text:key==='Enter' && type==='keyDown' ? '\r' : ''})
}
async function reach(expression) {
  await js('window.destination='+expression+';void 0')
  assert.ok(await js('!!destination'),expression)
  for(let i=0;i<85;i++) {
    if(await js('document.activeElement===destination')) return
    await key('Tab',9)
  }
  throw Error('Unreachable by Tab '+expression)
}
async function enterText(selector,text){
  await reach(`document.querySelector('${selector}')`)
  await send('Input.insertText',{text})
}
async function activate(expression) {
  await reach(expression)
  await key('Enter',13)
}
const button = name => `[...document.querySelectorAll('button')].find(b=>b.getClientRects().length && b.innerText.trim()===${JSON.stringify(name)})`
async function js(expression) {
  const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})
  if(r.exceptionDetails)throw Error('failed: '+expression)
  return r.result.value
}
async function check(expression) {
 for(let i=0;i<60;i++){if(await js(expression))return;await wait(100)}
 throw Error('missing: '+expression)
}
try {
 const {targetId}=await send('Target.createTarget',{url:'about:blank'})
 sessionId=(await send('Target.attachToTarget',{targetId,flatten:true})).sessionId
 await send('Runtime.enable')
 await send('Page.enable')
 await send('Page.addScriptToEvaluateOnNewDocument',{source:"window.sockets=[]; window.WebSocket=class extends WebSocket{constructor(...args){super(...args); sockets.push(this)}}; window.cache=()=>JSON.parse(localStorage.getItem('cp-score'));window.clickText=t=>[...document.querySelectorAll('button')].find(b=>b.innerText.trim()===t)?.click()"})
 await send('Page.navigate',{url:app.url.replace("127.0.0.1","localhost")})
 await wait(500)
 await check("window.sockets?.[0]?.readyState===1 && !!document.querySelector('.replayLink')")
 await send('Emulation.setDeviceMetricsOverride',{width:1280,height:812,deviceScaleFactor:1,mobile:false})
 await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]})
 assert.ok(await js("getComputedStyle(document.querySelector('button')).transitionDuration==='0s' && getComputedStyle(document.querySelector('button')).animationName==='none'"))
 for(let theme=0;theme<2;theme++){
   console.log(await js("document.documentElement.dataset.theme"))
   const ratios=await js(`(()=>{
     const css=getComputedStyle(document.documentElement)
     const light=value=>(value.length===4 ? value.slice(1).split('').map(c=>c+c).join('') : value.slice(1)).match(/../g).map(x=>parseInt(x,16)/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0)
     const col=x=>light(x.startsWith('#')?x:css.getPropertyValue('--'+x).trim())
     return [['text','bg'],['muted','card'],['muted','soft'],['accent','pale'],['ai','aisoft'],['#ffffff','green']].map(([a,b])=>(Math.max(col(a),col(b))+.05)/(Math.min(col(a),col(b))+.05))
   })()`)
   console.log('Theme minimum contrast',Math.min(...ratios))
   assert.ok(ratios.every(x=>x>=4.5))
   await activate(`document.querySelector('[aria-label="Toggle theme"]')`)
   await wait(100)
 }
 for(const selector of ['.signin','[aria-label="Wicket alerts"]','.help','.replayLink']){
   console.log('Testing dialog',selector)
   await activate(`document.querySelector('${selector}')`)
   await check("!!document.querySelector('dialog[open]')")
   await key('Tab',9,8)
   assert.ok(await js("!!document.activeElement.closest('dialog')"))
   await key('Tab',9)
   assert.ok(await js("!!document.activeElement.closest('dialog')"))
   await key('Escape',27)
   await check("!document.querySelector('dialog') && document.activeElement===destination")
 }
 for(const [btn,marker] of [['Scorecard','Fall of wickets'],['Analysis','Scoring momentum'],['Commentary','Live commentary'],['Predictions','Recent'],['Leaderboard','Leaderboard'],['Match Centre','Live commentary']]){
   await activate(button(btn))
   if(btn==='Predictions')await check("!!document.querySelector('.predPage')")
   else await check("document.body.innerText.toLowerCase().includes('"+marker.toLowerCase()+"')")
 }
 for (const width of [1280,320,375,390,425]) {
   await send('Emulation.setDeviceMetricsOverride',{width,height:812,deviceScaleFactor:1,mobile:width<500})
   await wait(200)
   assert.ok(await js("document.documentElement.scrollWidth<=innerWidth"))
   await activate(button('Ask Pulse'))
   await js("window.askTrigger=destination;void 0")
   await check("!!document.querySelector('dialog input')")
   assert.ok(await js("document.querySelector('dialog').scrollWidth<=document.querySelector('dialog').clientWidth"), 'Dialog overflow '+width)
   if (width===375) {
     await js(`window.SpeechRecognition=class {
       start(){setTimeout(()=>{this.onresult({results:[[{transcript:'Who is the top scorer?'}]]});this.onend()},10)}
       abort(){}
       stop(){}
     };document.querySelector('[aria-label="Ask with voice"]').click()`)
   } else await activate(button('Who is the top scorer?'))
   await check("document.querySelector('dialog').innerText.includes('off ')")
   for(const type of ['keyDown','keyUp'])
     await send('Input.dispatchKeyEvent',{type,key:'Escape',code:'Escape',windowsVirtualKeyCode:27})
   await check("!document.querySelector('dialog')")
   await wait(150)
   assert.ok(await js("document.activeElement===askTrigger"), 'Escape focus at width '+width)
   console.log('Ask Pulse Escape focus and viewport fit passed at',width)
 }
 await activate(button('Fan chat'))
 await check("!!document.querySelector('dialog [role=log][aria-live=polite]')")
 await key('Escape',27)
 await check("document.activeElement===destination")
 await send('Emulation.clearDeviceMetricsOverride')
 await js("document.querySelector('.replayLink').click()")
 await check("!!document.querySelector('dialog input[type=range]')")
 console.log('Chrome navigation, scorecard, analysis, Ask Pulse and replay passed')
 await js("window.old=sockets.at(-1);window.oldmsg=old.onmessage;window.prior=cache().epoch;oldmsg({data:JSON.stringify({type:'chat',message:{id:999,text:'oldchat',name:'Test',at:Date.now()}})})")
 await check("document.querySelector('[role=log][aria-live=polite]').innerText.includes('oldchat') || document.querySelector('[role=log][aria-live=polite]').textContent.includes('oldchat')")
 // Trigger the same reset response the API gives after a database replacement.
 await js("window.original=fetch;window.fetch=async (url,...args)=>{if(String(url).includes('/sync?')){window.fetch=original;return original('/api/matches/demo/sync?epoch=other',...args)}return original(url,...args)};window.dispatchEvent(new Event('online'))")
 await check("sockets.at(-1)!==old && sockets.at(-1).readyState===1 && !document.querySelector('dialog')")
 await js("oldmsg({data:JSON.stringify({type:'chat',message:{id:1000,text:'stalechat',name:'Test',at:Date.now()}})});old.onclose()")
 await wait(250)
 assert.ok(await js("!document.body.innerText.includes('stalechat') && !document.body.innerText.includes('oldchat') && sockets.length===2"))
 await js("window.fetch=()=>Promise.reject(Error('offline'));window.dispatchEvent(new Event('offline'))")
 await check("document.body.innerText.includes('Showing your saved score') && !!document.querySelector('.replayLink')")
 console.log('Offline score retained')
 await js("let c=cache();c.balls.at(-1).seq=999999;localStorage.setItem('cp-score',JSON.stringify(c))")
 await send('Page.reload')
 await wait(600)
 await check("window.cache && cache()?.balls.at(-1).seq<999999 && sockets.at(-1)?.readyState===1")
 const score=await js("document.querySelector('.summary[role=status][aria-live=polite]').textContent")
 const n=await js("cache().balls.at(-1).seq")
 await check("cache().balls.at(-1).seq>"+n)
 await check("document.querySelector('.summary[role=status][aria-live=polite]').textContent!=="+JSON.stringify(score))
 await send('Emulation.setDeviceMetricsOverride',{width:1280,height:812,deviceScaleFactor:1,mobile:false})
 await wait(150)
 for (const admin of [false,true]) {
   await activate("document.querySelector('.signin')")
   await check("!!document.querySelector('dialog form')")
   if(!admin) {
     await activate("document.querySelector('dialog .link')")
     await check("!!document.querySelector('[name=name]')")
     await enterText('[name=name]','Keyboard Fan')
   }
   await enterText('[name=email]',admin?'admin@example.test':'fan@example.test')
   await enterText('[name=password]',secret)
   await key('Enter',13)
   await check("!!document.querySelector('header .profile') && !document.querySelector('dialog')")
   if(!admin) {
     await activate("document.querySelector('.choices button')")
     await activate("document.querySelector('.predict .primary')")
     await check("!!document.querySelector('.predict .saved')")
     await enterText('[aria-label="Chat message"]','Great shot')
     await key('Enter',13)
     await check("document.querySelector('.messages').textContent.includes('Great shot')")
   }
   await activate("document.querySelector('header .profile')")
   if(admin){
     await activate(button('Simulate next ball'))
     await check("document.body.innerText.includes('Delivery added')")
   }
   await activate(button('Sign out'))
   await check("document.activeElement===document.querySelector('.signin')")
 }
 console.log('Keyboard signup, picks, chat, admin login, simulation and logout passed')
 await check("!!navigator.serviceWorker?.controller")
 await send('Network.enable')
 await send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0})
 await js("window.beforeOffline=true")
 await send('Page.reload')
 await check("!window.beforeOffline && !!document.querySelector('.replayLink')")
 await js("clickText('Scorecard')")
 await check("document.body.innerText.toLowerCase().includes('fall of wickets')")
 console.log('Service worker offline reload and scorecard passed')
 assert.equal(errors,0)
 console.log('Chrome reset, stale socket callbacks, cached cursor recovery and live updates passed. Uncaught exceptions:',errors)
} finally {
 if(proc.exitCode===null){const exit=once(proc,'exit');await send('Browser.close',{},null).catch(()=>proc.kill());await exit}
 await app.close()
 rmSync(profile,{recursive:true,force:true,maxRetries:12,retryDelay:200})
}