import { createHash } from 'node:crypto';

// One statement, one PostgreSQL MVCC snapshot. No arbitrary table/column input.
// FLOOR_IMAGE assumes top-left pixel coordinates, as in the source plan; the
// legacy Leaflet indoor canvas is bottom-left and spans 0..1000 on both axes.
export const PUBLIC_SNAPSHOT_SQL = `
with plans as (
  select distinct on (p.floor_id) p.floor_id,p.id,coalesce(r.width,p.pixel_width) pixel_width,coalesce(r.height,p.pixel_height) pixel_height,r.id as reconstruction_id
  from campus_flow.floor_plans p left join campus_geo.floor_reconstructions r on r.source_plan_id=p.id and r.is_active and r.status='APPROVED' where p.is_current order by p.floor_id,p.version desc
), nodes as (
  select n.id,coalesce((select string_agg(rv.label,' / ' order by rv.label) from campus_geo.current_room_reviews rv where rv.door_node_id=n.id),(select string_agg(fv.label,' / ' order by fv.label) from campus_geo.current_facility_reviews fv where fv.node_id=n.id),(select string_agg(pv.label,' / ' order by pv.label) from campus_geo.current_survey_poi_reviews pv where pv.routing_node_id=n.id),n.name) as name,n.name as base_name,n.scope::text, n.kind::text, n.building_id, n.floor_id,
         n.coordinate_space::text, n.elevation_m,n.estimated_elevation_m,n.elevation_quality,n.accessibility_status,
         case when n.scope = 'OUTDOOR' then st_x(n.position)
              when n.coordinate_space = 'FLOOR_IMAGE' and p.pixel_width > 0
                   then st_x(n.position) * 1000 / p.pixel_width end as x,
         case when n.scope = 'OUTDOOR' then st_y(n.position)
              when n.coordinate_space = 'FLOOR_IMAGE' and p.pixel_height > 0
                   then 1000 - st_y(n.position) * 1000 / p.pixel_height end as y,
         p.pixel_width, p.pixel_height
  from campus_flow.routing_nodes n left join plans p on p.floor_id = n.floor_id
  where n.campus_id=$1 and n.is_active and n.approved_at is not null and n.approved_by is not null
    and ((n.scope = 'OUTDOOR' and not exists(select 1 from campus_ops.current_construction_zones z where z.campus_id=n.campus_id and st_intersects(z.geometry,n.position)) and exists(select 1 from campus_flow.service_areas s where s.id=n.service_area_id and s.campus_id=n.campus_id and s.is_active)) or (n.scope = 'INDOOR' and exists(select 1 from campus_flow.buildings bu join campus_flow.floors f on f.building_id=bu.id where bu.id=n.building_id and bu.campus_id=n.campus_id and f.id=n.floor_id) and n.coordinate_space = 'FLOOR_IMAGE' and p.id is not null and n.floor_plan_id = p.id and n.reconstruction_id is not distinct from p.reconstruction_id
      and st_x(n.position) between 0 and p.pixel_width and st_y(n.position) between 0 and p.pixel_height))
), edges as (
  select e.id, e.from_node_id, e.to_node_id, e.scope::text, e.kind::text,
         e.direction::text,e.distance_m,e.coordinate_space::text,e.slope_ratio,e.accessible,e.accessibility_status,case when e.grade_quality='UNKNOWN' and a.elevation_m is not null and b.elevation_m is not null and a.elevation_quality in('MEASURED','OSM_TAG_REVIEWED') and b.elevation_quality in('MEASURED','OSM_TAG_REVIEWED') then 'REVIEWED_NODE_DELTA' else e.grade_quality end grade_quality,
         a.scope as from_scope,b.scope as to_scope,
         case when sl.id is not null then case when sl.from_floor_id=a.floor_id then sl.physical_elevation_difference_m else -sl.physical_elevation_difference_m end else b.elevation_m-a.elevation_m end as elevation_diff,e.shared_structure_link_id,sl.connector_class,
         case when e.scope = 'OUTDOOR' then st_asgeojson(e.path_geometry)::jsonb->'coordinates'
              when e.scope = 'INDOOR' and e.coordinate_space = 'FLOOR_IMAGE' and a.floor_id = b.floor_id
                   then st_asgeojson(e.path_geometry)::jsonb->'coordinates' end as coordinates,
         a.pixel_width, a.pixel_height, coalesce(cg.value,0) as congestion, coalesce(rs.value,0) as restriction_penalty
  from campus_flow.routing_edges e join nodes a on a.id = e.from_node_id join nodes b on b.id = e.to_node_id
  left join campus_geo.structure_floor_links sl on sl.id=e.shared_structure_link_id
  left join campus_ops.current_route_reviews cg on cg.edge_id=e.id and cg.review_kind='CONGESTION'
  left join campus_ops.current_route_reviews rs on rs.edge_id=e.id and rs.review_kind='RESTRICTION'
  where e.campus_id=$1 and (e.shared_structure_link_id is null or campus_geo.valid_shared_structure_connector(e.shared_structure_link_id,a.floor_id,b.floor_id,e.kind::campus_flow.edge_kind)) and not(e.scope='OUTDOOR' and exists(select 1 from campus_ops.current_construction_zones z where z.campus_id=e.campus_id and st_intersects(z.geometry,e.path_geometry))) and coalesce(rs.restriction,'OPEN')<>'CLOSED' and e.is_active and e.walkable and e.approved_at is not null and e.approved_by is not null
    and ((e.scope = 'OUTDOOR' and a.scope = 'OUTDOOR' and b.scope = 'OUTDOOR')
      or (e.scope = 'INDOOR' and a.scope = 'INDOOR' and b.scope = 'INDOOR')
      or (e.scope = 'TRANSFER' and a.scope <> b.scope))
)
select jsonb_build_object(
 'buildings', coalesce((select jsonb_agg(jsonb_build_object('id',b.id,'name',b.name,'footprint',st_asgeojson(coalesce(case when b.approved_at is not null then b.footprint end,st_multi(foot.geometry)))::jsonb) order by b.id) from campus_flow.buildings b left join lateral(select f.geometry from campus_geo.current_survey_footprint_reviews v join campus_geo.campus_survey_footprints f using(import_id,source_way_id) where v.building_id=b.id order by v.id desc limit 1) foot on true where b.campus_id=$1), '[]'::jsonb),
 'outdoor_pois', coalesce((select jsonb_agg(to_jsonb(q) order by q.source_id) from (select distinct on(v.source_id) v.source_id,v.label,v.poi_kind,st_x(p.position) lng,st_y(p.position) lat,n.id routing_node_id,v.building_id from campus_geo.current_survey_poi_reviews v join campus_geo.campus_survey_pois p using(import_id,source_id) join campus_geo.campus_survey_imports i on i.id=v.import_id and i.campus_id=$1 left join nodes n on n.id=v.routing_node_id order by v.source_id,v.id desc) q),'[]'::jsonb),
 'floors', coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'building_id',f.building_id,'floor_number',f.floor_number,'floor_key',f.floor_key,'name',f.label,
  'plan_id',p.id,'reconstruction_id',p.reconstruction_id) order by f.id) from campus_flow.floors f left join plans p on p.floor_id=f.id join campus_flow.buildings b on b.id=f.building_id where b.campus_id=$1), '[]'::jsonb),
 'nodes', coalesce((select jsonb_agg(to_jsonb(nodes) order by id) from nodes),'[]'::jsonb),
 'edges', coalesce((select jsonb_agg(to_jsonb(edges) order by id) from edges),'[]'::jsonb),
 'construction_zones', coalesce((select jsonb_agg(jsonb_build_object('id',z.id,'name',z.name,'geometry',st_asgeojson(z.geometry)::jsonb) order by z.id) from campus_ops.current_construction_zones z where z.campus_id=$1),'[]'::jsonb),
 'outdoor_walkable_areas',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'name',a.name,'polygon',st_asgeojson(a.polygon)::jsonb,'portals',q.portals,'congestion',ar.congestion,'state','OPEN') order by a.id)
  from campus_geo.outdoor_walkable_areas a join campus_geo.current_outdoor_walkable_area_reviews ar on ar.area_id=a.id and ar.state='OPEN'
  join campus_flow.service_areas s on s.id=a.service_area_id and s.campus_id=a.campus_id and s.is_active and st_coveredby(a.polygon,s.boundary)
  join lateral(select jsonb_agg(jsonb_build_object('id',n.id,'point',st_asgeojson(rn.position)::jsonb->'coordinates') order by n.id) as portals,count(*) as count from campus_geo.outdoor_walkable_area_portals ap join nodes n on n.id=ap.node_id and n.scope='OUTDOOR' join campus_flow.routing_nodes rn on rn.id=n.id and rn.service_area_id=a.service_area_id where ap.area_id=a.id and st_coveredby(rn.position,a.polygon)) q on q.count>=2 and q.count=(select count(*) from campus_geo.outdoor_walkable_area_portals ap where ap.area_id=a.id)
  where a.campus_id=$1),'[]'::jsonb),
 'walkable_areas', coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'name',a.name,'floor_id',p.floor_id,'building_id',f.building_id,'polygon',st_asgeojson(a.polygon)::jsonb,'pixels_per_metre',s.pixels_per_metre,'pixel_width',p.pixel_width,'pixel_height',p.pixel_height,'congestion',ar.congestion,'portals',q.portals) order by a.id)
  from campus_geo.walkable_areas a join campus_geo.current_walkable_area_reviews ar on ar.area_id=a.id and ar.state='OPEN'
  join plans p on p.reconstruction_id=a.reconstruction_id join campus_flow.floors f on f.id=p.floor_id join campus_flow.buildings b on b.id=f.building_id and b.campus_id=$1
  join campus_flow.spatial_scales s on s.id=a.scale_id and s.approved_at is not null and s.approved_by is not null
  join lateral(select jsonb_agg(jsonb_build_object('id',n.id,'point',st_asgeojson(rn.position)::jsonb->'coordinates') order by n.id) as portals,count(*) as count from campus_geo.walkable_area_portals ap join nodes n on n.id=ap.node_id join campus_flow.routing_nodes rn on rn.id=n.id where ap.area_id=a.id and st_coveredby(rn.position,a.polygon)) q on q.count>=2 and q.count=(select count(*) from campus_geo.walkable_area_portals ap where ap.area_id=a.id)
  where not exists(select 1 from campus_flow.spatial_scales later where later.reconstruction_id=a.reconstruction_id and later.approved_at is not null and later.approved_by is not null and later.version>s.version)),'[]'::jsonb)
) as snapshot, (select version::text from campus_ops.map_revision where singleton) as revision, least((select min(effective_until) from campus_ops.current_route_reviews),(select min(effective_from) from campus_ops.route_reviews where effective_from>now()),(select min(effective_until) from campus_ops.current_construction_zones),(select min(effective_from) from campus_ops.construction_zone_reviews where effective_from>now())) as next_expiry`;

