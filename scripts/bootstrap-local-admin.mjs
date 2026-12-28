// Operator-run bootstrap on the explicitly selected loopback PostgreSQL only.
// Does not read or migrate the retired service. No plaintext password is saved.
import { Pool } from 'pg';
import { hashPassword } from '../server/local-admin-auth.mjs';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { readFile } from 'node:fs/promises';
const host=process.env.LOCAL_DB_HOST||'127.0.0.1';if(!['127.0.0.1','localhost','::1'].includes(host))throw Error('Local database only');
if(!process.stdin.isTTY)throw Error('Interactive terminal required');
const pool=new Pool({host,port:Number(process.env.LOCAL_DB_PORT||55432),database:process.env.LOCAL_DB_NAME||'campus_flow',user:process.env.LOCAL_DB_USER||'campus_flow',password:process.env.LOCAL_DB_PASSWORD});
let muted=false;const output=new Writable({write(chunk,_encoding,cb){if(!muted)process.stdout.write(chunk);cb();}});
const rl=createInterface({input:process.stdin,output,terminal:true});
try{
 const email=(await rl.question('Local administrator email: ')).trim().toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254)throw Error('Invalid email');
 process.stdout.write('Password (12+ characters): ');muted=true;const password=await rl.question('');process.stdout.write('\nRepeat password: ');const repeated=await rl.question('');muted=false;process.stdout.write('\n');if(password!==repeated)throw Error('Passwords differ');
 const hash=await hashPassword(password);const client=await pool.connect();
 try{await client.query('begin');await client.query(await readFile(new URL('../database/schema/070_local_auth.sql',import.meta.url),'utf8').then(s=>s.replace(/^begin;\s*|\s*commit;\s*$/gi,'')));await client.query(`select pg_advisory_xact_lock(hashtext('campus-local-admin-bootstrap'))`);
   const exists=await client.query(`select 1 from campus_flow.admin_principals p join campus_auth.credentials c on p.id=c.principal_id where p.role='SUPER_ADMIN' and p.is_active limit 1`);if(exists.rowCount)throw Error('A local super administrator already exists; use the account management screen.');
   const principal=await client.query(`insert into campus_flow.admin_principals(login_id,role,is_active) values($1,'SUPER_ADMIN',true) returning id`,[email]);await client.query(`insert into campus_auth.credentials(principal_id,password_hash) values($1,$2)`,[principal.rows[0].id,hash]);await client.query(`insert into campus_flow.audit_events(actor_id,action,target_type,target_id,risk_level,reason) values($1,'LOCAL_ADMIN_BOOTSTRAP','admin_principal',$2,'HIGH','Explicit loopback operator bootstrap')`,[principal.rows[0].id,principal.rows[0].id]);await client.query('commit');console.log('Local administrator registered. Start with LOCAL_ADMIN_AUTH=required.');
 }catch(e){await client.query('rollback');throw e;}finally{client.release();}
}finally{rl.close();await pool.end();}
