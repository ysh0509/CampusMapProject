import { createHash } from 'node:crypto';

// One statement, one PostgreSQL MVCC snapshot. No arbitrary table/column input.
// FLOOR_IMAGE assumes top-left pixel coordinates, as in the source plan; the
// legacy Leaflet indoor canvas is bottom-left and spans 0..1000 on both axes.
export const PUBLIC_SNAPSHOT_SQL = `
with plans as (
  select distinct on (floor_id) floor_id, id, pixel_width, pixel_height, object_key
  from campus_flow.floor_plans where is_current order by floor_id, version desc
), nodes as (
  select n.id, n.name, n.scope::text, n.kind::text, n.building_id, n.floor_id,
         n.coordinate_space::text, n.elevation_m,
         case when n.scope = 'OUTDOOR' then st_x(n.position)
              when n.coordinate_space = 'FLOOR_IMAGE' and p.pixel_width > 0
                   then st_x(n.position) * 1000 / p.pixel_width end as x,
         case when n.scope = 'OUTDOOR' then st_y(n.position)
              when n.coordinate_space = 'FLOOR_IMAGE' and p.pixel_height > 0
                   then 1000 - st_y(n.position) * 1000 / p.pixel_height end as y,
         p.pixel_width, p.pixel_height
  from campus_flow.routing_nodes n left join plans p on p.floor_id = n.floor_id
  where n.is_active and n.approved_at is not null and n.approved_by is not null
    and (n.scope = 'OUTDOOR' or (n.scope = 'INDOOR' and n.coordinate_space = 'FLOOR_IMAGE' and p.id is not null and n.source_position->>'planId' = p.id::text
      and st_x(n.position) between 0 and p.pixel_width and st_y(n.position) between 0 and p.pixel_height))
), edges as (
  select e.id, e.from_node_id, e.to_node_id, e.scope::text, e.kind::text,
         e.direction::text, e.distance_m, e.coordinate_space::text, e.slope_ratio,
         a.scope as from_scope,b.scope as to_scope,
         b.elevation_m-a.elevation_m as elevation_diff,
         case when e.scope = 'OUTDOOR' then st_asgeojson(e.path_geometry)::jsonb->'coordinates'
              when e.scope = 'INDOOR' and e.coordinate_space = 'FLOOR_IMAGE' and a.floor_id = b.floor_id
                   then st_asgeojson(e.path_geometry)::jsonb->'coordinates' end as coordinates,
         a.pixel_width, a.pixel_height
  from campus_flow.routing_edges e join nodes a on a.id = e.from_node_id join nodes b on b.id = e.to_node_id
  where e.is_active and e.walkable and e.approved_at is not null and e.approved_by is not null
    and ((e.scope = 'OUTDOOR' and a.scope = 'OUTDOOR' and b.scope = 'OUTDOOR')
      or (e.scope = 'INDOOR' and a.scope = 'INDOOR' and b.scope = 'INDOOR')
      or (e.scope = 'TRANSFER' and a.scope <> b.scope))
)
select jsonb_build_object(
 'buildings', coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name) order by id) from campus_flow.buildings), '[]'::jsonb),
 'floors', coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'building_id',f.building_id,'floor_number',f.floor_number,'name',f.label,
  'plan_id',p.id,'object_key',p.object_key) order by f.id) from campus_flow.floors f left join plans p on p.floor_id=f.id), '[]'::jsonb),
 'nodes', coalesce((select jsonb_agg(to_jsonb(nodes) order by id) from nodes),'[]'::jsonb),
 'edges', coalesce((select jsonb_agg(to_jsonb(edges) order by id) from edges),'[]'::jsonb)
) as snapshot`;

function kind(value) { return String(value || 'WALK').toLowerCase(); }
function safeMediaKey(key) { return typeof key === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,180}\.(?:png|jpe?g)$/i.test(key) && !key.includes('..'); }
export function projectSnapshot(raw) {
  const tables = {buildings:raw.buildings, floors:[], indoor_nodes:[], outdoor_nodes:[], indoor_edges:[], outdoor_edges:[], transfer_edges:[], node_status:[]};
  tables.floors = raw.floors.map(({plan_id, object_key, ...floor})=>({...floor,map_image_url:plan_id && safeMediaKey(object_key) ? `/api/campus/floor-image/${encodeURIComponent(plan_id)}` : null}));
  for (const n of raw.nodes) {
    const common={id:n.id,name:n.name,type:kind(n.kind)};
    if(n.scope==='OUTDOOR') tables.outdoor_nodes.push({...common,lat:n.y,lng:n.x,elevation:n.elevation_m});
    else tables.indoor_nodes.push({...common,x:n.x,y:n.y,building_id:n.building_id,floor_id:n.floor_id});
  }
  for (const e of raw.edges) {
    const common={id:e.id,from_node:e.from_node_id,to_node:e.to_node_id,distance:e.distance_m,type:kind(e.kind),direction:e.direction==='BIDIRECTIONAL'?'bidirectional':'forward',elevation_diff:e.elevation_diff};
    if(e.scope==='OUTDOOR') tables.outdoor_edges.push({...common,path_points:e.coordinates?.map(([lng,lat])=>[lat,lng])??null});
    else if(e.scope==='INDOOR') tables.indoor_edges.push({...common,path_points:e.coordinates?.map(([x,y])=>[x*1000/e.pixel_width,1000-y*1000/e.pixel_height])??null,is_bidirectional:common.direction==='bidirectional'});
    else tables.transfer_edges.push({...common,outdoor_node_id:e.from_scope==='OUTDOOR'?e.from_node_id:e.to_node_id,indoor_node_id:e.from_scope==='INDOOR'?e.from_node_id:e.to_node_id,cost:e.distance_m,direction:common.direction==='bidirectional'?'bidirectional':e.from_scope==='INDOOR'?'indoor_to_outdoor':'outdoor_to_indoor'});
  }
  return {source:'LOCAL_POSTGRESQL',dynamicState:'NOT_CONNECTED',tables};
}
export function makeSnapshotReader(pool, {ttlMs=500, now=Date.now}={}) {
  let cached=null,pending=null,generation=0;
  return {
    invalidate(){generation++;cached=null;pending=null;},
    async read(){
      if(cached && now()-cached.at<ttlMs)return cached;
      if(pending)return pending;
      const captured=generation;
      const task=(async()=>{
        const result=await pool.query(PUBLIC_SNAPSHOT_SQL);
        const payload=projectSnapshot(result.rows[0].snapshot);
        const body=JSON.stringify(payload);
        const entry={body,etag:`"${createHash('sha256').update(body).digest('hex')}"`,at:now()};
        if(captured===generation)cached=entry;
        return entry;
      })();
      pending=task;
      try{return await task;}finally{if(pending===task)pending=null;}
    }
  };
}
export {safeMediaKey};
