import { hashPassword } from './local-admin-auth.mjs';
const error=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode});
const validId=id=>typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
const roles=new Set(['SUPER_ADMIN','APPROVER']);
export async function listAccounts(pool,user){if(user?.role!=='superadmin')throw error('상위 관리자 권한 필요',403);return (await pool.query(`select p.id,p.login_id::text as email,p.role::text,p.is_active,p.created_at,p.updated_at from campus_flow.admin_principals p join campus_auth.credentials c on c.principal_id=p.id order by p.login_id`)).rows;}
export async function changeAccount(pool,user,input){
 if(user?.role!=='superadmin')throw error('상위 관리자 권한 필요',403);
 const action=input?.action;if(!['create','change_role','set_active','reset_password'].includes(action))throw error('지원되지 않는 계정 변경');
 if(action!=='create'&&!validId(input.id))throw error('올바른 계정 ID 필요');
 if((action==='create'||action==='change_role')&&!roles.has(input.role))throw error('올바른 역할 필요');
 if(action==='set_active'&&typeof input.active!=='boolean')throw error('올바른 활성 상태 필요');
 const email=String(input.email||'').trim().toLowerCase();if(action==='create'&&(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254))throw error('올바른 이메일 필요');
 let hash=null;if(action==='create'||action==='reset_password'){try{hash=await hashPassword(input.password);}catch(e){throw error(e.message);}}
 const c=await pool.connect();try{
  await c.query('begin');await c.query(`select pg_advisory_xact_lock(hashtext('campus-local-admin-bootstrap'))`);
  const actor=await c.query(`select p.id from campus_flow.admin_principals p join campus_auth.credentials cr on cr.principal_id=p.id where p.id=$1 and p.role='SUPER_ADMIN' and p.is_active for update`,[user.id]);if(!actor.rowCount)throw error('현재 상위 관리자 권한 필요',403);
  let id,before=null,after=null;
  if(action==='create'){
   const result=await c.query(`insert into campus_flow.admin_principals(login_id,role,is_active) values($1,$2,true) returning id,login_id::text as email,role::text,is_active`,[email,input.role]);after=result.rows[0];id=after.id;await c.query(`insert into campus_auth.credentials(principal_id,password_hash) values($1,$2)`,[id,hash]);
  }else{
   id=input.id;const result=await c.query(`select p.id,p.login_id::text as email,p.role::text,p.is_active from campus_flow.admin_principals p join campus_auth.credentials cr on cr.principal_id=p.id where p.id=$1 for update`,[id]);before=result.rows[0];if(!before)throw error('계정을 찾을 수 없습니다.',404);
   const removingLast=before.is_active&&before.role==='SUPER_ADMIN'&&((action==='change_role'&&input.role!=='SUPER_ADMIN')||(action==='set_active'&&!input.active));
   if(removingLast){const n=await c.query(`select count(*)::int n from campus_flow.admin_principals p join campus_auth.credentials cr on cr.principal_id=p.id where p.role='SUPER_ADMIN' and p.is_active`);if(n.rows[0].n<=1)throw error('마지막 활성 상위 관리자는 비활성화하거나 강등할 수 없습니다.',409);}
   if(action==='change_role')await c.query(`update campus_flow.admin_principals set role=$2 where id=$1`,[id,input.role]);
   if(action==='set_active')await c.query(`update campus_flow.admin_principals set is_active=$2 where id=$1`,[id,input.active]);
   await c.query(`update campus_auth.credentials set password_hash=coalesce($2,password_hash),generation=generation+1,updated_at=now() where principal_id=$1`,[id,hash]);
   after=(await c.query(`select id,login_id::text as email,role::text,is_active from campus_flow.admin_principals where id=$1`,[id])).rows[0];
  }
  // Never store password or verifier in audit events.
  await c.query(`insert into campus_flow.audit_events(actor_id,action,target_type,target_id,risk_level,before_state,after_state,reason) values($1,$2,'admin_principal',$3,'HIGH',$4::jsonb,$5::jsonb,'Local account administration')`,[user.id,`LOCAL_ADMIN_${action.toUpperCase()}`,id,before?JSON.stringify(before):null,JSON.stringify(after)]);
  await c.query('commit');return after;
 }catch(e){await c.query('rollback');if(e.code==='23505')throw error('이미 등록된 계정입니다.',409);throw e;}finally{c.release();}
}
