// Derive immutable review lookup from one dashboard response, retaining exact
// approval-key and candidate semantics. Callers replace arrays on refresh.
export function makeApprovalIndex(candidates){
 const approved=new Map();for(const c of candidates){const k=(c.final_payload||c.original_payload||{}).sourceKey;if(!k||c.entity_kind!=='EDGE'||!['APPROVED','MODIFIED'].includes(c.status)||!c.promoted_edge_id)continue;let ids=approved.get(k);if(!ids)approved.set(k,ids=new Set());ids.add(c.id);}return approved;
}
export function hasOtherApprovedEdge(candidate,index){if(candidate.entity_kind!=='EDGE')return false;const key=(candidate.final_payload||candidate.original_payload||{}).sourceKey;if(!key)return false;const ids=index.get(key);return Boolean(ids&&(ids.size>1||!ids.has(candidate.id)));}
