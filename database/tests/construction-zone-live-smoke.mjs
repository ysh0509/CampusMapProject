import assert from 'node:assert/strict';import {Pool} from 'pg';import {constructionZoneCommand,listConstructionZones} from '../../server/construction-zone-review.mjs';import {makeSnapshotReader} from '../../server/campus-public-data.mjs';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Disposable fixture only');
const pool=new Pool({host:'127.0.0.1',port:55432,database:process.env.LOCAL_DB_NAME,user:'campus_flow'}),actor='10000000-0000-0000-0000-000000000099',reason='Synthetic construction polygon for isolated closure regression';
try{
 const edge=(await pool.query("select id,st_asgeojson(st_lineinterpolatepoint(path_geometry,.5))::jsonb->'coordinates' as point from campus_flow.routing_edges where scope='OUTDOOR' and is_active order by id limit 1")).rows[0];assert.ok(edge);
 const read=async()=>JSON.parse((await makeSnapshotReader(pool).read()).body).tables;
 assert.ok((await read()).outdoor_edges.some(e=>e.id===edge.id));
 const [x,y]=edge.point,d=.000003,rings=[[[x-d,y-d],[x+d,y-d],[x+d,y+d],[x-d,y+d],[x-d,y-d]]];
 await assert.rejects(constructionZoneCommand(pool,actor,{action:'create_zone',name:'Unverified construction',rings,reason,confirmObserved:false}),/확인/);
 const z=await constructionZoneCommand(pool,actor,{action:'create_zone',name:'Synthetic closure',rings,reason,confirmObserved:true});
 const closed=await read();assert.equal(closed.outdoor_edges.some(e=>e.id===edge.id),false);assert.ok(closed.construction_zones.some(c=>c.id===z.zone_id));
 const still=(await pool.query('select is_active from campus_flow.routing_edges where id=$1',[edge.id])).rows[0];assert.equal(still.is_active,true);
 await constructionZoneCommand(pool,actor,{action:'review_zone',zoneId:z.zone_id,state:'OPEN',reason,confirmObserved:true});
 assert.ok((await read()).outdoor_edges.some(e=>e.id===edge.id));assert.equal((await listConstructionZones(pool)).find(v=>v.id===z.zone_id).active,false);
 const structure=(await pool.query("select count(*)::int n from campus_geo.physical_structure_members m join campus_geo.physical_building_structures s on s.id=m.structure_id where s.code='DGU-STRUCTURE-NAMSAN-NEW-ENGINEERING' and m.relationship_state='REPORTED'")).rows[0].n;assert.equal(structure,2);
 assert.equal((await pool.query('select count(*)::int n from campus_geo.structure_floor_links')).rows[0].n,0);assert.equal((await pool.query('select count(*)::int n from campus_geo.structure_access_observations where position is null')).rows[0].n,2);
 console.log(JSON.stringify({zoneClosure:true,noGeometryDeletion:true,reopen:true,reportedStructureMembers:2,unverifiedFloorLinks:0}));
}finally{await pool.end();}
