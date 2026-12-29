// Compact public extension: node coordinates are stored once, edges refer to
// exact consecutive OSM source nodes. No generated cross-road/door connector.
export function extendOsmAdvisory(base,extension){
 if(base.source!=='OSM_ADVISORY'||extension.schema!=='DGU_RADIUS_GRAPH_V1')throw Error('Invalid advisory extension');
 const s=structuredClone(base),t=s.tables,known=new Map(t.outdoor_nodes.map(n=>[n.id,n])),ids=new Set(t.outdoor_edges.map(e=>e.id));
 for(const [id,lat,lng] of extension.nodes){
  const key='osm-'+id;if(!Number.isFinite(lat)||!Number.isFinite(lng)||known.has(key))throw Error('Invalid extension node');
  const n={id:key,name:'보행 지점 '+id,lat,lng,type:'walk',estimated_elevation:null,elevation:null,elevation_quality:'UNKNOWN',accessibility_status:'UNKNOWN',sourceNodeId:id};
  known.set(key,n);t.outdoor_nodes.push(n);
 }
 for(const [way,version,a,b,d,type,mixed] of extension.edges){
  const id='osm-'+way+'-'+[a,b].sort().join('-'),n=known.get('osm-'+a),m=known.get('osm-'+b);
  if(!n||!m||ids.has(id)||!Number.isFinite(d)||d<=0||!['walk','stairs','crosswalk'].includes(type))throw Error('Invalid extension edge');
  ids.add(id);t.outdoor_edges.push({id,from_node:n.id,to_node:m.id,distance:d,type,direction:'bidirectional',path_points:[[n.lat,n.lng],[m.lat,m.lng]],grade_quality:'UNKNOWN',elevation_diff:null,slope_ratio:null,accessible:false,accessibility_status:'UNKNOWN',congestion:0,restriction_penalty:mixed ? .35 : 0,source:{type:'RADIUS_OSM',wayId:way,version,url:'https://www.openstreetmap.org/way/'+way,mixedTraffic:mixed}});
 }
 for(const store of extension.stores){
  const n=known.get('osm-'+store.waypointNodeId);if(!n)throw Error('Unbound store waypoint');
  const label=store.name+' 인근 보행 지점 (직선 '+Math.round(store.straightLineGapM)+'m)';
  (n.searchAliases??=[]).push(label);
  n.name=n.name.startsWith('보행 지점 ')?label:n.name+' / '+label;
  t.outdoor_pois.push({source_id:'store-'+store.id,label:store.name,lat:store.coordinate[1],lng:store.coordinate[0],poi_kind:'CAFE',routing_node_id:null,sourceUrl:store.source},
   {source_id:'store-near-'+store.id,label,lat:n.lat,lng:n.lng,poi_kind:'NEARBY_WAYPOINT',routing_node_id:n.id,nearbyDistanceM:store.straightLineGapM,notEntrance:true});
 }
 const adj=new Map();for(const e of t.outdoor_edges)for(const [a,b] of [[e.from_node,e.to_node],[e.to_node,e.from_node]]){if(!adj.has(a))adj.set(a,new Set());adj.get(a).add(b);}
 const seen=new Set(),sizes=[];for(const a of adj.keys()){if(seen.has(a))continue;const q=[a];seen.add(a);for(const b of q)for(const c of adj.get(b)||[])if(!seen.has(c)){seen.add(c);q.push(c);}sizes.push(q.length);}
 s.asOf=extension.asOf;s.sourceEvidence={...s.sourceEvidence,componentSizes:sizes.sort((a,b)=>b-a),mixedTrafficEdges:t.outdoor_edges.filter(e=>e.source.mixedTraffic).length,radiusScope:extension.scope,radiusSource:extension.source,stores:extension.stores.map(x=>({id:x.id,name:x.name,straightLineGapM:x.straightLineGapM,entranceVerified:false}))};
 return s;
}
