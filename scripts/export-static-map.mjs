import {Pool} from 'pg';
import {readStaticRelease,writeStaticRelease} from '../server/static-map-release.mjs';
const out=process.argv[2],host=process.env.LOCAL_DB_HOST||'127.0.0.1';
if(!out||process.argv.length!==3||!['127.0.0.1','localhost','::1'].includes(host))throw Error('Usage: npm run export:static -- <new output folder>; loopback PostgreSQL only');
const pool=new Pool({host,port:Number(process.env.LOCAL_DB_PORT||55432),database:process.env.LOCAL_DB_NAME||'campus_flow',user:process.env.LOCAL_DB_USER||'campus_flow',password:process.env.LOCAL_DB_PASSWORD});
try{const release=await writeStaticRelease(out,await readStaticRelease(pool));console.log(JSON.stringify(release,null,2));}finally{await pool.end();}
