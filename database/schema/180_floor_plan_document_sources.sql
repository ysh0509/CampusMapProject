begin;
create table if not exists campus_geo.floor_plan_documents(
 document_sha256 text primary key check(document_sha256 ~ '^[a-f0-9]{64}$'),
 private_object_key text not null unique,byte_count bigint not null check(byte_count between 1 and 8388608),
 page_count int not null check(page_count between 1 and 200),created_at timestamptz not null default now(),
 check(private_object_key='private-documents/'||document_sha256||'.pdf')
);
create table if not exists campus_geo.floor_plan_document_pages(
 plan_id uuid primary key references campus_flow.floor_plans(id) on delete restrict,
 document_sha256 text not null references campus_geo.floor_plan_documents(document_sha256) on delete restrict,
 page_number int not null check(page_number between 1 and 200),rendered_sha256 text not null check(rendered_sha256~'^[a-f0-9]{64}$'),
 renderer_version text not null,room_text_tokens jsonb not null default '[]'::jsonb check(jsonb_typeof(room_text_tokens)='array' and jsonb_array_length(room_text_tokens)<=256),created_at timestamptz not null default now()
);
create index if not exists floor_plan_document_page_idx on campus_geo.floor_plan_document_pages(document_sha256,page_number);
create or replace function campus_geo.guard_pdf_page_binding() returns trigger language plpgsql as $$
begin
 if not exists(select 1 from campus_geo.floor_plan_documents d join campus_flow.floor_plans p on p.id=new.plan_id where d.document_sha256=new.document_sha256 and new.page_number<=d.page_count and p.checksum_sha256=new.rendered_sha256) then raise exception 'PDF page does not bind to its rendered floor-plan source' using errcode='23514';end if;return new;
end$$;
create or replace trigger floor_document_page_guard before insert on campus_geo.floor_plan_document_pages for each row execute function campus_geo.guard_pdf_page_binding();
create or replace trigger floor_plan_documents_immutable before update or delete on campus_geo.floor_plan_documents for each row execute function campus_flow.reject_history_mutation();
create or replace trigger floor_plan_document_pages_immutable before update or delete on campus_geo.floor_plan_document_pages for each row execute function campus_flow.reject_history_mutation();
revoke all on campus_geo.floor_plan_documents,campus_geo.floor_plan_document_pages from public;
commit;
