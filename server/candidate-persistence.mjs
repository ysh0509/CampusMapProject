// Bound each statement while retaining a single caller transaction. Every row
// keeps its complete original evidence; no approval or deduplication implied.
export async function insertNodeCandidateBatches(client,{campusId,generatorId,jobId,candidates,onProgress=()=>{},batchSize=256}) {
 if(!Number.isInteger(batchSize)||batchSize<1||batchSize>512)throw new RangeError('Invalid candidate batch size');
 for(let start=0;start<candidates.length;start+=batchSize){
  const subset=candidates.slice(start,start+batchSize).map(candidate=>({score:candidate.score,feature_set:candidate.featureSet,lng:candidate.coordinate[0],lat:candidate.coordinate[1],payload:{...candidate.payload,candidateKey:candidate.key}}));
  await client.query(`insert into campus_flow.candidates (
    campus_id, entity_kind, generator_version_id, processing_job_id, candidate_score, feature_set, original_geometry, original_payload
  ) select $1,'NODE',$2,$3,r.score,r.feature_set,st_setsrid(st_makepoint(r.lng,r.lat),4326),r.payload
    from jsonb_to_recordset($4::jsonb) as r(score double precision,feature_set jsonb,lng double precision,lat double precision,payload jsonb)`,
   [campusId,generatorId,jobId,JSON.stringify(subset)]);
  onProgress(Math.min(start+batchSize,candidates.length),candidates.length);
 }
}
