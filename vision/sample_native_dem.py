#!/usr/bin/env python3
"""Sample a supplied local DEM at exact OSM survey nodes using its native cells.
No remote fetching, no resampling to pretend a higher source resolution.
Requires GDAL Python bindings (e.g. python3-gdal).
"""
import argparse, hashlib, json, math
from pathlib import Path
from osgeo import gdal, osr
gdal.UseExceptions()
SCHEMA="DGU-NATIVE-DEM-EVIDENCE-V1"

def sha(path):
    h=hashlib.sha256()
    with open(path,"rb") as f:
        for block in iter(lambda:f.read(1024*1024),b""):h.update(block)
    return h.hexdigest()

def describe(path,latitude):
    path=Path(path).resolve(strict=True)
    if not path.is_file():raise ValueError("local raster file required")
    ds=gdal.OpenEx(str(path),gdal.OF_RASTER|gdal.OF_READONLY,allowed_drivers=["GTiff","SRTMHGT","HFA","AAIGrid"])
    if ds is None or ds.RasterCount!=1:raise ValueError("single-band elevation raster required")
    gt=ds.GetGeoTransform(can_return_null=True);crs=ds.GetSpatialRef()
    if gt is None or crs is None:raise ValueError("native geotransform and spatial reference required")
    inv=gdal.InvGeoTransform(gt)
    if inv is None:raise ValueError("non-invertible native pixel transform")
    crs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    wgs=osr.SpatialReference();wgs.ImportFromEPSG(4326);wgs.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    xlen=math.hypot(gt[1],gt[4]);ylen=math.hypot(gt[2],gt[5])
    if crs.IsProjected():
        factor=crs.GetLinearUnits()
        if not factor or not math.isfinite(factor):raise ValueError("unknown projected linear units")
        nominal=[xlen*factor,ylen*factor];unit="m"
    elif crs.IsGeographic():
        # Geographic grid dimensions are native angular measurements; metres
        # are only nominal at the survey latitude, accounting for rotation.
        lon_m=111320*math.cos(math.radians(latitude));lat_m=110574
        deg=crs.GetAngularUnits()*180/math.pi
        nominal=[math.hypot(gt[1]*deg*lon_m,gt[4]*deg*lat_m),math.hypot(gt[2]*deg*lon_m,gt[5]*deg*lat_m)];unit="angular native CRS units"
    else:raise ValueError("unsupported DEM coordinate reference system")
    band=ds.GetRasterBand(1);unit_read=band.GetUnitType() or "unspecified"
    if unit_read.lower() not in ("m","meter","metre","meters","metres","unspecified"):raise ValueError("raster band unit is not metres")
    meta={"fileName":Path(path).name,"sha256":sha(path),"width":ds.RasterXSize,"height":ds.RasterYSize,
          "crs":crs.ExportToWkt(),"nativeGeoTransform":list(gt),"nativePixelSpacing":[xlen,ylen],"nativeUnit":unit,
          "nominalSpacingM":nominal,"bandUnit":unit_read,"nodata":band.GetNoDataValue()}
    if meta["nodata"] is not None and not math.isfinite(meta["nodata"]):meta["nodata"]="NON_FINITE"
    return ds,band,inv,osr.CoordinateTransformation(wgs,crs),meta

def sample_native(paths,nodes,source_url,license_note,terrain_type,vertical_datum):
    if terrain_type not in ("DTM","DSM","UNKNOWN") or not source_url or not license_note:raise ValueError("source, license and terrain type required")
    latitude=sum(n["lat"] for n in nodes)/len(nodes)
    datasets=[describe(p,latitude) for p in paths]
    rows=[]
    for n in nodes:
        lon,lat=float(n["lon"]),float(n["lat"]);hits=[]
        for ds,band,inv,transform,meta in datasets:
            try:
                xx,yy,*_=transform.TransformPoint(lon,lat);px,py=gdal.ApplyGeoTransform(inv,xx,yy)
                if not(math.isfinite(px) and math.isfinite(py)):continue
                col,row=math.floor(px),math.floor(py)
                if not (0<=col<ds.RasterXSize and 0<=row<ds.RasterYSize):continue
                if band.GetMaskBand().ReadAsArray(col,row,1,1)[0,0]==0:continue
                value=float(band.ReadAsArray(col,row,1,1)[0,0]);nodata=band.GetNoDataValue()
                if not math.isfinite(value) or (nodata is not None and value==nodata):continue
                scale=band.GetScale();offset=band.GetOffset();elev=value*(scale if scale is not None else 1)+(offset if offset is not None else 0)
                if not -500<=elev<=9000:continue
                hits.append({"tileSha256":meta["sha256"],"row":row,"col":col,"elevationM":round(elev,3),"nominalSpacingM":max(meta["nominalSpacingM"])})
            except (RuntimeError,ValueError,ArithmeticError):continue
        distinct=bool(hits and max(h["elevationM"] for h in hits)-min(h["elevationM"] for h in hits)>.5)
        chosen=min(hits,key=lambda h:h["nominalSpacingM"]) if hits and not distinct else None
        rows.append({"osmNodeId":str(n["id"]),"lat":lat,"lon":lon,"nativeDemElevationM":chosen["elevationM"] if chosen else None,
                     "nativePixelSpacingM":chosen["nominalSpacingM"] if chosen else None,"sourceSamples":hits,
                     "status":"OVERLAPPING_DATA_CONFLICT" if distinct else "NATIVE_RASTER_CELL_ESTIMATE" if chosen else "OUTSIDE_OR_NODATA",
                     "gradeEligibility":"DTM_CANDIDATE_ONLY" if chosen and terrain_type=="DTM" and vertical_datum and vertical_datum.upper()!="UNKNOWN" else "NOT_GRADE_ELIGIBLE"})
    return {"schemaVersion":SCHEMA,"source":{"url":source_url,"license":license_note,"terrainType":terrain_type,"verticalDatum":vertical_datum,"method":"NEAREST_NATIVE_RASTER_CELL","tiles":[v[4] for v in datasets]},
            "nodes":rows,"coverage":{"input":len(rows),"valid":sum(r["nativeDemElevationM"] is not None for r in rows)},
            "limits":["Native sample spacing is not positional or vertical accuracy.","Do not infer individual steps, curbs, ramps, bridges, indoor levels, or wheelchair eligibility.","DSM/unknown surface types are not automatically used for walking grade."]}

def main():
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("--dem",nargs="+",required=True,type=Path);p.add_argument("--survey",required=True,type=Path);p.add_argument("--output",required=True,type=Path);p.add_argument("--source-url",required=True);p.add_argument("--license",required=True);p.add_argument("--terrain-type",choices=["DTM","DSM","UNKNOWN"],required=True);p.add_argument("--vertical-datum",default="UNKNOWN");a=p.parse_args()
    nodes=json.loads(a.survey.read_text(encoding="utf-8"))["nodes"]
    if not nodes:raise ValueError("no source nodes")
    output=sample_native(a.dem,nodes,a.source_url,a.license,a.terrain_type,a.vertical_datum)
    a.output.write_text(json.dumps(output,ensure_ascii=False,indent=2,allow_nan=False)+"\n",encoding="utf-8")
if __name__=="__main__":main()
