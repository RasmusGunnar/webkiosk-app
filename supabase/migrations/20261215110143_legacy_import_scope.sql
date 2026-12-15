-- Preserve existing access, series precedence and feed locking. No data backfill.
-- Scope and restore must work for both JSON-only and typed imports.
begin;
create or replace function public.edit_imported_calendar_scope(
 p_id uuid,p_expected timestamptz,p_patch jsonb,p_scope text,p_hide boolean default false
) returns void language plpgsql security definer set search_path='' as $$
declare c public.calendar_items; fid uuid; slot text; rule_key text; boundary timestamptz; boundary_date date;
 ids uuid[]; names text[]; other record; changed_fields text[];
begin
 select f.id into fid from public.calendar_items i join public.calendar_feeds f
  on f.id::text=coalesce(i.calendar_id,i.data->>'calendarId',i.data->>'feedId') and f.household_id=i.household_id
  where i.id=p_id and f.source=coalesce(i.source,i.data->>'source') and f.source in ('google','ics','aula')
    and i.detached_from_feed is not true and coalesce(i.data->>'detachedFromFeed','false')<>'true'
    and coalesce(i.data->>'importArchived','false')<>'true';
 -- Keep feed -> item lock order shared with manual and scheduled import.
 perform 1 from public.calendar_feeds where id=fid for update;
 select * into c from public.calendar_items where id=p_id for update;
 if auth.uid() is null or not private.is_household_member(c.household_id) or fid is null or nullif(c.data->>'uid','') is null then raise exception 'Imported item unavailable' using errcode='42501';end if;
 if c.updated_at is distinct from p_expected then raise exception 'Aftalen er ændret. Luk og åbn den igen.' using errcode='40001';end if;
 -- Recheck the locked row before following an identity discovered before the lock.
 if not exists(select 1 from public.calendar_feeds f where f.id=fid and f.household_id=c.household_id
    and f.id::text=coalesce(c.calendar_id,c.data->>'calendarId',c.data->>'feedId')
    and f.source=coalesce(c.source,c.data->>'source')) then
  raise exception 'Imported item unavailable' using errcode='42501';
 end if;
 if p_scope is null or p_scope not in ('occurrence','future','series') or p_hide is null then raise exception 'Invalid scope';end if;
 slot:=coalesce(nullif(c.data->>'recurrenceId',''),'single');
 boundary:=private.calendar_recurrence_slot(slot);
 if p_scope='future' and boundary is null then raise exception 'Denne aftale har ingen gyldig gentagelse.' using errcode='22023';end if;
 rule_key:=case p_scope when 'series' then '*' when 'future' then 'from:'||slot else slot end;
 boundary_date:=case when length(slot)=10 and boundary is not null then slot::date
  when boundary is not null then (boundary at time zone coalesce(nullif(c.data->>'timeZone',''),'Europe/Copenhagen'))::date else c.date end;
 if c.calendar_id is null or c.source is null then
  update public.calendar_items set calendar_id=fid::text,source=(select source from public.calendar_feeds where id=fid) where id=c.id returning * into c;
 end if;
 if jsonb_typeof(p_patch) is distinct from 'object' or exists(select 1 from jsonb_object_keys(p_patch) k where k not in ('title','location','note','type','personIds')) then raise exception 'Invalid override';end if;
 if p_patch ? 'title' and (jsonb_typeof(p_patch->'title')<>'string' or nullif(trim(p_patch->>'title'),'') is null or length(p_patch->>'title')>1000) then raise exception 'Invalid title';end if;
 if exists(select 1 from jsonb_each(p_patch) e where e.key in ('location','note') and jsonb_typeof(e.value) not in ('string','null')) then raise exception 'Invalid text';end if;
 if length(p_patch->>'location')>2000 or length(p_patch->>'note')>10000 then raise exception 'Text too long';end if;
 if p_patch ? 'type' and (p_patch->>'type' is null or p_patch->>'type' not in ('Aktivitet','Fritidsinteresse')) then raise exception 'Invalid type';end if;
 if p_patch ? 'personIds' then
  if jsonb_typeof(p_patch->'personIds') is distinct from 'array' then raise exception 'Invalid people';end if;
  select coalesce(array_agg(distinct value::uuid),'{}') into ids from jsonb_array_elements_text(p_patch->'personIds');
  if exists(select 1 from unnest(ids) pid where pid is null or not exists(select 1 from public.household_people p where p.id=pid and p.household_id=c.household_id)) then raise exception 'Person unavailable';end if;
  select array_agg(name order by name) into names from public.household_people where id=any(ids);
  p_patch:=p_patch||jsonb_build_object('personIds',to_jsonb(ids),'person',coalesce(array_to_string(names,', '),'Alle'));
 end if;
 -- The latest explicit choice wins ONLY for the chosen fields and scope.
 -- Remove superseded keys from narrower rules, retaining their other fields
 -- and all exclusions. Earlier future rules remain in effect before boundary.
 select coalesce(array_agg(k),'{}') into changed_fields from jsonb_object_keys(p_patch) k;
 if p_scope<>'occurrence' and cardinality(changed_fields)>0 then
  update public.calendar_import_overrides o set patch=o.patch-changed_fields
   where o.household_id=c.household_id and o.feed_id=fid and o.uid=c.data->>'uid' and o.occurrence<>rule_key
   and o.patch ?| changed_fields and (p_scope='series' or
    (o.rule_scope='future' and o.effective_from>=boundary) or
    (o.rule_scope='occurrence' and private.calendar_recurrence_slot(o.occurrence)>=boundary));
 end if;
 insert into public.calendar_import_overrides(household_id,feed_id,uid,occurrence,patch,hidden,effective_from,effective_date,display_title)
 values(c.household_id,fid,c.data->>'uid',rule_key,p_patch,p_hide,case when p_scope='future' then boundary end,boundary_date,c.title)
 on conflict(household_id,feed_id,uid,occurrence) do update set
  patch=calendar_import_overrides.patch||excluded.patch,hidden=calendar_import_overrides.hidden or excluded.hidden,
  effective_from=excluded.effective_from,effective_date=excluded.effective_date,display_title=excluded.display_title;
 -- Pre-October imports kept source/feed only in JSON. Normalise exactly the
 -- affected rows so both apply_import_override and restore_calendar_import
 -- can find them, including after the next synchronisation. The existing
 -- identity trigger computes the canonical external key. Never merge by title.
 for other in
  select i.id, i.calendar_id, i.source from public.calendar_items i
   where i.household_id=c.household_id
    and coalesce(i.calendar_id,i.data->>'calendarId',i.data->>'feedId')=fid::text
    and coalesce(i.source,i.data->>'source')=c.source
    and i.data->>'uid'=c.data->>'uid'
    and i.detached_from_feed is not true and coalesce(i.data->>'detachedFromFeed','false')<>'true'
    and coalesce(i.data->>'importArchived','false')<>'true'
    and ((i.calendar_id is not null and i.source is not null) or i.data ? 'recurrenceId')
    and (p_scope='series' or (p_scope='occurrence' and i.id=c.id) or
         (p_scope='future' and private.calendar_recurrence_slot(i.data->>'recurrenceId')>=boundary))
   order by i.id for update
 loop
  if other.calendar_id is null or other.source is null then
   update public.calendar_items set calendar_id=fid::text, source=c.source where id=other.id;
  end if;
  perform private.apply_import_override(other.id);
 end loop;
end $$;
revoke all on function public.edit_imported_calendar_scope(uuid,timestamptz,jsonb,text,boolean) from public,anon;
grant execute on function public.edit_imported_calendar_scope(uuid,timestamptz,jsonb,text,boolean) to authenticated;
commit;
