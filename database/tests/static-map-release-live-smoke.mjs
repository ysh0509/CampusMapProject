import assert from 'node:assert/strict';import {Pool} from 'pg';import {readStaticRelease,writeStaticRelease} from '../../server/static-map-release.mjs';import {mkdtemp,readFile,readdir} from 'node:fs/promises';import {tmpdir} from 'node:os';import path from 'node:path';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Disposable only');
const pool=new Pool({host:'127.0.0.1',port:55432,user:'campus_flow',database:process.env.LOCAL_DB_NAME});
try{
 const before=await readStaticRelease(pool),t=before.snapshot.tables,edge=t.outdoor_edges[0],area=t.outdoor_walkable_areas[0];assert.ok(edge&&area);
 const actor=(await pool.query("select id from campus_flow.admin_principals where login_id='synthetic-admin@example.invalid'")).rows[0].id;
 // Actual DB future restriction and planned construction; no private metadata
 // or pending candidate appears in the public output.
 await pool.query("insert into campus_ops.route_reviews(edge_id,review_kind,restriction,value,effective_from,effective_until,reviewer_id,reason) values($1,'RESTRICTION','CLOSED',0,now()+interval '10 minutes',now()+interval '30 minutes',$2,'DISPOSABLE future static closure')",[edge.id,actor]);
 const z=(await pool.query("insert into campus_ops.construction_zones(campus_id,name,geometry,source_ref,created_by) select campus_id,'DISPOSABLE FUTURE ZONE',st_multi(st_buffer(st_pointonsurface(polygon)::geography,0.5)::geometry),'{\"fixture\":true}', $2 from campus_geo.outdoor_walkable_areas where id=$1 returning id",[area.id,actor])).rows[0];
 await pool.query("insert into campus_ops.construction_zone_reviews(zone_id,state,effective_from,effective_until,reviewer_id,reason) values($1,'CLOSED',now()+interval '10 minutes',now()+interval '30 minutes',$2,'DISPOSABLE future construction')",[z.id,actor]);
 const next=await readStaticRelease(pool),nt=next.snapshot.tables;assert.equal(nt.outdoor_edges.some(x=>x.id===edge.id),false);assert.equal(nt.outdoor_walkable_areas.some(x=>x.id===area.id),false);assert.equal(nt.construction_zones.some(x=>x.id===z.id),false);assert.notEqual(next.release.revision,before.release.revision);
 const root=await mkdtemp(path.join(tmpdir(),'static-smoke-')),out=path.join(root,'release');
 await writeStaticRelease(out,next);await assert.rejects(writeStaticRelease(out,next),/already exists/);
 assert.deepEqual((await readdir(out)).sort(),['.nojekyll','assets','css','html','index.html','js','map-data','mobile'].sort());
 assert.equal((await readFile(path.join(out,'map-data/snapshot.json'),'utf8')).includes('DISPOSABLE future static closure'),false);
 console.log(JSON.stringify({futureRestrictedEdgeExcluded:true,futureConstructionAreaExcluded:true,futurePrivateReasonExcluded:true,newRevision:true,overwriteDenied:true,publicAllowList:true}));
}finally{await pool.end();}