function kind(value) { return String(value || 'WALK').toLowerCase(); }
function safeMediaKey(key) { return typeof key === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,180}\.(?:png|jpe?g)$/i.test(key) && !key.includes('..'); }
export function projectSnapshot(raw) {
  const tables = {buildings:raw.buildings, floors:[], indoor_nodes:[], outdoor_nodes:[], indoor_edges:[], outdoor_edges:[], transfer_edges:[], node_status:[],walkable_areas:raw.walkable_areas||[],outdoor_walkable_areas:raw.outdoor_walkable_areas||[],outdoor_pois:raw.outdoor_pois||[],construction_zones:raw.construction_zones||[]};
  tables.floors = raw.floors.map(({plan_id, reconstruction_id,object_key,...floor})=>({...floor,reconstruction_id:reconstruction_id??null,map_image_url:reconstruction_id ? `/api/campus/floor-redraw/${encodeURIComponent(reconstruction_id)}` : null}));
  for (const n of raw.nodes) {
    const common={id:n.id,name:n.name,type:kind(n.kind)};
    if(n.scope==='OUTDOOR') tables.outdoor_nodes.push({...common,lat:n.y,lng:n.x,elevation:n.elevation_m,estimated_elevation:n.estimated_elevation_m,elevation_quality:n.elevation_quality,accessibility_status:n.accessibility_status});
    else tables.indoor_nodes.push({...common,x:n.x,y:n.y,building_id:n.building_id,floor_id:n.floor_id});
  }
  for (const e of raw.edges) {
    const common={id:e.id,from_node:e.from_node_id,to_node:e.to_node_id,distance:e.distance_m,type:kind(e.kind),direction:e.direction==='BIDIRECTIONAL'?'bidirectional':'forward',elevation_diff:e.elevation_diff,slope_ratio:e.slope_ratio??null,grade_quality:e.grade_quality??null,accessible:e.accessible,accessibility_status:e.accessibility_status,shared_structure_link_id:e.shared_structure_link_id??null,connector_class:e.connector_class??null,congestion:e.congestion??0,restriction_penalty:e.restriction_penalty??0};
    if(e.scope==='OUTDOOR') tables.outdoor_edges.push({...common,path_points:e.coordinates?.map(([lng,lat])=>[lat,lng])??null});
    else if(e.scope==='INDOOR') tables.indoor_edges.push({...common,path_points:e.coordinates?.map(([x,y])=>[x*1000/e.pixel_width,1000-y*1000/e.pixel_height])??null,is_bidirectional:common.direction==='bidirectional'});
    else tables.transfer_edges.push({...common,outdoor_node_id:e.from_scope==='OUTDOOR'?e.from_node_id:e.to_node_id,indoor_node_id:e.from_scope==='INDOOR'?e.from_node_id:e.to_node_id,cost:e.distance_m,direction:common.direction==='bidirectional'?'bidirectional':e.from_scope==='INDOOR'?'indoor_to_outdoor':'outdoor_to_indoor'});
  }
  return {source:'LOCAL_POSTGRESQL',dynamicState:'LOCAL_REVIEWED_ONLY',tables};
}
export function makeSnapshotReader(pool, {ttlMs=500, now=Date.now, checkRevision=false,campusId='10000000-0000-0000-0000-000000000001'}={}) {
  let cached=null,pending=null,generation=0;
  return {
    invalidate(){generation++;cached=null;pending=null;},
    async read(){
      if(cached && now()-cached.at<ttlMs && (cached.expiresAt==null||now()<cached.expiresAt))return cached;
      if(pending)return pending;
      const captured=generation;
      const task=(async()=>{
        if(checkRevision && cached && cached.revision!=null && (cached.expiresAt==null||now()<cached.expiresAt)) {
          const version=await pool.query('select version::text as revision from campus_ops.map_revision where singleton');
          if(captured===generation && cached && version.rows[0]?.revision===cached.revision && (cached.expiresAt==null||now()<cached.expiresAt)){
            cached={...cached,at:now()};return cached;
          }
        }
        const result=await pool.query(PUBLIC_SNAPSHOT_SQL,[campusId]);
        const payload=projectSnapshot(result.rows[0].snapshot);
        const body=JSON.stringify(payload);
        const entry={body,etag:`"${createHash('sha256').update(body).digest('hex')}"`,at:now(),revision:result.rows[0].revision??null,expiresAt:result.rows[0].next_expiry?new Date(result.rows[0].next_expiry).getTime():null};
        if(captured===generation)cached=entry;
        return entry;
      })();
      pending=task;
      try{return await task;}finally{if(pending===task)pending=null;}
    }
  };
}
export {safeMediaKey};
