begin;
create table if not exists campus_geo.floor_plan_replacements(
 id uuid primary key default gen_random_uuid(),
 floor_id uuid not null references campus_flow.floors(id) on delete restrict,
 prior_plan_id uuid not null references campus_flow.floor_plans(id) on delete restrict,
 draft_plan_id uuid not null unique references campus_flow.floor_plans(id) on delete restrict,
 state text not null default 'DRAFT' check(state in('DRAFT','REVIEWED','ACTIVATED','CANCELLED')),
 reviewed_reconstruction_id uuid references campus_geo.floor_reconstructions(id) on delete restrict,
 created_by uuid not null,created_at timestamptz not null default now(),
 reviewed_by uuid,reviewed_at timestamptz,review_reason text,
 resolved_by uuid,resolved_at timestamptz,resolution_reason text,
 check(prior_plan_id<>draft_plan_id),
 check((state in('REVIEWED','ACTIVATED') and reviewed_reconstruction_id is not null and reviewed_by is not null and reviewed_at is not null and length(review_reason)>0) or state in('DRAFT','CANCELLED')),
 check((state in('ACTIVATED','CANCELLED') and resolved_by is not null and resolved_at is not null and length(resolution_reason)>0) or state in('DRAFT','REVIEWED'))
);
create unique index if not exists floor_replacement_single_pending on campus_geo.floor_plan_replacements(floor_id) where state in('DRAFT','REVIEWED');
create or replace function campus_geo.guard_floor_replacement() returns trigger language plpgsql as $$
declare old_plan campus_flow.floor_plans%rowtype;new_plan campus_flow.floor_plans%rowtype;rec campus_geo.floor_reconstructions%rowtype;
begin
 if tg_op='DELETE' then raise exception 'Replacement history is append-only' using errcode='55000';end if;
 select * into old_plan from campus_flow.floor_plans where id=new.prior_plan_id;
 select * into new_plan from campus_flow.floor_plans where id=new.draft_plan_id;
 if old_plan.floor_id is distinct from new.floor_id or new_plan.floor_id is distinct from new.floor_id or new_plan.version<=old_plan.version then raise exception 'Replacement plan/floor binding mismatch' using errcode='23514';end if;
 if tg_op='INSERT' then
  if new.state<>'DRAFT' or not old_plan.is_current or new_plan.is_current or new.reviewed_reconstruction_id is not null or new.reviewed_by is not null or new.resolved_by is not null then raise exception 'Draft must preserve previous current plan' using errcode='23514';end if;
 else
  if (to_jsonb(new)-array['state','reviewed_reconstruction_id','reviewed_by','reviewed_at','review_reason','resolved_by','resolved_at','resolution_reason']) is distinct from (to_jsonb(old)-array['state','reviewed_reconstruction_id','reviewed_by','reviewed_at','review_reason','resolved_by','resolved_at','resolution_reason']) then raise exception 'Replacement identity is immutable' using errcode='55000';end if;
  if not ((old.state='DRAFT' and new.state in('REVIEWED','CANCELLED')) or (old.state='REVIEWED' and new.state in('ACTIVATED','CANCELLED'))) then raise exception 'Invalid replacement state transition' using errcode='23514';end if;
  if old.reviewed_reconstruction_id is not null and (new.reviewed_reconstruction_id,new.reviewed_by,new.reviewed_at,new.review_reason) is distinct from (old.reviewed_reconstruction_id,old.reviewed_by,old.reviewed_at,old.review_reason) then raise exception 'Draft review evidence immutable' using errcode='55000';end if;
 end if;
 if new.state in('DRAFT','REVIEWED','CANCELLED') and new_plan.is_current then raise exception 'Nonactivated draft cannot be current' using errcode='23514';end if;
 if new.state in('REVIEWED','ACTIVATED') then
  select * into rec from campus_geo.floor_reconstructions where id=new.reviewed_reconstruction_id;
  if rec.source_plan_id is distinct from new.draft_plan_id or rec.status<>'APPROVED' or rec.is_active is distinct from (new.state='ACTIVATED') then raise exception 'Replacement reconstruction state mismatch' using errcode='23514';end if;
 end if;
 if new.state='ACTIVATED' and (old_plan.is_current or not new_plan.is_current) then raise exception 'Atomic current plan switch required' using errcode='23514';end if;
 return new;
end$$;
create or replace trigger floor_replacement_guard before insert or update or delete on campus_geo.floor_plan_replacements for each row execute function campus_geo.guard_floor_replacement();
revoke all on campus_geo.floor_plan_replacements from public;
commit;
