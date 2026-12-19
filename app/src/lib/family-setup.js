import {t} from '../i18n/index.js'
import {escape as e,icon} from './product-ui.js'
import {personAvatar} from './person-avatars.js'
import {inviteLink} from './app-links.js'
import {roleLabel} from './product-model.js'

const colors=['#297363','#985827','#7856a0','#2765a5','#aa435f','#577a2b']
const activeInvites=invites=>new Set(invites.filter(x=>!x.accepted_at&&!x.revoked_at&&Date.parse(x.expires_at)>Date.now()).map(x=>x.person_id))
const stages=['family.me','family.people','family.invite','family.calendar']
const child=p=>['child','barn'].includes(p.role)
const adult=p=>['adult','voksen'].includes(p.role)
const button=(action,label,primary=false)=>`<button type="button" data-step="${action}" class="${primary?'setup-primary':''}">${label}</button>`
const hint=key=>`<p class="setup-hint">${t(key)}</p>`
const personRow=(p,status,action='')=>`<div class="setup-row">${personAvatar(p)}<div><strong>${e(p.name)}</strong><small>${e(status)}</small></div>${action}</div>`

export function familySetup({client,context,refresh,finish,base}){
 const dialog=document.createElement('dialog')
 dialog.className='setup-dialog'
 dialog.setAttribute('aria-labelledby','setup-heading')
 document.body.append(dialog)
 let state=null,labelRequest=0
 const identities=id=>client.from('household_members').select('user_id,person_id').eq('household_id',id)
 const invitations=id=>client.from('household_invitations').select('person_id,expires_at,accepted_at,revoked_at').eq('household_id',id)
 async function labels(){
  const buttons=document.querySelectorAll('[data-profile-access]')
  if(!buttons.length||!navigator.onLine)return
  const c=context()
  if(!c)return
  const request=++labelRequest
  const [accounts,invites]=await Promise.all([identities(c.id),invitations(c.id)])
  if(request!==labelRequest||context()?.key!==c.key||accounts.error||invites.error)return
  const pending=activeInvites(invites.data)
  for(const b of buttons){
   const id=b.dataset.profileAccess,m=accounts.data.find(row=>row.person_id===id)
   b.textContent=m?t(m.user_id===c.uid?'family.you':'family.linked'):t(pending.has(id)?'family.pending':'family.none')
  }
 }
 const current=s=>s && s===state && context()?.key===s.key
 function close(){
  const changed=state?.changed
  state=null
  dialog.close()
  if(changed)void labels()
  dialog.replaceChildren()
 }
 function paint(s,title,body,footer='',step=null){
  if(!current(s))return
  dialog.innerHTML=`<section class="setup-inner">
   <header><span>${icon('family')}${e(s.name)}</span><button type="button" data-step="close" aria-label="${t('common.close')}">×</button></header>
   ${step===null?'':`<div class="setup-progress" aria-label="${t('family.step',{n:step+1})}">${stages.map((_,i)=>`<i class="${i<=step?'done':''}"></i>`).join('')}</div>`}
   <h2 tabindex="-1" id="setup-heading">${title}</h2>${body}
   <p role="alert"></p><footer>${footer}</footer></section>`
  if(!dialog.open)dialog.showModal()
  dialog.scrollTop=0
  dialog.querySelector('h2').focus({preventScroll:true})
 }
 function status(s,p){
  const m=s.members.find(x=>x.person_id===p.id)
  if(m)return m.user_id===s.uid?t('family.you'):m.email||t('family.linked')
  return s.pending.has(p.id)?t('family.pending'):t('family.none')
 }
 function rows(s,allow){
  return s.people.map(p=>personRow(p,status(s,p),allow&&(child(p)||adult(p))?button('access:'+p.id,t('family.access')):'')).join('')
 }
 function draw(s){
  if(!current(s))return
  const i=s.step
  const next=button('next',t('family.next'),true)
  const back=button('back',t('family.back'))
  const me=s.members.find(m=>m.user_id===s.uid)
  if(s.selected)return access(s)
  let body=''
  if(i===0){
   const own=s.people.find(p=>p.id===me.person_id)
   body=hint('family.meHelp')
   if(me.person_id)body+=own?personRow(own,t('family.you'),button('access:'+own.id,t('family.access'))):hint('family.archived')+button('unlinkSelf',t('family.unlink'))
   else{
    body+=s.people.filter(p=>adult(p)&&!s.members.some(m=>m.person_id===p.id)&&!s.pending.has(p.id)).map(p=>personRow(p,t('roles.adult'),button('mine:'+p.id,t('family.mine')))).join('')
    body+=createForm(s,true)
   }
  }else if(i===1)body=hint('family.peopleHelp')+rows(s,false)+createForm(s,false)
  else if(i===2)body=hint('family.inviteHelp')+rows(s,true)
  else body=hint('family.calendarHelp')+'<div class="setup-options">'+button('feeds',t('app.calendar_import'))+button('aula',t('aula.title'))+'</div>'
  paint(s,t(stages[i]),body,(i?back:button('close',t('family.later')))+(i===3?button('finish',t('family.open'),true):next),i)
 }
 function createForm(s,self){
  return `<form data-action="${self?'create_self':'create'}">
   <label>${t(self?'family.display':'app.name')}<input name="name" autocomplete="off" maxlength="80" required placeholder="${t(self?'family.example':'family.otherExample')}"></label>
   ${self?'':`<label>${t('app.role')}<select name="role"><option value="child">${t('roles.child')}</option><option value="adult">${t('roles.adult')}</option></select></label>`}
   <label class="setup-color">${t('family.color')}<input type="color" name="color" value="${colors[s.people.length%colors.length]}"></label>
   <button class="setup-primary">${t(self?'family.saveMe':'app.add_a_person')}</button></form>`
 }
 function access(s){
  const p=s.people.find(p=>p.id===s.selected)
  if(!p){s.selected=null;return draw(s)}
  const m=s.members.find(x=>x.person_id===p.id)
  const candidates=s.members.filter(x=>!x.person_id&&(x.role==='child')===child(p)&&(s.owner||x.user_id===s.uid||!['admin','owner'].includes(x.role)))
  let body=personRow(p,status(s,p))
  if(m){
   if(s.owner||m.user_id===s.uid||!['admin','owner'].includes(m.role))body+=hint('family.unlinkHelp')+button('unlink',t('family.unlink'))
  }else if(s.pending.has(p.id))body+=hint('family.managePending')+button('members',t('app.members_and_invitations'))
  else{
   if(candidates.length)body+=`<form data-action="link"><label>${t('family.existing')}<select name="user_id" required><option value="">${t('family.select')}</option>${candidates.map(x=>`<option value="${x.user_id}">${e(x.email)} · ${roleLabel(x.role)}</option>`).join('')}</select></label><button>${t('family.link')}</button></form>`
   body+=`<form data-action="invite"><label>${t('app.invite_by_email')}<input type="email" name="email" autocomplete="off" required></label>
    <label>${t('app.role')}<select name="role">${child(p)?`<option value="child">${t('roles.child')}</option>`:`<option value="adult">${t('roles.adult')}</option>${s.owner?`<option value="admin">${t('app.administrator')}</option>`:''}`}</select></label>
    ${hint('family.personal')}<button class="setup-primary">${t('app.create_invitation')}</button></form>`
  }
  paint(s,t('family.access'),body,button('return',t('family.back')))
 }
 function share(s,token,email){
  const link=inviteLink(base,token)
  paint(s,t('family.share'),`<p>${e(email)}</p>${hint('app.invitation_created_share_the_link_by_email_valid_for_7_days')}<label>${t('app.invitation_link_shown_only_now')}<input readonly value="${e(link)}"></label>`,
    button('return',t('family.back'))+button('copy',t('app.copy_link'),true)+`<a href="mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(t('app.invitation_to_familiekalender'))}&body=${encodeURIComponent(t('app.you_are_invited_to_our_family_calendar_sign_in_or_create_an_account_with_this_email_and_accept_the_invitation')+'\n'+link)}">${t('app.open_email')}</a>`)
  s.pending.add(s.selected)
 }
 async function load(s){
  const [accounts,links,invites,people]=await Promise.all([
   client.rpc('list_household_members',{p_household_id:s.id}),
   identities(s.id),
   invitations(s.id),
   client.from('household_people').select('*').eq('household_id',s.id).order('sort_order').order('name')
  ])
  if(!current(s))return
  if([accounts,links,invites,people].some(x=>x.error)||!accounts.data?.some(m=>m.user_id===s.uid))throw Error()
  s.members=accounts.data.map(m=>({...m,person_id:links.data.find(x=>x.user_id===m.user_id)?.person_id}))
  s.pending=activeInvites(invites.data)
  s.people=people.data.filter(p=>p.is_active!==false)
  draw(s)
 }
 async function open(id){
  const c=context()
  if(!c)return
  const s=state={...c,step:id?2:0,selected:id||null}
  paint(s,t('app.your_family'),hint('app.just_a_moment'))
  try{await load(s)}catch{if(current(s))paint(s,t('app.your_family'),hint('app.could_not_load_members_try_again_when_you_are_connected'),button('retry',t('app.try_again')))}
 }
 async function save(s,action,args){
  if(!current(s)||s.busy)return
  if(action==='invite'&&!base){dialog.querySelector('[role=alert]').textContent=t('app.this_build_is_missing_the_app_s_public_address');return}
  s.busy=true
  dialog.querySelectorAll('button,input,select').forEach(b=>b.disabled=true)
  try{
   const {data,error}=await client.rpc('family_profile_action',{p_household_id:s.id,p_action:action,...args})
   if(!current(s))return
   if(error)throw error
   s.changed=true
   if(action==='invite')return share(s,data,args.p_email)
   if(action==='create_self'||(action==='link'&&!s.selected))s.step=1
   s.selected=null
   await refresh()
   if(current(s))await load(s)
  }catch(err){
   if(current(s))dialog.querySelector('[role=alert]').textContent=t(err.code==='23505'?'family.conflict':'family.failed')
  }finally{
   s.busy=false
   if(current(s))dialog.querySelectorAll('button,input,select').forEach(b=>b.disabled=false)
  }
 }
 dialog.oncancel=ev=>{ev.preventDefault();if(!state?.busy)close()}
 dialog.onsubmit=ev=>{
  ev.preventDefault()
  const form=ev.target,s=state
  if(!current(s))return
  const action=form.dataset.action,args=Object.fromEntries([...new FormData(form)].map(([k,v])=>['p_'+k,v.trim()]))
  if(action==='create_self')args.p_role='adult'
  if(s.selected)args.p_person_id=s.selected
  void save(s,action,args)
 }
 dialog.onclick=async ev=>{
  const b=ev.target.closest('[data-step]'),s=state
  if(!b||!current(s))return
  const [a,id]=b.dataset.step.split(':')
  if(a==='close')return close()
  if(a==='retry')return open(s.selected)
  if(a==='copy'){
   const input=dialog.querySelector('input[readonly]')
   try{await navigator.clipboard.writeText(input.value);b.textContent=t('app.copied')}catch{input.select();dialog.querySelector('[role=alert]').textContent=t('app.select_and_copy_the_link_in_the_field_above')}
   return
  }
  if(['finish','feeds','members','aula'].includes(a)){close();return finish(a)}
  if(a==='mine')return save(s,'link',{p_person_id:id,p_user_id:s.uid})
  if(a==='unlink'||a==='unlinkSelf'){
   const m=s.members.find(x=>a==='unlinkSelf'?x.user_id===s.uid:x.person_id===s.selected)
   if(m&&confirm(t('family.confirm')))return save(s,'unlink',{p_person_id:m.person_id,p_user_id:m.user_id})
   return
  }
  if(a==='next')s.step++
  if(a==='back')s.step--
  if(a==='access')s.selected=id
  if(a==='return')s.selected=null
  draw(s)
 }
 return {open,close,labels,check:()=>{if(state&&!current(state))close()}}
}
