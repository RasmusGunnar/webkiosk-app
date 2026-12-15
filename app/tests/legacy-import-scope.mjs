// Run with node tests/legacy-import-scope.mjs. Only the disposable PostgreSQL fixture is used.
import {strict as assert} from 'node:assert'
import {randomUUID} from 'node:crypto'
import {db,query,actor,ids} from './tasks-people-db.mjs'

const feed=randomUUID(), other=randomUUID(), hid=ids.hid
const slot=day=>'2026-10-'+day+'T13:50:00.000Z'
const make=async(day,{uid='old',feedId=feed,legacy=true,detached=false,time='15:50'}={})=>{
 const id=randomUUID()
 const data={source:'google',feedId,uid,recurrenceId:slot(day),occurrenceDate:'2026-10-'+day}
 if(legacy)await db.exec('alter table public.calendar_items disable trigger normalize_import_identity')
 try{
  await query(`insert into public.calendar_items(id,household_id,created_by,title,date,time,type,detached_from_feed,data)
    values ($1,$2,$3,'Musik',$4,$5,'Aktivitet',$6,$7::jsonb)`,[id,hid,ids.adult,data.occurrenceDate,time,detached,JSON.stringify(data)])
 }finally{if(legacy)await db.exec('alter table public.calendar_items enable trigger normalize_import_identity')}
 return id
}
const read=async id=>(await query('select to_jsonb(c) item from public.calendar_items c where id=$1',[id])).rows[0].item
const hide=async(id,scope)=>query("select public.edit_imported_calendar_scope($1,(select updated_at from public.calendar_items where id=$1),'{}'::jsonb,$2,true)",[id,scope])
const restore=key=>query("select public.restore_calendar_import($1,$2,'old',$3)",[hid,feed,key])
const hidden=async id=>(await read(id)).data.importHidden===true
const mask=async list=>Promise.all(list.map(hidden))

try {
 await actor(null)
 for(const id of [feed,other])await query("insert into public.calendar_feeds(id,household_id,name,source,feed_url) values($1,$2,'Test','google',$3)",[id,hid,'https://example.test/'+id+'.ics'])
 const first=await make('01'),second=await make('08',{legacy:false}),third=await make('15'),fourth=await make('22')
 const events=[first,second,third,fourth]
 const control=[await make('08',{uid:'correct',time:'15:30',legacy:false}),await make('15',{feedId:other}),await make('29',{detached:true})]
 const before=await Promise.all(control.map(read))
 const more=[await make('09',{uid:'edits'}),await make('16',{uid:'edits',legacy:false}),await make('23',{uid:'edits'})]
 await actor(ids.stranger)
 await assert.rejects(hide(second,'series'),e=>e.code==='42501')
 await actor(ids.adult)
 await assert.rejects(query("select public.edit_imported_calendar_scope($1,'2001-01-01','{}','series',true)",[second]),e=>e.code==='40001')
 await assert.rejects(hide(control[2],'series'),e=>e.code==='42501')
 const rename=async(id,scope,title)=>query("select public.edit_imported_calendar_scope($1,(select updated_at from public.calendar_items where id=$1),$2::jsonb,$3,false)",[id,JSON.stringify({title}),scope])
 const titles=async()=>Promise.all(more.map(async id=>(await read(id)).title))
 await rename(more[1],'future','Nyt navn')
 assert.deepEqual(await titles(),['Musik','Nyt navn','Nyt navn'])
 await rename(more[2],'series','Hele holdet')
 assert.deepEqual(await titles(),['Hele holdet','Hele holdet','Hele holdet'])
 await hide(second,'occurrence')
 assert.deepEqual(await mask(events),[false,true,false,false])
 await hide(third,'future')
 assert.deepEqual(await mask(events),[false,true,true,true],'future must reach later JSON-only rows')
 await restore('from:'+slot('15'))
 assert.deepEqual(await mask(events),[false,true,false,false])
 await hide(second,'series')
 assert.deepEqual(await mask(events),[true,true,true,true],'series must include old rows on both sides')
 assert.deepEqual(await Promise.all(control.map(read)),before,'other series, other feed and detached items must stay unchanged')
 await actor(null)
 const claim=(await query('select public.begin_calendar_feed_import($1,$2) c',[feed,ids.adult])).rows[0].c
 const rows=['01','22','30'].map(day=>({externalKey:JSON.stringify(['google',feed,'old',slot(day)]),payload:{title:'Musik',date:'2026-10-'+day,time:'15:50',data:{uid:'old',recurrenceId:slot(day),occurrenceDate:'2026-10-'+day,timeZone:'Europe/Copenhagen'}}}))
 await query("select public.apply_calendar_feed_import($1,$2,$3,$4::jsonb,'2026-10-01','2026-11-01',false)",[feed,ids.adult,claim.import_token,JSON.stringify(rows)])
 await actor(ids.adult)
 const reloaded=(await query("select data->>'importHidden' hidden from public.calendar_items where household_id=$1 and calendar_id=$2 and data->>'uid'='old'",[hid,feed])).rows
 assert.equal(reloaded.length,5,'resync should reuse old slots and add one new occurrence')
 assert.ok(reloaded.every(row=>row.hidden==='true'))
 await restore('*')
 assert.deepEqual(await mask(events),[false,true,false,false],'independent occurrence rule must survive')
 await restore(slot('08'))
 assert.deepEqual(await mask(events),[false,false,false,false])
 assert.deepEqual(await Promise.all(control.map(read)),before)
 console.log('Legacy import PASS: edits, occurrence, future, series, isolation, conflict, repeated sync, new slot and independent restore')
} finally { await db.close() }
