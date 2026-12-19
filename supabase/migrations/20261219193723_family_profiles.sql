-- Existing child and star identities stay in household_members.person_id.
begin;
comment on column public.household_members.person_id is
 'Calendar identity in this family. Does not grant a role. Children cannot claim profiles.';
alter table public.household_invitations add column person_id uuid;
alter table public.household_invitations add constraint invitation_profile_fk
 foreign key(household_id,person_id) references public.household_people(household_id,id) on delete cascade;
create index invitation_profile_lookup on public.household_invitations(household_id,person_id);

create function private.check_family_profile(h uuid,p uuid,r text) returns void
language plpgsql set search_path='' as $$
begin
 perform 1 from public.household_people where household_id=h and id=p and is_active
  and role=case when r='child' then 'child' else 'adult' end for update;
 if not found or exists(select from public.household_members where household_id=h and person_id=p)
 then raise exception 'Profile unavailable' using errcode='23505';end if;
end $$;

-- Admin choices must not overwrite an existing assignment, even from a stale screen.
create function public.family_profile_action(p_household_id uuid,p_action text,p_person_id uuid default null,
 p_user_id uuid default null,p_name text default null,p_role text default null,p_email text default null,p_color text default null)
returns text language plpgsql security definer set search_path='' as $$
declare h uuid:=p_household_id; pid uuid:=p_person_id; m public.household_members; token text;
begin
 if auth.uid() is null or not private.is_household_admin(h) then raise exception 'Forbidden' using errcode='42501';end if;
 perform 1 from public.household_members where household_id=h and user_id=auth.uid() and role in ('owner','admin') for update;
 if not found then raise exception 'Forbidden' using errcode='42501';end if;
 if p_action in ('create','create_self') then
  if nullif(btrim(p_name),'') is null or length(p_name)>80 or p_role is null or p_role not in ('adult','child')
    or p_color is null or p_color !~ '^#[0-9a-fA-F]{6}$' or (p_action='create_self' and p_role<>'adult') then raise exception 'Invalid profile';end if;
  perform 1 from public.households where id=h for update;
  if exists(select from public.household_people where household_id=h and is_active and lower(btrim(name))=lower(btrim(p_name)))
   then raise exception 'Duplicate profile name' using errcode='23505';end if;
  insert into public.household_people(household_id,name,role,color,sort_order)
   values(h,btrim(p_name),p_role,p_color,(select coalesce(max(sort_order),-1)+1 from public.household_people where household_id=h)) returning id into pid;
  if p_action='create' then return pid::text;end if;
  p_user_id:=auth.uid();
 elsif p_action='invite' then
  perform private.check_family_profile(h,pid,p_role);
  if exists(select from public.household_members hm join auth.users u on u.id=hm.user_id
   where hm.household_id=h and lower(u.email)=lower(btrim(p_email))) then raise exception 'Already a member' using errcode='23505';end if;
  if exists(select from public.household_invitations where household_id=h and (person_id=pid or email=lower(btrim(p_email)))
   and accepted_at is null and revoked_at is null and expires_at>now()) then raise exception 'Already invited' using errcode='23505';end if;
  token:=private.invite_household_member(h,btrim(p_email),p_role);
  update public.household_invitations set person_id=pid where household_id=h and token_hash=encode(sha256(convert_to(token,'UTF8')),'hex');
  return token;
 elsif p_action is null or p_action not in ('link','unlink') then raise exception 'Invalid action';end if;
 select * into m from public.household_members where household_id=h and user_id=p_user_id for update;
 if not found or (m.role in ('owner','admin') and m.user_id<>auth.uid() and not exists(
  select from public.household_members where household_id=h and user_id=auth.uid() and role='owner'))
 then raise exception 'Forbidden' using errcode='42501';end if;
 if p_action='unlink' then
  if pid is null or m.person_id is distinct from pid then raise exception 'Stale selection' using errcode='40001';end if;
  pid:=null;
 else
  if m.person_id is not null then raise exception 'Already assigned' using errcode='23505';end if;
  perform private.check_family_profile(h,pid,m.role);
  if exists(select from public.household_invitations where household_id=h and person_id=pid and accepted_at is null and revoked_at is null and expires_at>now())
   then raise exception 'Already invited' using errcode='23505';end if;
 end if;
 update public.household_members set person_id=pid where household_id=h and user_id=p_user_id;
 return pid::text;
end $$;

-- Existing email confirmation, expiry, token and revocation checks run before this trigger.
create function private.attach_invited_profile() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 perform private.check_family_profile(new.household_id,new.person_id,new.role);
 update public.household_members set person_id=new.person_id
 where household_id=new.household_id and user_id=auth.uid() and role=new.role and person_id is null;
 if not found then raise exception 'Unable to attach profile' using errcode='23505';end if;
 return new;
end $$;
create trigger attach_invited_profile after update of accepted_at on public.household_invitations
 for each row when (old.accepted_at is null and new.accepted_at is not null and new.person_id is not null)
 execute function private.attach_invited_profile();
revoke all on function private.check_family_profile(uuid,uuid,text),private.attach_invited_profile(),
 public.family_profile_action(uuid,text,uuid,uuid,text,text,text,text) from public,anon,authenticated;
grant execute on function public.family_profile_action(uuid,text,uuid,uuid,text,text,text,text) to authenticated;
commit;
