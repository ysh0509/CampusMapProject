import { randomBytes, createHash, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
const scrypt=promisify(scryptCb);
const digest=(value)=>createHash('sha256').update(value).digest('hex');
const COOKIE='campus_local_session';
export async function hashPassword(password){
 if(typeof password!=='string'||password.length<12||password.length>256)throw new Error('Password must contain 12–256 characters');
 const salt=randomBytes(16).toString('hex'); const key=await scrypt(password,salt,64);
 return `scrypt:${salt}:${key.toString('hex')}`;
}
export function makeLocalAdminAuth(pool,{email=process.env.LOCAL_ADMIN_EMAIL,hash=process.env.LOCAL_ADMIN_PASSWORD_HASH,now=Date.now}={}){
 const sessions=new Map(); let failures=0, lockedUntil=0;const [algorithm,salt,expected]=String(hash||'').split(':');
 const configured=Boolean(email&&algorithm==='scrypt'&&/^[a-f0-9]{32}$/.test(salt||'')&&/^[a-f0-9]{128}$/.test(expected||''));
 const cookieValue=(req)=>String(req.headers.cookie||'').split(';').map(v=>v.trim()).find(v=>v.startsWith(`${COOKIE}=`))?.slice(COOKIE.length+1);
 async function principal(){
   if(!configured)return null;
   const result=await pool.query(`select id,login_id::text as email,role::text,is_active from campus_flow.admin_principals where login_id=$1 and is_active and role in ('APPROVER','SUPER_ADMIN')`,[email]);
   const p=result.rows[0]; return p?{id:p.id,email:p.email,role:p.role==='SUPER_ADMIN'?'superadmin':'admin',is_active:true}:null;
 }
 async function getUser(req){
   const token=cookieValue(req); if(!token)return null;
   const key=digest(token),record=sessions.get(key);
   if(!record||record.expires<=now()){sessions.delete(key);return null;}
   const user=await principal(); if(!user||user.id!==record.id){sessions.delete(key);return null;} return user;
 }
 function revoke(req,res){const token=cookieValue(req);if(token)sessions.delete(digest(token));res.setHeader('Set-Cookie',`${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);}
 async function login(req,res,body){
   if(!configured)throw Object.assign(new Error('로컬 관리자 설정이 필요합니다.'),{statusCode:503});
   if(now()<lockedUntil)throw Object.assign(new Error('로그인 시도가 너무 많습니다.'),{statusCode:429});
   const validInput=typeof body?.password==='string'&&body.password.length<=256;
   const key=await scrypt(validInput?body.password:'invalid',salt,64);
   const correct=timingSafeEqual(key,Buffer.from(expected,'hex'))&&validInput&&String(body.email).toLowerCase()===email.toLowerCase();
   const user=correct?await principal():null;
   if(!user){if(++failures>=5){lockedUntil=now()+60000;failures=0;}throw Object.assign(new Error('로그인 정보가 일치하지 않습니다.'),{statusCode:401});}
   failures=0;revoke(req,res);for(const [k,v] of sessions)if(v.expires<=now())sessions.delete(k);
   if(sessions.size>=64)sessions.delete(sessions.keys().next().value);
   const token=randomBytes(32).toString('hex');sessions.set(digest(token),{id:user.id,expires:now()+8*3600000});
   res.setHeader('Set-Cookie',`${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=28800`);return user;
 }
 return {configured,getUser,login,revoke};
}
