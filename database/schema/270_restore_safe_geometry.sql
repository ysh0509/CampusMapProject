begin;
-- pg_restore executes COPY with an empty search_path. Keep the PostGIS
-- extension's trusted explicit schema in the immutable check function scope.
alter function campus_geo.validated_display_geometry(public.geometry,public.geometry)
 set search_path = pg_catalog, public;
commit;
