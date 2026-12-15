// Use CHROMIUM_PATH or WEBKIT_PATH to select the local browser. Auth and HTTP
// are provided by the loopback fixture. Calendar reads and writes use PGlite.
import {expect} from '@playwright/test'
import {randomUUID} from 'node:crypto'
import {makePin} from '../src/lib/device-mode.js'
import {routeTo,openCreate} from './browser-actions.mjs'
import {db,query,actor,today,ids,hid,root,api,browser,server,page,activity,personIds,errors,unknown,session,shot,switchUser} from './tasks-people-fixture.mjs'

const feed=randomUUID(), imported=randomUUID()
const event=id=>page.locator('[data-calendar-item="'+id+'"]').first()
const openEvent=async id=>{
 if(!await event(id).isVisible())await click('[data-day-detail="'+today+'"]')
 await page.locator('[data-calendar-item="'+id+'"]:visible').last().click()
}
const click=selector=>page.locator(selector).first().click({timeout:4000})
const expectLayout=async()=>{
 const problems=await page.locator('.event-dialog').evaluate(dialog=>{
  const form=dialog.querySelector('form:not([hidden])')
  const body=form.querySelector('.event-scroll')
  const head=dialog.querySelector('header').getBoundingClientRect()
  const foot=form.querySelector('.modal-actions').getBoundingClientRect()
  const fields=body.getBoundingClientRect()
  const errors=[]
  if(head.bottom>fields.top+1||foot.top<fields.bottom-1)errors.push('field overlap')
  if([body,form,dialog].some(el=>el.scrollWidth>el.clientWidth+1))errors.push('too wide '+[body,form,dialog].map(el=>el.clientWidth+'/'+el.scrollWidth).join(' '))
  if(body.scrollHeight>body.clientHeight+1&&dialog.scrollHeight>dialog.clientHeight+1)errors.push('nested scrolling')
  for(const input of form.querySelectorAll('input,textarea,select,button')){
   const r=input.getBoundingClientRect()
   if(r.width && (r.left < -1 || r.right>innerWidth+1))errors.push('control off screen: '+input.id)
  }
  return errors
 })
 expect(problems).toEqual([])
}
const kiosk=async uid=>{
 const config={kiosk:{userId:uid,householdId:hid,pin:await makePin('8126')}}
 await page.evaluate(({api,config})=>localStorage.setItem('familiekalender.device.v1:'+api,JSON.stringify(config)),{api,config})
 await page.reload();await routeTo(page,'calendar')
 await expect(page.locator('body')).toHaveAttribute('data-device','wall')
}
try{
 await actor(null)
 await query("insert into public.calendar_feeds(id,household_id,name,source,feed_url) values($1,$2,'Test','google','https://example.test/fixture.ics')",[feed,hid])
 await query("insert into public.calendar_items(id,household_id,title,type,date,time,created_by,person_ids,data) values($1,$2,'Musikundervisning','Aktivitet',$3,'17:30',$4,$5,$6::jsonb)",[imported,hid,today,ids.adult,[personIds[1]],JSON.stringify({source:'google',feedId:feed,uid:'band',recurrenceId:today+'T16:30:00.000Z'})])
 await page.goto(root);await routeTo(page,'calendar')
 for(const [w,h] of [[320,568],[375,667],[390,844],[430,932],[844,390],[1024,768]]){
  await page.setViewportSize({width:w,height:h})
  if(w<700){
   await openCreate(page,'Aktivitet',{compact:true})
   await expect(page.locator('[data-dialog-heading]')).toBeFocused()
   await expectLayout()
   await page.locator('#calendar-title').fill('Årgangens fælles julearrangement')
   await page.evaluate(()=>document.documentElement.style.setProperty('--visual-height','345px'))
   await page.locator('#calendar-note').scrollIntoViewIfNeeded()
   await expectLayout()
   await page.locator('#calendar-title').blur()
   await page.evaluate(()=>document.documentElement.style.setProperty('--visual-height',innerHeight+'px'))
   await expectLayout()
   await click('#calendar-modal-cancel')
   await event(activity).click()
   await page.locator('#calendar-all-day').check()
   await expect(page.locator('#calendar-time')).toBeHidden()
   await page.locator('#calendar-note').scrollIntoViewIfNeeded()
   await page.locator('#calendar-title').scrollIntoViewIfNeeded()
   await expectLayout()
   await click('#calendar-modal-cancel')
  }
  for(const id of [activity,imported]){
   await event(id).click()
   await expect(page.locator('[data-dialog-heading]')).toBeFocused()
   await expectLayout()
   const note=page.locator(id===activity?'#calendar-note':'#import-note')
   await note.fill('Test af en længere note')
   // The on-screen keyboard may only resize the visual viewport.
   await page.evaluate(()=>document.documentElement.style.setProperty('--visual-height','345px'))
   await note.scrollIntoViewIfNeeded()
   await expectLayout()
   await expect(note).toBeInViewport()
   if(id===imported){
    await click('[data-import-hide]')
    await expect(page.locator('[data-import-scope-form]')).toBeVisible()
    await expectLayout()
    await click('[data-scope-back]')
    await expect(note).toHaveValue('Test af en længere note')
   }
   await page.evaluate(()=>document.documentElement.style.setProperty('--visual-height',innerHeight+'px'))
   await expectLayout()
   await page.keyboard.press('Escape')
   await expect(page.locator('.event-dialog')).toHaveCount(0)
  }
 }
 console.log('PASS 6 viewports, normal and imported, simulated keyboard, draft and scope back')
 await page.setViewportSize({width:1280,height:800})
 await kiosk(ids.adult)
 await event(activity).click()
 await expect(page.locator('#plan-modal')).toBeVisible()
 await expect(page.locator('#calendar-modal')).toHaveCount(0)
 await expect(page.locator('[data-edit-wall-event]')).toBeVisible()
 const editBounds=await page.locator('[data-edit-wall-event]').boundingBox()
 expect(editBounds.height).toBeGreaterThanOrEqual(44)
 await shot('wall-edit-review','Adult wall overview')
 await click('[data-edit-wall-event]')
 await expect(page.locator('#pin-modal')).toHaveCount(0)
 await expect(page.locator('#calendar-title')).toBeVisible()
 await page.locator('#calendar-title').fill('Ny træningstid')
 await page.locator('#calendar-time').fill('16:30')
 await click('#calendar-modal-form button[type=submit]')
 await expect(page.locator('#calendar-modal')).toHaveCount(0)
 await expect(event(activity)).toContainText('Ny træningstid')
 // Check persistence independently of local offline state.
 const saved=await query('select title,time from public.calendar_items where id=$1 and household_id=$2',[activity,hid])
 expect(saved.rows[0].title).toBe('Ny træningstid')
 expect(saved.rows[0].time.slice(0,5)).toBe('16:30')
 await page.reload();await routeTo(page,'calendar')
 await expect(event(activity)).toContainText('Ny træningstid')
 await event(activity).click();await click('[data-edit-wall-event]')
 await expect(page.locator('#calendar-time')).toHaveValue('16:30')
 await click('#calendar-modal-cancel')
 await click('#settings-button');await expect(page.locator('#kiosk-pin')).toBeVisible()
 await click('#pin-close')
 console.log('PASS signed-in owner can edit without PIN, saved time survives reload, settings still require PIN')
 await openEvent(imported);await click('[data-edit-wall-event]')
 await page.locator('#import-name').fill('Musiktime')
 await click('.imported-editor .stack-form button[type=submit]')
 await page.locator('input[name=importScope][value=series]').check()
 await click('[data-scope-confirm]')
 await expect(event(imported)).toContainText('Musiktime')
 await openEvent(imported);await click('[data-edit-wall-event]')
 await click('[data-import-hide]');await click('[data-scope-confirm]')
 await expect(event(imported)).toHaveCount(0)
 console.log('PASS imported local title and removal from the signed-in wall')
 await switchUser(ids.child);await kiosk(ids.child);await event(activity).click()
 await expect(page.locator('#plan-modal')).toBeVisible()
 await expect(page.locator('[data-edit-wall-event]')).toHaveCount(0)
 console.log('PASS child wall is read-only')
 // Start fresh without the signed-in household's cached role or subscriptions.
 expect(errors).toEqual([]);expect(unknown).toEqual([])
 const anonId=randomUUID()
 const payload=Buffer.from(JSON.stringify({sub:anonId,role:'authenticated',is_anonymous:true,exp:session.expires_at})).toString('base64url')
 const anon={...session,access_token:session.access_token.split('.')[0]+'.'+payload+'.fixture',user:{...session.user,id:anonId,is_anonymous:true}}
 const paired=await browser.newPage({serviceWorkers:'block',locale:'da-DK',timezoneId:'Europe/Copenhagen',viewport:{width:1280,height:800},hasTouch:true})
 paired.on('pageerror',err=>errors.push(err.message))
 await paired.addInitScript(s=>{if(location.protocol==='http:')localStorage.setItem('sb-127-auth-token',JSON.stringify(s))},anon)
 await paired.route('**/*',async route=>{
  const url=new URL(route.request().url()),path=url.pathname
  if(url.origin!==api)return url.origin===root?route.continue():route.abort()
  const headers={'access-control-allow-origin':'*'}
  if(path==='/rest/v1/rpc/wall_snapshot')return route.fulfill({headers,json:{
   household:{id:hid,name:'Test'},device:{id:randomUUID()},access:{enabled:false,entitled:true},
   items:[{id:activity,household_id:hid,date:today,time:'14:30',title:'Musik',type:'Aktivitet',data:{}}],people:[],rewards:{}
  }})
  if(path==='/auth/v1/user')return route.fulfill({json:anon.user,headers})
  unknown.push(path);await route.abort()
 })
 await paired.goto(root);await expect(paired.locator('body')).toHaveAttribute('data-device','wall')
 await paired.locator('[data-calendar-item="'+activity+'"]').first().click({timeout:5000})
 await expect(paired.locator('#plan-modal')).toBeVisible()
 await expect(paired.locator('[data-edit-wall-event],#pin-modal,#calendar-modal')).toHaveCount(0)
 expect(errors).toEqual([]);expect(unknown).toEqual([])
 console.log('PASS anonymous pairing is read-only and no extra data was requested')
} catch(err){
 console.error('Browser error',err.message?.slice(0,480),err.stack?.split('\n').slice(-2),errors,unknown)
 await shot('wall-event-failure','Failure')
 throw err
} finally {await browser.close();await server.close();await db.close()}
