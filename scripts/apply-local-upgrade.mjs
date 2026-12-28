import { Pool } from 'pg';
import { readFile } from 'node:fs/promises';
const host=process.env.LOCAL_DB_HOST||'127.0.0.1';if(!['127.0.0.1','localhost','::1'].includes(host))throw Error('Only loopback database upgrades are allowed');
if(process.argv[2]!=='--apply-additive')throw Error('Usage: npm run local:upgrade -- --apply-additive (backup existing database first)');
const pool=new Pool({host,port:Number(process.env.LOCAL_DB_PORT||55432),database:process.env.LOCAL_DB_NAME||'campus_flow',user:process.env.LOCAL_DB_USER||'campus_flow',password:process.env.LOCAL_DB_PASSWORD});const c=await pool.connect();
try{const core=await c.query(`select to_regclass('campus_flow.routing_nodes') as nodes,to_regclass('campus_flow.candidate_decisions') as decisions,to_regclass('campus_flow.map_source_paths') as sources`);if(Object.values(core.rows[0]).some(v=>v===null))throw Error('Existing Phase 4 schema required; initialize a fresh separate DB with ordered schema files');
 for(const f of ['070_local_auth.sql','080_local_operations.sql','090_vertical_connectors.sql','100_local_route_reviews.sql','110_map_revision.sql','120_legacy_staging.sql','130_topology_bindings.sql','140_floor_reconstruction.sql','150_path_evidence_normalization.sql','160_room_features.sql']){await c.query(await readFile(new URL(`../database/schema/${f}`,import.meta.url),'utf8'));console.log('Applied additive schema',f);}console.log('Local additive upgrade complete. Legacy public tables are not changed.');
}catch(e){await c.query('rollback').catch(()=>{});throw e;}finally{c.release();await pool.end();}
