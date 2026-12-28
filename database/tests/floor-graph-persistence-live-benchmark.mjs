import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {performance} from 'node:perf_hooks';import {Pool} from 'pg';import {persistFloorGraph,FLOOR_GRAPH_GENERATOR_ID as GEN} from '../../server/floorplan-graph-persistence.mjs';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Explicit disposable DB required');
const pool=new Pool({host:'127.0.0.1',port:55432,user:'campus_flow',database:process.env.LOCAL_DB_NAME});
const c=await pool.connect(),source=(await c.query(`select p.id,p.checksum_sha256,f.id floor_id,f.building_id,b.campus_id from campus_flow.floor_plans p join campus_flow.floors f on f.id=p.floor_id join campus_flow.buildings b on b.id=f.building_id where p.is_current limit 1`)).rows[0];
assert.ok(source);const N=512,nodes=[],edges=[];
for(let i=0;i<N;i++){const point=[i%32*4+10,Math.floor(i/32)*4+10],id='n'+i;nodes.push({id,kind:'WAYPOINT',point,confidence:.68,evidence:i%2?{source:'SYNTHETIC'}:null});if(i){const a=nodes[i-1];edges.push({id:'e'+i,from:a.id,to:id,points:[a.point,point],lengthPx:Math.hypot(point[0]-a.point[0],point[1]-a.point[1]),confidence:.68,evidence:{source:'SYNTHETIC'}});}}
const old=async(db,rec,s,plan,graph)=>{
 let calls=0;const q=(sql,args)=>{calls++;return db.query(sql,args);};const ids=new Map(),review=graph.status==='REVIEW_REQUIRED';
 async function candidate(kind,payload,geometry){return (await q(`insert into campus_flow.candidates(campus_id,entity_kind,generator_version_id,candidate_score,feature_set,original_geometry,original_payload) values($1,$2,$3,$4,$5::jsonb,st_setsrid(st_geomfromgeojson($6::jsonb),0),$7::jsonb) returning id`,[s.campus_id,kind,GEN,payload.confidence,JSON.stringify({scope:'INDOOR',method:'FLOORPLAN_VECTOR',reconstructionId:rec}),JSON.stringify(geometry),JSON.stringify(payload)])).rows[0].id;}
 for(const n of graph.nodes){let id=null;if(review){id=await candidate('NODE',{scope:'INDOOR',planId:plan,reconstructionId:rec,floorId:s.floor_id,buildingId:s.building_id,name:`자동 후보 ${n.id}`,kind:n.kind,point:n.point,confidence:n.confidence,localKey:n.id,roomFeatureOrdinal:n.roomFeatureOrdinal??null},{type:'Point',coordinates:n.point});ids.set(n.id,id);}await q(`insert into campus_geo.reconstruction_nodes(reconstruction_id,local_key,kind,point,confidence,evidence,candidate_id,room_feature_ordinal) values($1,$2,$3,st_setsrid(st_makepoint($4,$5),0),$6,$7::jsonb,$8,$9)`,[rec,n.id,n.kind,...n.point,n.confidence,JSON.stringify(n.evidence),id,n.roomFeatureOrdinal??null]);}
 for(const e of graph.edges){let id=null;const geometry={type:'LineString',coordinates:e.points};if(review)id=await candidate('EDGE',{scope:'INDOOR',planId:plan,reconstructionId:rec,fromCandidateId:ids.get(e.from),toCandidateId:ids.get(e.to),kind:'WALK',direction:'BIDIRECTIONAL',lengthPx:e.lengthPx,coordinates:e.points,confidence:e.confidence,localKey:e.id},geometry);await q(`insert into campus_geo.reconstruction_edges(reconstruction_id,local_key,from_key,to_key,line,length_px,confidence,evidence,candidate_id) values($1,$2,$3,$4,st_setsrid(st_geomfromgeojson($5::jsonb),0),$6,$7,$8::jsonb,$9)`,[rec,e.id,e.from,e.to,JSON.stringify(geometry),e.lengthPx,e.confidence,JSON.stringify(e.evidence),id]);}
 return {calls};
};
const projection=async id=>{
 const ns=(await c.query(`select n.local_key,n.kind,st_asgeojson(n.point)::jsonb as geometry,n.confidence,n.evidence,n.room_feature_ordinal,x.entity_kind,x.candidate_score,x.feature_set-'reconstructionId' feature_set,x.original_payload-'reconstructionId' payload,st_asgeojson(x.original_geometry)::jsonb as original_geometry from campus_geo.reconstruction_nodes n left join campus_flow.candidates x on x.id=n.candidate_id where n.reconstruction_id=$1 order by local_key`,[id])).rows;
 const es=(await c.query(`select e.local_key,e.from_key,e.to_key,st_asgeojson(e.line)::jsonb as geometry,e.length_px,e.confidence,e.evidence,x.entity_kind,x.candidate_score,x.feature_set-'reconstructionId' feature_set,x.original_payload-array['reconstructionId','fromCandidateId','toCandidateId'] payload,st_asgeojson(x.original_geometry)::jsonb as original_geometry,a.local_key as candidate_from,b.local_key as candidate_to from campus_geo.reconstruction_edges e left join campus_flow.candidates x on x.id=e.candidate_id left join campus_geo.reconstruction_nodes a on a.reconstruction_id=e.reconstruction_id and a.candidate_id::text=x.original_payload->>'fromCandidateId' left join campus_geo.reconstruction_nodes b on b.reconstruction_id=e.reconstruction_id and b.candidate_id::text=x.original_payload->>'toCandidateId' where e.reconstruction_id=$1 order by e.local_key`,[id])).rows;
 return {ns,es};
};
async function run(fn,status,capture=false){
 await c.query('begin');try{
  const id=randomUUID(),version=(await c.query('select coalesce(max(version),0)+1 as v from campus_geo.floor_reconstructions where source_plan_id=$1',[source.id])).rows[0].v;
  await c.query(`insert into campus_geo.floor_reconstructions(id,source_plan_id,version,algorithm_version,source_sha256,status,width,height,transform,quality,analysis_hash) values($1,$2,$3,'SYNTHETIC_BENCH',$4,$5,1000,1000,'[[1,0,0],[0,1,0],[0,0,1]]','{}',repeat('a',64))`,[id,source.id,version,source.checksum_sha256,status]);
  let queries=0;const proxy={query:(...a)=>{queries++;return c.query(...a);}};const t=performance.now();await fn(proxy,id,source,source.id,{status,nodes,edges});const time=performance.now()-t;
  const result=capture?await projection(id):null;
  assert.equal((await c.query(`select count(*)::int n from campus_flow.routing_nodes where reconstruction_id=$1`,[id])).rows[0].n,0);
  return {time,queries,result};
 }finally{await c.query('rollback');}
}
function median(a){return [...a].sort((a,b)=>a-b)[Math.floor(a.length/2)];}
try{
 const measurements=[];
 for(const status of ['REVIEW_REQUIRED','HOLD']){
  const a=await run(old,status,true),b=await run(persistFloorGraph,status,true);assert.deepEqual(b.result,a.result);assert.equal(b.result.ns.length,N);assert.equal(b.result.es.length,N-1);
  if(status==='REVIEW_REQUIRED')assert.ok(b.result.es.every(e=>e.candidate_from===e.from_key&&e.candidate_to===e.to_key));else assert.ok(b.result.es.every(e=>e.payload===null)&&b.result.ns.every(n=>n.payload===null));
  const before=[],after=[];for(let i=0;i<5;i++){for(const [fn,arr] of i%2?[[persistFloorGraph,after],[old,before]]:[[old,before],[persistFloorGraph,after]])arr.push((await run(fn,status)).time);}
  measurements.push({status,oldQueries:a.queries,newQueries:b.queries,beforeMs:median(before),afterMs:median(after),before,after});
 }
 console.log(JSON.stringify({nodes:N,edges:N-1,exactProjection:true,allTransactionsRolledBack:true,publicRoutingChanged:false,measurements},null,2));
}finally{c.release();await pool.end();}
