import {randomUUID} from 'node:crypto';
export const FLOOR_GRAPH_GENERATOR_ID='21000000-0000-0000-0000-000000000004';
const CHUNK=256;
async function chunks(c,rows,statement,params,chunkSize=CHUNK){
 let count=0;for(let i=0;i<rows.length;i+=chunkSize){const batch=rows.slice(i,i+chunkSize);
  const result=await c.query(statement,[...params,JSON.stringify(batch)]);
  if(result.rowCount!==batch.length)throw Error('Floor graph evidence insert count mismatch');count+=result.rowCount;
 }return count;
}
/** Validated input, caller-owned PostgreSQL transaction; no public graph write. */
export async function persistFloorGraph(c,recId,source,planId,normalized){
 const publishCandidates=normalized.status==='REVIEW_REQUIRED';
 const ids=new Map(),nodeRows=[],edgeRows=[],nodeCandidates=[],edgeCandidates=[];
 const featureSet=JSON.stringify({scope:'INDOOR',method:'FLOORPLAN_VECTOR',reconstructionId:recId});
 for(const n of normalized.nodes){
  const candidateId=publishCandidates?randomUUID():null;
  if(publishCandidates){
   ids.set(n.id,candidateId);
   nodeCandidates.push({id:candidateId,confidence:n.confidence,geometry:{type:'Point',coordinates:n.point},payload:{scope:'INDOOR',planId,reconstructionId:recId,floorId:source.floor_id,buildingId:source.building_id,name:`자동 후보 ${n.id}`,kind:n.kind,point:n.point,confidence:n.confidence,localKey:n.id,roomFeatureOrdinal:n.roomFeatureOrdinal??null}});
  }
  nodeRows.push({local_key:n.id,kind:n.kind,x:n.point[0],y:n.point[1],confidence:n.confidence,evidence:n.evidence,candidate_id:candidateId,room_feature_ordinal:n.roomFeatureOrdinal??null});
 }
 for(const e of normalized.edges){
  const candidateId=publishCandidates?randomUUID():null,geometry={type:'LineString',coordinates:e.points};
  if(publishCandidates){
   const from=ids.get(e.from),to=ids.get(e.to);
   if(!from||!to||from===to)throw Error('Floor graph candidate endpoint mismatch');
   edgeCandidates.push({id:candidateId,confidence:e.confidence,geometry,payload:{scope:'INDOOR',planId,reconstructionId:recId,fromCandidateId:from,toCandidateId:to,kind:'WALK',direction:'BIDIRECTIONAL',lengthPx:e.lengthPx,coordinates:e.points,confidence:e.confidence,localKey:e.id}});
  }
  edgeRows.push({local_key:e.id,from_key:e.from,to_key:e.to,geometry,length_px:e.lengthPx,confidence:e.confidence,evidence:e.evidence,candidate_id:candidateId});
 }
 const candidateSQL=`insert into campus_flow.candidates(id,campus_id,entity_kind,generator_version_id,candidate_score,feature_set,original_geometry,original_payload)
 select r.id,$1,$2::campus_flow.candidate_entity_kind,$3,r.confidence,$4::jsonb,st_setsrid(st_geomfromgeojson(r.geometry),0),r.payload
 from jsonb_to_recordset($5::jsonb) as r(id uuid,confidence double precision,geometry jsonb,payload jsonb)`;
 const nodeSQL=`insert into campus_geo.reconstruction_nodes(reconstruction_id,local_key,kind,point,confidence,evidence,candidate_id,room_feature_ordinal)
 select $1,r.local_key,r.kind,st_setsrid(st_makepoint(r.x,r.y),0),r.confidence,coalesce(r.evidence,'null'::jsonb),r.candidate_id,r.room_feature_ordinal
 from jsonb_to_recordset($2::jsonb) as r(local_key text,kind text,x double precision,y double precision,confidence double precision,evidence jsonb,candidate_id uuid,room_feature_ordinal integer)`;
 const edgeSQL=`insert into campus_geo.reconstruction_edges(reconstruction_id,local_key,from_key,to_key,line,length_px,confidence,evidence,candidate_id)
 select $1,r.local_key,r.from_key,r.to_key,st_setsrid(st_geomfromgeojson(r.geometry),0),r.length_px,r.confidence,coalesce(r.evidence,'null'::jsonb),r.candidate_id
 from jsonb_to_recordset($2::jsonb) as r(local_key text,from_key text,to_key text,geometry jsonb,length_px double precision,confidence double precision,evidence jsonb,candidate_id uuid)`;
 // Candidate and node FKs intentionally resolve before edge insertion.
 const nc=await chunks(c,nodeCandidates,candidateSQL,[source.campus_id,'NODE',FLOOR_GRAPH_GENERATOR_ID,featureSet]);
 const nr=await chunks(c,nodeRows,nodeSQL,[recId]);
 const ec=await chunks(c,edgeCandidates,candidateSQL,[source.campus_id,'EDGE',FLOOR_GRAPH_GENERATOR_ID,featureSet]);
 const er=await chunks(c,edgeRows,edgeSQL,[recId]);
 return {nodes:nr,edges:er,candidates:nc+ec};
}
