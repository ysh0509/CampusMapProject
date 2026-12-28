#!/usr/bin/env python3
"""Local, conservative floor-plan proposals. No network, no source raster in redraw."""
import argparse
import hashlib
import json
import math
import sys
import time
from pathlib import Path

import cv2
import numpy as np

VERSION = "campus-floorplan-vector-v1"
MAX_SIDE = 2400  # Native-size analysis where available; never upsample source pixels.
MAX_BYTES = 25 * 1024 * 1024
MAX_PIXELS = 25_000_000
NEIGHBORS = ((-1,-1),(-1,0),(-1,1),(0,-1),(0,1),(1,-1),(1,0),(1,1))


def read_image(path):
    from PIL import Image
    if path.stat().st_size > MAX_BYTES:
        raise ValueError("IMAGE_TOO_LARGE")
    # Check decompressed dimensions before allocating the OpenCV raster.
    raw = path.read_bytes()
    with Image.open(path) as header:
        w, h = header.size
        if min(w, h) < 64 or w*h > MAX_PIXELS:
            raise ValueError("INVALID_IMAGE_DIMENSIONS")
    im = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR | cv2.IMREAD_IGNORE_ORIENTATION)
    if im is None:
        raise ValueError("INVALID_IMAGE")
    return im, hashlib.sha256(raw).hexdigest()


def normalise(im, roi=None, quad=None):
    h, w = im.shape[:2]
    H = np.eye(3, dtype=np.float64)
    exclusion = []
    warnings = []
    if quad is not None:
        p = np.array(quad, np.float32).reshape(4, 2)
        if np.any(p < 0) or np.any(p[:,0] >= w) or np.any(p[:,1] >= h) or not cv2.isContourConvex(p):
            raise ValueError("INVALID_QUAD")
        # Ordered top-left, top-right, bottom-right, bottom-left.
        if cv2.contourArea(p, oriented=True) <= 0:
            raise ValueError("INVALID_QUAD_ORDER")
        tw = round(max(np.linalg.norm(p[1]-p[0]), np.linalg.norm(p[2]-p[3])))
        th = round(max(np.linalg.norm(p[3]-p[0]), np.linalg.norm(p[2]-p[1])))
        if min(tw, th) < 64 or tw*th > MAX_PIXELS:
            raise ValueError("INVALID_QUAD_SIZE")
        H = cv2.getPerspectiveTransform(p, np.array([[0,0],[tw-1,0],[tw-1,th-1],[0,th-1]], np.float32))
        im = cv2.warpPerspective(im, H, (tw, th), borderValue=(255,255,255))
        method = "manual-perspective"
    else:
        x, y, tw, th = 0, 0, w, h
        method = "whole-image"
        if roi is not None:
            x,y,tw,th = roi
            if min(x,y)<0 or min(tw,th)<64 or x+tw>w or y+th>h:
                raise ValueError("INVALID_ROI")
            method = "manual-roi"
        else:
            hsv = cv2.cvtColor(im, cv2.COLOR_BGR2HSV)
            orange = cv2.inRange(hsv, (4,55,85), (30,255,255))
            orange = cv2.morphologyEx(orange,cv2.MORPH_CLOSE,np.ones((9,31),np.uint8))
            _, _, st, _ = cv2.connectedComponentsWithStats(orange)
            header = [s for s in st[1:] if s[2]>=w*.55 and s[2]/max(1,s[3])>=6 and s[4]>=s[2]*s[3]*.57 and s[1]+s[3]<h*.6]
            if header:
                hx,hy,hw,hh,_ = map(int,max(header,key=lambda s:s[4]))
                x = max(0,hx-8); tw = min(w-x,hw+16); y = min(h-64,hy+hh+max(3,round(h*.003)))
                legend = [s for s in st[1:] if s[1]>y+h*.20 and s[2]>w*.25 and s[2]<w*.98 and 2<s[2]/max(1,s[3])<9 and s[4]>s[2]*s[3]*.23]
                if legend:
                    lx,ly,lw,lh,_ = map(int,max(legend,key=lambda s:s[4]))
                    th = min(h-y,ly+lh+5-y)
                    # Only mask the legend rectangle: a wing can extend beside it.
                    exclusion.append([max(0,lx-x-30),max(0,ly-y-24),lw+60,lh+40])
                else:
                    th = h-y
                method = "evacuation-header-crop"
                warnings.append("PERSPECTIVE_NOT_CERTIFIED; use manual quad for oblique photographs")
            else:
                warnings.append("BOARD_NOT_DETECTED; whole raster assumed floor plan")
        im = im[y:y+th,x:x+tw].copy()
        H = np.array([[1,0,-x],[0,1,-y],[0,0,1]],np.float64)
    ih,iw=im.shape[:2]
    f=min(1.,MAX_SIDE/max(ih,iw))
    nw,nh=max(1,round(iw*f)),max(1,round(ih*f))
    if (nw,nh)!=(iw,ih):
        im=cv2.resize(im,(nw,nh),interpolation=cv2.INTER_AREA)
    sx,sy=nw/iw,nh/ih
    H=np.diag([sx,sy,1.])@H
    valid=np.full((nh,nw),255,np.uint8)
    frame_exclusion=[]
    for x,y,ww,hh in exclusion:
        x0,y0=max(0,round(x*sx)),max(0,round(y*sy))
        x1,y1=min(nw,round((x+ww)*sx)),min(nh,round((y+hh)*sy))
        valid[y0:y1,x0:x1]=0
        frame_exclusion.append([x0,y0,x1-x0,y1-y0])
    margin=max(3,round(min(nw,nh)*.008))
    valid[:margin]=valid[-margin:]=0; valid[:,:margin]=valid[:,-margin:]=0
    im[valid==0]=255
    return im,valid,H,method,frame_exclusion,warnings


def keep_components(mask, min_area, min_span):
    n, labels, st, _=cv2.connectedComponentsWithStats(mask.astype(np.uint8),8)
    keep=(st[:,4]>=min_area)&(np.maximum(st[:,2],st[:,3])>=min_span)
    keep[0]=False
    return keep[labels]


def annotation_masks(im,valid):
    """Find only compact yellow-on-dark location annotation; never interpret text."""
    hsv=cv2.cvtColor(im,cv2.COLOR_BGR2HSV); H,S,V=cv2.split(hsv)
    yellow=((H>=17)&(H<=42)&(S>=65)&(V>=110)&(valid>0)).astype(np.uint8)
    yellow=cv2.dilate(yellow,np.ones((3,3),np.uint8))
    _,_,stats,_=cv2.connectedComponentsWithStats(yellow)
    gray=cv2.cvtColor(im,cv2.COLOR_BGR2GRAY); annotation=np.zeros(gray.shape,np.uint8)
    found=[]
    for x,y,w,h,area in stats[1:]:
        if not (5<h<80 and 8<w<120 and area>15 and 1.5<w/max(h,1)<4.5):continue
        r=int(math.ceil(w*.65))+4;cx=int(x+w//2);cy=int(y+h//2)
        q=gray[max(0,cy-r):cy+r+1,max(0,cx-r):cx+r+1]
        # A yellow strip within a sufficiently dark surround, requiring observed dark ink.
        if q.size and np.mean(q<110)>.22 and np.mean(q<85)>.14:
            cv2.circle(annotation,(cx,cy),r,1,-1);found.append([cx,cy,r])
    return annotation,found


def route_mask(im, valid,annotation):
    b,g,r=cv2.split(im.astype(np.float32))
    score=r-.75*g-.25*b
    local=score-cv2.GaussianBlur(score,(0,0),9)
    hsv=cv2.cvtColor(im,cv2.COLOR_BGR2HSV); H,S,V=cv2.split(hsv)
    strong=(((H<=8)|(H>=165))&(S>=25)&(score>=5)&(V>=55))
    # Relative red chroma recovers washed-out markings but needs strong-red
    # seed support. This does not identify room doors or an evacuation exit.
    weak=(score>=-6)&(local>=4)&(V>=55)
    raw=(weak|strong)&(valid>0)&(annotation==0)
    raw=cv2.morphologyEx(raw.astype(np.uint8),cv2.MORPH_CLOSE,np.ones((3,3),np.uint8))
    raw[annotation>0]=0
    n,ls,st,_=cv2.connectedComponentsWithStats(raw,8)
    hits=np.bincount(ls[strong&raw.astype(bool)],minlength=n)
    span=np.maximum(st[:,2],st[:,3])
    keep=(st[:,4]>=max(35,im.shape[1]*.035))&(span>=max(24,im.shape[1]*.018))&(hits>=10)&(hits>=st[:,4]*.12)
    fill=st[:,4]/np.maximum(1,st[:,2]*st[:,3])
    broad=(st[:,4]/np.maximum(span,1)>max(24,im.shape[1]*.02))&(fill>.35)
    keep &= ~broad & (st[:,4]<im.shape[0]*im.shape[1]*.10)
    keep[0]=False
    # Closed gaps at most two pixels. Longer occlusions remain unresolved.
    return keep[ls]


def thinning(binary):
    a=np.pad(binary.astype(np.uint8),1)
    # Zhang-Suen, cropped to each component bbox by caller; finite iterations.
    for _ in range(350):
        changed=0
        for phase in (0,1):
            p2=a[:-2,1:-1];p3=a[:-2,2:];p4=a[1:-1,2:];p5=a[2:,2:]
            p6=a[2:,1:-1];p7=a[2:,:-2];p8=a[1:-1,:-2];p9=a[:-2,:-2]
            seq=(p2,p3,p4,p5,p6,p7,p8,p9,p2)
            transitions=sum(((u==0)&(v==1)).astype(np.uint8) for u,v in zip(seq,seq[1:]))
            count=sum(seq[:-1])
            core=a[1:-1,1:-1]
            if phase==0: condition=(p2*p4*p6==0)&(p4*p6*p8==0)
            else: condition=(p2*p4*p8==0)&(p2*p6*p8==0)
            rm=(core==1)&(count>=2)&(count<=6)&(transitions==1)&condition
            changed+=int(rm.sum());core[rm]=0
        if not changed: break
    return a[1:-1,1:-1].astype(bool)


def skeleton(mask):
    out=np.zeros(mask.shape,bool)
    n,ls,st,_=cv2.connectedComponentsWithStats(mask.astype(np.uint8),8)
    for label in range(1,n):
        x,y,w,h,area=map(int,st[label])
        # Reject pathologically broad or overwhelmingly complex components.
        if area<15 or area>mask.size*.25:
            continue
        local=ls[y:y+h,x:x+w]==label
        out[y:y+h,x:x+w]|=thinning(local)
    return out


def pixel_graph(sk):
    pix=set(map(tuple,np.argwhere(sk)))
    neigh={}
    for y,x in pix:
        here=[]
        for dy,dx in NEIGHBORS:
            q=(y+dy,x+dx)
            if q not in pix: continue
            # Diagonal shortcut across an orthogonal corner causes fake T nodes.
            if dy and dx and ((y,x+dx) in pix or (y+dy,x) in pix): continue
            here.append(q)
        neigh[(y,x)]=set(here)
    return neigh


def simplify_graph(sk,min_spur):
    g=pixel_graph(sk)
    # Iteratively prune short terminal spurs (arrow head arms and minute marks).
    for _ in range(8):
        remove=set()
        for p,ns in list(g.items()):
            if len(ns)!=1: continue
            path=[p]; prev=p; cur=next(iter(ns)); distance=math.dist(p,cur)
            while cur in g and len(g[cur])==2 and len(path)<min_spur+2:
                nxt=next(iter(g[cur]-{prev})); path.append(cur)
                distance+=math.dist(cur,nxt);prev,cur=cur,nxt
            if len(g.get(cur,()))>=3 and distance<min_spur: remove.update(path)
        if not remove: break
        for p in remove:
            for q in g.get(p,()): 
                if q in g:g[q].discard(p)
        for p in remove:g.pop(p,None)
    return {p:ns for p,ns in g.items() if ns}


def trace(g):
    # contract adjacent junction pixels into one representative, preserving paths
    special={p for p,ns in g.items() if len(ns)!=2}
    groups=[];owner={}
    for p in sorted(special):
        if p in owner:continue
        stack=[p];grp=[];owner[p]=len(groups)
        while stack:
            q=stack.pop();grp.append(q)
            for z in g[q]&special:
                if z not in owner: owner[z]=len(groups);stack.append(z)
        groups.append(grp)
    reps=[]
    for grp in groups:
        mean=np.mean(grp,axis=0);reps.append(min(grp,key=lambda p:math.dist(p,mean)))
    seen=set();paths=[]
    for p,oid in sorted(owner.items()):
        for q in sorted(g[p]):
            if owner.get(q)==oid:continue
            edge=frozenset((p,q))
            if edge in seen:continue
            seen.add(edge);line=[reps[oid],p];prev=p;cur=q
            for _ in range(len(g)+1):
                line.append(cur)
                if cur in owner:
                    dst=owner[cur];line.append(reps[dst])
                    if dst!=oid or len(line)>6:paths.append(line)
                    break
                candidates=g.get(cur,set())-{prev}
                if len(candidates)!=1:break
                nxt=next(iter(candidates));seen.add(frozenset((cur,nxt)));prev,cur=cur,nxt
    # closed pure loops are not silently fabricated. Trace remaining cycles
    # only when all path pixels are observed.
    for p in sorted(g):
        for q in sorted(g[p]):
            e=frozenset((p,q))
            if e in seen or p in owner or q in owner:continue
            line=[p];prev=p;cur=q;seen.add(e)
            for _ in range(len(g)+1):
                line.append(cur)
                if cur==p:
                    if len(line)>8:paths.append(line)
                    break
                c=g.get(cur,set())-{prev}
                if len(c)!=1:break
                nxt=next(iter(c));e=frozenset((cur,nxt))
                if e in seen:break
                seen.add(e);prev,cur=cur,nxt
    return paths


def graph_from_mask(mask, method, confidence, min_spur):
    sk=skeleton(mask)
    paths=trace(simplify_graph(sk,min_spur))
    if np.count_nonzero(sk)>50_000:return [],[]
    nodes=[];edges=[];node_by_point={};edge_pairs=set()
    def get_node(p):
        key=tuple(map(int,p))
        if key not in node_by_point:
            id=f"n{len(nodes)+1}"
            node_by_point[key]=id
            nodes.append({"id":id,"kind":"WAYPOINT","point":list(key),"confidence":confidence,"evidence":[method]})
        return node_by_point[key]
    for path in paths:
        xy=np.array([(x,y) for y,x in path],np.float32).reshape(-1,1,2)
        if len(xy)<3:continue
        pts=cv2.approxPolyDP(xy,2.5,False).reshape(-1,2).astype(int).tolist()
        if len(pts)<2:continue
        total=sum(math.dist(a,b) for a,b in zip(pts,pts[1:]))
        if total<min_spur:continue
        for a,b in zip(pts,pts[1:]):
            length=math.dist(a,b)
            if length<1:continue
            src,dst=get_node(a),get_node(b)
            if src==dst:continue
            pair=frozenset((src,dst))
            if pair in edge_pairs:continue
            edge_pairs.add(pair)
            if len(edges)>=2000:return [],[]
            edges.append({"id":f"e{len(edges)+1}","from":src,"to":dst,"points":[a,b],"lengthPx":round(length,3),"confidence":confidence,"evidence":[method]})
    degree={n["id"]:0 for n in nodes}
    for e in edges:degree[e["from"]]+=1;degree[e["to"]]+=1
    for n in nodes:n["kind"]="INTERSECTION" if degree[n["id"]]>=3 else ("TURN" if degree[n["id"]]==2 else "WAYPOINT")
    return nodes,edges


def wall_geometry(im,valid,route,annotation):
    gray=cv2.cvtColor(im,cv2.COLOR_BGR2GRAY)
    valid_float=(valid>0).astype(np.float32)
    bg=cv2.GaussianBlur(gray.astype(np.float32)*valid_float,(0,0),11)
    weights=cv2.GaussianBlur(valid_float,(0,0),11)
    # Ignore missing/excluded pixels when normalising illumination. Otherwise
    # the white-filled legend boundary becomes a fictitious architectural wall.
    bg=bg/np.maximum(weights,1.e-6)
    contrast=bg-gray
    # Local contrast works on yellowed/dim photos; dark stroke candidate,
    # not verified wall segmentation.
    dark=((contrast>10)&(gray<235)&(valid>0)).astype(np.uint8)
    red=cv2.dilate(route.astype(np.uint8),np.ones((5,5),np.uint8))
    dark[(red>0)|(annotation>0)]=0
    dark[cv2.erode(valid,np.ones((5,5),np.uint8))==0]=0
    lines=cv2.HoughLinesP(dark*255,1,np.pi/180,threshold=24,minLineLength=max(22,im.shape[1]//65),maxLineGap=4)
    out=[]
    if lines is not None:
        ordered=sorted(lines.reshape(-1,4).tolist(),key=lambda k:-math.dist(k[:2],k[2:]))
        # Limit output and skip nearly duplicate Hough lines using raster coverage.
        covered=np.zeros(gray.shape,np.uint8)
        for x1,y1,x2,y2 in ordered:
            length=math.dist((x1,y1),(x2,y2))
            sample=np.linspace([x1,y1],[x2,y2],max(2,round(length))).astype(int)
            xx,yy=sample[:,0],sample[:,1]
            if np.mean(covered[yy,xx]>0)>.80:continue
            cv2.line(covered,(x1,y1),(x2,y2),1,3)
            out.append({"points":[[x1,y1],[x2,y2]],"confidence":.60,"evidence":["dark-linear-stroke"]})
            if len(out)>=1200:break
    return dark,out


def line_pixels(a,b):
    """Unique rounded pixel samples along a finite segment."""
    points=np.rint(np.linspace(a,b,max(2,int(math.ceil(math.dist(a,b)))+1))).astype(int)
    return points[:,0],points[:,1]


def stroke_raster(walls,shape):
    out=np.zeros(shape,np.uint8)
    for wall in walls:
        a,b=wall["points"][:2]
        cv2.line(out,tuple(a),tuple(b),1,1)
    return out


def stroke_metrics(raw,clean,dark):
    """Raster support, preserving existing observed stroke coverage; not ground truth."""
    near=cv2.dilate(dark,np.ones((5,5),np.uint8))>0
    before=stroke_raster(raw,dark.shape)>0
    after=stroke_raster(clean,dark.shape)>0
    after_near=cv2.dilate(after.astype(np.uint8),np.ones((5,5),np.uint8))>0
    def ratio(n,d):return round(float(n)/max(1,float(d)),4)
    return {
        "rawCount":len(raw),"cleanCount":len(clean),
        "rawInkSupport":ratio(np.count_nonzero(before&near),np.count_nonzero(before)),
        "cleanInkSupport":ratio(np.count_nonzero(after&near),np.count_nonzero(after)),
        "rawStrokePreservation":ratio(np.count_nonzero(before&after_near),np.count_nonzero(before)),
    }


def coalesce_wall_strokes(walls,dark):
    """Merge near-collinear Hough fragments only with observed dark-stroke support.
    No architectural opening is closed, no true separated wall pair is collapsed.
    """
    if not walls:return []
    support=cv2.dilate(dark,np.ones((3,3),np.uint8))>0
    records=[]
    # Angle/normal bins reduce quadratic work, including diagonal lines.
    buckets={}
    def descriptor(a,b):
        v=b-a;length=float(np.linalg.norm(v))
        if length==0:return None
        # Canonical direction in [0, pi); use negative x for 90–180 degrees.
        if v[1]<0 or (v[1]==0 and v[0]<0):a,b=b,a;v=-v
        u=v/length
        theta=math.atan2(u[1],u[0])
        n=np.array([-u[1],u[0]])
        return a,b,u,n,theta,length
    def bin_keys(a,b):
        desc=descriptor(a,b)
        if desc is None:return []
        a,b,u,n,theta,length=desc
        # Midpoint buckets in projected theta grid; normal drift is limited by
        # comparing actual perpendicular endpoint distances, not bin alone.
        angle=int(round(theta/math.radians(3)))
        angle=min(60,max(0,angle))
        keys=[]
        for aa in range(max(0,angle-1),min(60,angle+1)+1):
            t=aa*math.radians(3)
            nn=np.array([-math.sin(t),math.cos(t)])
            offset=int(round(np.dot((a+b)*.5,nn)/10))
            keys.extend((aa,oo) for oo in range(offset-2,offset+3))
        return keys
    def register(index,a,b):
        for k in bin_keys(a,b):buckets.setdefault(k,set()).add(index)
    sorted_walls=sorted(walls,key=lambda w:-math.dist(*w["points"][:2]))
    for w in sorted_walls:
        a,b=np.array(w["points"],float)
        desc=descriptor(a,b)
        if desc is None:continue
        a,b,u,n,theta,length=desc
        match=None;new_line=None;best=-1.
        possible=set()
        for k in bin_keys(a,b):possible.update(buckets.get(k,()))
        for index in sorted(possible):
            c,d,count=records[index]
            desc2=descriptor(c,d)
            c,d,uu,nn,tt,ll=desc2
            if abs(float(np.dot(u,uu)))<math.cos(math.radians(2.5)):continue
            # Both endpoints align with the longer record's support line.
            perp=np.array([np.dot(a-c,nn),np.dot(b-c,nn)])
            if max(abs(perp))>3.5:continue
            p0,p1=sorted([float(np.dot(a-c,uu)),float(np.dot(b-c,uu))])
            if p0>ll+3 or p1< -3:continue
            overlap=max(0.,min(ll,p1)-max(0.,p0))
            # Separate parallel ink (e.g. true double-wall geometry) is kept.
            # A merged centreline must pass through observed ink in overlap.
            offset=float(np.mean(perp))
            if abs(offset)>1.8 and overlap>12:
                t=np.linspace(max(0,p0)+1,min(ll,p1)-1,12)
                mid=c+t[:,None]*uu+nn*(offset*.5)
                xx=np.clip(np.rint(mid[:,0]).astype(int),0,dark.shape[1]-1)
                yy=np.clip(np.rint(mid[:,1]).astype(int),0,dark.shape[0]-1)
                if np.mean(dark[yy,xx]>0)<.65:continue
            pp=c+min(0.,p0)*uu+nn*offset*.2
            qq=c+max(ll,p1)*uu+nn*offset*.2
            pp=np.rint(pp).astype(int);qq=np.rint(qq).astype(int)
            if np.any(pp<0) or np.any(qq<0) or pp[0]>=dark.shape[1] or qq[0]>=dark.shape[1] or pp[1]>=dark.shape[0] or qq[1]>=dark.shape[0]:continue
            xx,yy=line_pixels(pp,qq)
            on=support[yy,xx]
            # Maximum three *unsupported* pixels; overlap does not bridge a
            # doorway/obstacle opening. Hough's raw gap remains the upper bound.
            if float(np.mean(on))<.85:continue
            gaps=np.diff(np.flatnonzero(np.r_[True,on,True]))-1
            if len(gaps) and int(gaps.max())>3:continue
            score=overlap+min(ll,length)*.1-abs(offset)*2
            if score>best:match=index;new_line=(pp.astype(float),qq.astype(float));best=score
        if match is None:
            index=len(records);records.append([a,b,1]);register(index,a,b)
        else:
            count=records[match][2];records[match]=[new_line[0],new_line[1],count+1]
            register(match,*new_line)
    result=[]
    for a,b,count in records:
        item={"points":[np.rint(a).astype(int).tolist(),np.rint(b).astype(int).tolist()],"confidence":.60,"evidence":["dark-linear-stroke"]}
        if count>1:item["evidence"].append("observed-collinear-coalescence")
        result.append(item)
    return result


def wall_opening_hypotheses(walls,dark,route,annotation):
    """Bounded aligned *openings*, not semantic doors. Require independent
    adjacent-space support in a later stage before outputting a door candidate.
    """
    if len(walls)>1000:return []
    h,w=dark.shape
    max_gap=max(14,min(42,round(w*.025)))
    min_gap=max(7,round(w*.004))
    entries=[];grid={};size=max_gap+6
    for i,wall in enumerate(walls):
        points=np.array(wall["points"],float)
        a,b=points;length=np.linalg.norm(b-a)
        if length<max(24,w*.018):continue
        for p,q in ((a,b),(b,a)):
            tangent=(p-q)/length
            j=len(entries);entries.append((i,p,tangent,length))
            grid.setdefault((int(p[0]//size),int(p[1]//size)),[]).append(j)
    result=[];used=set()
    for i,(wid,p,ta,la) in enumerate(entries):
        gx,gy=int(p[0]//size),int(p[1]//size)
        nearby=[j for x in range(gx-1,gx+2) for y in range(gy-1,gy+2) for j in grid.get((x,y),()) if j>i]
        for j in nearby:
            oid,q,tb,lb=entries[j]
            if wid==oid:continue
            delta=q-p;length=float(np.linalg.norm(delta))
            if not min_gap<=length<=max_gap:continue
            u=delta/length;n=np.array([-u[1],u[0]])
            if float(np.dot(ta,u))<.96 or float(np.dot(tb,-u))<.96:continue
            if abs(float(np.dot(q-p,np.array([-ta[1],ta[0]]))))>2.5:continue
            xx,yy=line_pixels(p,q)
            if len(xx)<7:continue
            if np.mean(route[yy,xx]>0)>.05 or np.any(annotation[yy,xx]>0):continue
            # Most of the interior opening must be free of dark ink. A boundary
            # crossing stroke or continuous broken line is not a door.
            inner=slice(3,-3)
            if np.mean(dark[yy[inner],xx[inner]]>0)>.20:continue
            if len(xx[inner])<3:continue
            mid=(p+q)*.5;cell=(round(mid[0]/5),round(mid[1]/5))
            if cell in used:continue
            used.add(cell)
            result.append({"points":[np.rint(p).astype(int).tolist(),np.rint(q).astype(int).tolist()],"mid":mid,"normal":n,"widthPx":length})
            if len(result)>=200:return result
    return result


def inspect_spaces(dark,valid,route,openings=()):
    """Free-space segmentation. Virtual opening seals are for containment
    hypotheses only, never inserted into observed wall/route geometry."""
    h,w=dark.shape
    closed=cv2.morphologyEx(dark,cv2.MORPH_CLOSE,np.ones((3,3),np.uint8))
    wall=cv2.dilate(closed,np.ones((3,3),np.uint8))
    # For segmentation alone, close candidate openings and evaluate both sides.
    virtual=np.zeros_like(wall)
    for o in openings:
        cv2.line(virtual,tuple(o["points"][0]),tuple(o["points"][1]),1,3)
    barrier=(wall|virtual)
    free=((barrier==0)&(valid>0)).astype(np.uint8)
    n,ls,stats,_=cv2.connectedComponentsWithStats(free,8)
    # Regions touching original valid boundary or excluded legend boundary are
    # not enclosed. Use exterior adjacency in addition to rectangular margins.
    invalid_near=cv2.dilate((valid==0).astype(np.uint8),np.ones((5,5),np.uint8))>0
    exterior=set(np.unique(ls[invalid_near]).tolist())
    observed_near=cv2.dilate(dark,np.ones((9,9),np.uint8))>0
    virtual_near=cv2.dilate(virtual,np.ones((7,7),np.uint8))>0
    regions={};corridors={}
    for i in range(1,n):
        x,y,ww,hh,area=map(int,stats[i])
        if i in exterior or area<max(400,w*h*.00035) or area>w*h*.24 or min(ww,hh)<max(17,w*.009) or x<3 or y<3 or x+ww>=w-3 or y+hh>=h-3:continue
        local=(ls[y:y+hh,x:x+ww]==i).astype(np.uint8)
        result=cv2.findContours(local,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)
        contours=result[-2]
        if not contours:continue
        c=max(contours,key=cv2.contourArea)
        perimeter=cv2.arcLength(c,True)
        if perimeter<45:continue
        area_polygon=cv2.contourArea(c)
        if area_polygon<area*.65:continue
        boundary=np.zeros(local.shape,np.uint8);cv2.drawContours(boundary,[c],-1,1,1)
        observed=float(np.mean(observed_near[y:y+hh,x:x+ww][boundary>0]))
        virtual_fraction=float(np.mean(virtual_near[y:y+hh,x:x+ww][boundary>0]))
        if observed<.82 or virtual_fraction>.20:continue
        eps=max(1.5,min(3.5,perimeter*.0025))
        points=cv2.approxPolyDP(c,eps,True).reshape(-1,2)+np.array([x,y])
        if len(points)<3 or len(points)>120:continue
        polygon=points.astype(int).tolist();polygon.append(polygon[0])
        dt=cv2.distanceTransform(np.pad(local,1),cv2.DIST_L2,5)
        radius=float(dt.max())
        fill=area/(ww*hh)
        slender=max(ww,hh)/max(1,min(ww,hh));span=max(ww,hh)
        local_route=route[y:y+hh,x:x+ww]
        route_overlap=int(np.count_nonzero((local>0)&local_route))
        is_corridor=(radius>=4 and span>=radius*5.5 and (slender>=3 or (fill<.50 and span>=radius*8)))
        item={"points":polygon,"confidence":round(min(.82,.45+.35*observed-.4*virtual_fraction),3),"evidence":["bounded-free-space","observed-boundary-dark-strokes"],"reviewOnly":True,"boundarySupport":round(observed,3),"virtualBoundaryFraction":round(virtual_fraction,3)}
        if virtual_fraction>.015:item["evidence"].append("opening-seal-containment-hypothesis")
        if is_corridor or route_overlap>max(25,span*.18):
            corridors[i]={"item":item,"rect":[x,y,ww,hh],"radius":radius,"slender":slender,"fill":fill,"routeOverlap":route_overlap}
        elif fill>=.45 and area_polygon/max(1,perimeter*perimeter)>.015:
            regions[i]={"item":item,"rect":[x,y,ww,hh]}
    return ls,regions,corridors


def observed_corridor_ribbons(edges,dark,known_regions):
    """Drawing-only corridor strips supported by two observed side walls.

    Evacuation arrows identify a centreline but not the corridor's width. Cast
    normal rays, retain only continuous bilateral support, and never permit
    a strip to enter a room polygon, affect the graph, or bridge missing
    route sections. The original observed wall/route data remains unchanged.
    """
    h,w=dark.shape
    room_mask=np.zeros((h,w),np.uint8)
    for room in known_regions:
        cv2.fillPoly(room_mask,[np.asarray(room["points"],np.int32)],1)
    ink=cv2.dilate(dark,np.ones((3,3),np.uint8))>0
    limit=max(20,min(100,round(w*.065)))
    output=[]
    for edge in edges:
        for seg,(pa,pb) in enumerate(zip(edge["points"],edge["points"][1:])):
            a,b=np.asarray(pa,float),np.asarray(pb,float);length=float(np.linalg.norm(b-a))
            if length<25:continue
            tangent=(b-a)/length;normal=np.array([-tangent[1],tangent[0]])
            positions=np.linspace(4,length-4,max(4,round(length/5)))
            centers=a+positions[:,None]*tangent
            distances=np.arange(5,limit)
            found_sides=[]
            for side in (1,-1):
                probes=np.rint(centers[:,None,None,:]+distances[None,:,None,None]*normal*side+np.arange(-2,3)[None,None,:,None]*tangent).astype(np.int32)
                xx,yy=probes[...,0],probes[...,1]
                valid=((xx>=0)&(xx<w)&(yy>=0)&(yy<h)).all(axis=2)
                sample=ink[np.clip(yy,0,h-1),np.clip(xx,0,w-1)]
                bilateral=valid&(np.count_nonzero(sample,axis=2)>=4)
                found_sides.append([int(distances[row.argmax()]) if row.any() else None for row in bilateral])
            hits=list(zip(centers,*found_sides))
            supported=[(l,r) for _,l,r in hits if l is not None and r is not None]
            if len(supported)<max(4,len(hits)*.60):continue
            left,right=np.median(supported,axis=0)
            if min(left,right)<6 or (left+right)>limit*1.6 or max(left,right)>3.5*min(left,right):continue
            measured=[]
            for center,l,r in hits:
                measured.append((min(l,left*1.12)-2,min(r,right*1.12)-2) if l is not None and r is not None and .50*left<=l<=1.7*left and .50*right<=r<=1.7*right else None)
            good=[i for i,v in enumerate(measured) if v is not None]
            # Interpolate a short display-only width gap (e.g. an observed
            # door opening) within ONE contiguous source edge. Never cross
            # an occluding marker or connect separate graph components.
            estimates=list(measured)
            for lidx,ridx in zip(good,good[1:]):
                if ridx-lidx<=1 or positions[ridx]-positions[lidx]>max(18,min(40,w*.024)):continue
                for j in range(lidx+1,ridx):
                    t=(positions[j]-positions[lidx])/(positions[ridx]-positions[lidx])
                    estimates[j]=tuple((1-t)*a+t*b for a,b in zip(measured[lidx],measured[ridx]))
            runs=[];run=[]
            for j,(center,_,_) in enumerate(hits):
                if estimates[j] is not None:run.append((center,*estimates[j],measured[j] is None))
                else:
                    if len(run)>=4:runs.append(run)
                    run=[]
            if len(run)>=4:runs.append(run)
            for ri,run in enumerate(runs):
                if sum(v[3] for v in run)/len(run)>.28:continue
                side1=[center+normal*l for center,l,r,estimated in run]
                side2=[center-normal*r for center,l,r,estimated in reversed(run)]
                poly=np.rint(np.array(side1+side2)).astype(np.int32)
                # Exclude overlapping recognised room interiors and keep
                # independent wall evidence rather than invented extents.
                x,y,ww,hh=cv2.boundingRect(poly)
                if x<0 or y<0 or x+ww>w or y+hh>h:continue
                local=np.zeros((hh,ww),np.uint8);cv2.fillPoly(local,[poly-np.array([x,y])],1)
                if np.count_nonzero(local)<100 or np.count_nonzero(local&room_mask[y:y+hh,x:x+ww])/np.count_nonzero(local)>.03:continue
                simp=cv2.approxPolyDP(poly.reshape(-1,1,2),2.0,True).reshape(-1,2)
                if len(simp)<3:continue
                points=simp.tolist();points.append(points[0])
                output.append({"id":f"corridor-strip-{edge['id']}-{seg}-{ri}","kind":"UNCONFIRMED_CORRIDOR","geometryType":"Polygon","points":points,"confidence":.44,"reviewOnly":True,"evidence":["observed-route-centreline","bilateral-wall-ray-support","drawing-only-not-routing","no-room-overlap"],"supportFraction":round(len(supported)/len(hits),3),"interpolatedWidthFraction":round(sum(v[3] for v in run)/len(run),3)})
                if len(output)>=200:return output
    return output


def classify_supplemental_walls(walls,rooms,shape):
    """Drawing layer only: retain exact original walls, but distinguish marks
    redundant with a semantic room outline from supplemental structure."""
    h,w=shape;boundary=np.zeros((h,w),np.uint8)
    symbol=np.zeros((h,w),np.uint8)
    for room in rooms:
        poly=np.asarray(room.get("displayPoints",room["points"]),np.int32)
        cv2.polylines(boundary,[poly],True,1,2)
        cv2.fillPoly(symbol,[poly],1)
    radius=max(5,min(12,round(w*.006)))
    covered=cv2.dilate(boundary,np.ones((radius*2+1,radius*2+1),np.uint8))>0
    inside=cv2.erode(symbol,np.ones((radius*2+1,radius*2+1),np.uint8))>0
    for wall in walls:
        yes=interior=total=0
        length=0.
        for a,b in zip(wall["points"],wall["points"][1:]):
            xx,yy=line_pixels(a,b)
            valid=(xx>=0)&(xx<w)&(yy>=0)&(yy<h);xx=xx[valid];yy=yy[valid]
            yes+=int(np.count_nonzero(covered[yy,xx]));interior+=int(np.count_nonzero(inside[yy,xx]));total+=len(xx)
            length+=math.dist(a,b)
        fraction=yes/max(1,total);inner=interior/max(1,total)
        wall["drawRole"]="REDUNDANT_SEMANTIC_BOUNDARY" if fraction>=.80 else ("INTERIOR_DETAIL" if inner>=.80 or length<max(14,w*.013) else "SUPPLEMENTAL_STRUCTURE")
        wall["drawEvidence"]={"semanticBoundarySupport":round(fraction,3),"interiorFraction":round(inner,3),"drawingOnly":True}
    # Structural presentation only: double facade/window strokes and short
    # isolated line fragments are visually secondary. Keep every original
    # wall for conflict detection, topology and the evidence view.
    primary=np.zeros((h,w),np.uint8)
    spread=max(3,min(8,round(w*.0045)))
    for wall in sorted(walls,key=lambda v:-sum(math.dist(a,b) for a,b in zip(v["points"],v["points"][1:]))):
        if wall["drawRole"]!="SUPPLEMENTAL_STRUCTURE":continue
        pts=np.asarray(wall["points"],np.int32)
        length=sum(math.dist(a,b) for a,b in zip(pts,pts[1:]))
        sample_total=near=0
        for a,b in zip(pts,pts[1:]):
            xx,yy=line_pixels(a,b);valid=(xx>=0)&(xx<w)&(yy>=0)&(yy<h);xx,yy=xx[valid],yy[valid]
            sample_total+=len(xx);near+=int(np.count_nonzero(primary[yy,xx]))
        fraction=near/max(1,sample_total)
        # Broad parallel coverage reduces doubled strokes in the drawing,
        # not the observed wall inventory. A low-support short fragment
        # remains visible faintly instead of silently being removed.
        short=length<max(24,min(42,w*.025)) and wall["drawEvidence"]["semanticBoundarySupport"]<.35
        if fraction>=.78 or short:
            wall["drawRole"]="SECONDARY_STRUCTURE"
            wall["drawEvidence"].update({"neighborStrokeSupport":round(fraction,3),"shortIsolatedFragment":bool(short),"drawingOnly":True})
        else:
            cv2.polylines(primary,[pts],False,1,spread*2+1)
    return walls


def semantic_space_geometry(item, shape):
    """Conservative drawing-only simplification with original geometry retained.

    Small door-swing notches and linework artifacts should not appear as holes
    in a room wall. Bound the change with raster symmetric-difference and
    maximum boundary displacement. This never changes graph evidence.
    """
    h,w=shape
    pts=np.asarray(item["points"],np.int32)
    x,y,ww,hh=cv2.boundingRect(pts)
    k=max(3,min(19,round(min(ww,hh)*.14)|1));pad=k+2
    x0=max(0,x-pad);y0=max(0,y-pad);x1=min(w,x+ww+pad);y1=min(h,y+hh+pad)
    local=pts-np.array([x0,y0],np.int32)
    mask=np.zeros((y1-y0,x1-x0),np.uint8)
    cv2.fillPoly(mask,[local],1)
    if np.count_nonzero(mask)<300:return
    smooth=cv2.morphologyEx(mask,cv2.MORPH_CLOSE,cv2.getStructuringElement(cv2.MORPH_ELLIPSE,(k,k)))
    contours=cv2.findContours(smooth,cv2.RETR_EXTERNAL,cv2.CHAIN_APPROX_SIMPLE)[-2]
    if len(contours)!=1:return
    contour=contours[0]
    per=cv2.arcLength(contour,True)
    # Try a source-supported minimum-area rectangle first; this removes
    # door-swing notches from the room fill without changing door positions.
    # Irregular/curved spaces fall back to bounded contour simplification.
    proposals=[]
    if item.get("kind")!="UNCONFIRMED_CORRIDOR" and min(ww,hh)>=18:
        rectangle=np.rint(cv2.boxPoints(cv2.minAreaRect(contour))).astype(np.int32)
        if len(np.unique(rectangle,axis=0))==4:
            proposals.append(("bounded-orthogonal-room",rectangle))
    for factor in (1.,.7,.4):
        epsilon=max(1.4,min(6.0,per*.006))*factor
        proposals.append(("bounded-semantic-contour-regularization",cv2.approxPolyDP(contour,epsilon,True).reshape(-1,2)))
    for method,simplified in proposals:
        if len(simplified)<3 or len(simplified)>len(pts)-1:continue
        proposal=np.zeros_like(mask);cv2.fillPoly(proposal,[simplified],1)
        changed=np.count_nonzero(mask!=proposal)/max(1,np.count_nonzero(mask))
        if changed>.035:continue
        original_boundary=mask^cv2.erode(mask,np.ones((3,3),np.uint8))
        proposed_boundary=proposal^cv2.erode(proposal,np.ones((3,3),np.uint8))
        displacement=max(float(cv2.distanceTransform(1-original_boundary,cv2.DIST_L2,5)[proposed_boundary>0].max()),float(cv2.distanceTransform(1-proposed_boundary,cv2.DIST_L2,5)[original_boundary>0].max()))
        if displacement>max(5,min(12,min(ww,hh)*.12)):continue
        output=(simplified+np.array([x0,y0])).astype(int).tolist()
        output.append(output[0])
        item["displayPoints"]=output
        item["displayEvidence"]={"method":method,"areaChangeFraction":round(changed,4),"maximumDisplacementPx":round(displacement,3),"originalVertexCount":len(pts),"displayVertexCount":len(output),"drawingOnly":True}
        return


def doorway_candidates(openings,labels,rooms,corridors,dark):
    output=[];used=set()
    for o in openings:
        mid=o["mid"];normal=o["normal"];sides=[]
        for sign in (-1,1):
            pts=np.rint(mid+sign*np.arange(5,17)[:,None]*normal).astype(int)
            x,y=pts[:,0],pts[:,1]
            if np.any(x<0) or np.any(x>=dark.shape[1]) or np.any(y<0) or np.any(y>=dark.shape[0]):
                sides.append(0);continue
            ids=labels[y,x];ids=ids[ids>0]
            sides.append(int(np.bincount(ids).argmax()) if len(ids) else 0)
        a,b=sides
        if a==b or not ((a in rooms and b in corridors) or (b in rooms and a in corridors)):continue
        pair=(min(a,b),max(a,b),round(mid[0]/8),round(mid[1]/8))
        if pair in used:continue
        used.add(pair)
        output.append({"points":o["points"],"confidence":.52,"evidence":["opposing-observed-collinear-wall-ends","vacant-opening-between-enclosed-room-and-corridor-hypotheses"],"reviewOnly":True,"widthPx":round(o["widthPx"],2)})
    return output


def corridor_region_proposal(labels,rooms,corridor_items,original_mask):
    if not corridor_items:return np.zeros(labels.shape,bool),False,0
    out=np.isin(labels,list(corridor_items.keys()))
    # Room adjacency on observed dark boundaries corroborates a narrow region
    # as a corridor, rather than an isolated long closet/shaft.
    near=cv2.dilate(out.astype(np.uint8),np.ones((23,23),np.uint8))>0
    adjacent=set(np.unique(labels[near]).tolist())&set(rooms)
    # A door seal was segmentation-only; paths remain in observed empty pixels.
    out &= original_mask==0
    strong=bool(len(corridor_items)==1 and len(adjacent)>=2)
    return out,strong,len(adjacent)


def observed_route_support(mask,edges):
    if not edges:return 0.
    yes=total=0
    for e in edges:
        xx,yy=line_pixels(e["points"][0],e["points"][-1]);total+=len(xx)
        yes+=int(np.count_nonzero(mask[yy,xx]))
    return yes/max(1,total)

def door_swing_candidates(rooms,route,dark,corridor_mask,existing):
    """Candidate swing-symbol geometry: a narrow, rounded inward notch in a
    bounded room beside observed route / corroborated corridor. Decorative
    or structural notches can look similar; no automatic semantic approval."""
    output=list(existing)
    h,w=dark.shape
    route_distance=cv2.distanceTransform((route==0).astype(np.uint8),cv2.DIST_L2,5) if np.any(route) else None
    corridor_near=cv2.dilate(corridor_mask.astype(np.uint8),np.ones((17,17),np.uint8))>0 if np.any(corridor_mask) else None
    ink_near=cv2.dilate(dark,np.ones((7,7),np.uint8))>0
    centres=[np.mean(o["points"],axis=0) for o in existing]
    for room in rooms:
        pts=np.array(room["points"][:-1],np.float32)
        if len(pts)<7:continue
        hull=cv2.convexHull(pts,returnPoints=False)
        if hull is None:continue
        indices=sorted(set(hull.reshape(-1).tolist()))
        for k,first in enumerate(indices):
            last=indices[(k+1)%len(indices)]
            chain=pts[first:last+1] if last>first else np.vstack([pts[first:],pts[:last+1]])
            if len(chain)<5:continue
            a,b=chain[0],chain[-1];delta=b-a;length=float(np.linalg.norm(delta))
            if length<25:continue
            tangent=delta/length;normal=np.array([-tangent[1],tangent[0]])
            signed=(chain-a)@normal
            ps=(chain-a)@tangent
            depth=np.abs(signed)
            active=depth>2.5
            changes=np.flatnonzero(np.diff(np.r_[False,active,False]))
            for start,end in zip(changes[::2],changes[1::2]):
                if start==0 or end>=len(chain) or end-start<2:continue
                left,right=chain[start-1],chain[end]
                gap=float(np.linalg.norm(right-left))
                inner=chain[start:end]
                dep=float(np.max(depth[start:end]))
                if not max(7,w*.004)<gap<min(55,max(22,w*.032)):continue
                if not .28<dep/gap<1.45 or dep<4:continue
                # Door swing/leaf notch requires multiple angled/curved
                # segments, not a one-bend rectangle or small column.
                part=chain[start-1:end+1]
                diffs=np.diff(part,axis=0)
                angles=np.arctan2(diffs[:,1],diffs[:,0])
                bends=np.abs((np.diff(angles)+np.pi)%(2*np.pi)-np.pi)
                if not np.any((bends>.20)&(bends<1.25)):continue
                xx=np.clip(np.rint(inner[:,0]).astype(int),0,w-1)
                yy=np.clip(np.rint(inner[:,1]).astype(int),0,h-1)
                if np.mean(ink_near[yy,xx])<.70:continue
                centre=(left+right)*.5
                outward=-normal*np.sign(float(np.mean(signed[start:end])))
                # Outward segment must actually face a supported corridor.
                probes=np.rint(centre+np.arange(5,26)[:,None]*outward).astype(int)
                xx,yy=probes[:,0],probes[:,1]
                if np.any(xx<0) or np.any(xx>=w) or np.any(yy<0) or np.any(yy>=h):continue
                adjacent=False
                if corridor_near is not None:adjacent=float(np.mean(corridor_near[yy,xx]))>.40
                if route_distance is not None:
                    adjacent=float(np.min(route_distance[yy,xx]))<max(18,w*.02)
                if not adjacent or np.mean(dark[yy,xx]>0)>.25:continue
                if any(np.linalg.norm(centre-c)<max(7,w*.006) for c in centres):continue
                centres.append(centre)
                output.append({"points":[np.rint(left).astype(int).tolist(),np.rint(right).astype(int).tolist()],"confidence":.46,"evidence":["bounded-room-wall-notch","observed-angled-swing-like-strokes","adjacent-corridor-evidence"],"reviewOnly":True,"widthPx":round(gap,2)})
                if len(output)>=100:return output
    return output


def room_access_hypotheses(doors,rooms,edges,dark):
    """Separate unapproved geometric access suggestions from a door candidate
    toward the nearest observed corridor edge, with an empty sampled segment."""
    output=[]
    if not edges:return output
    h,w=dark.shape
    for i,door in enumerate(doors):
        p=np.mean(door["points"],axis=0)
        # Require a nearby supported room boundary (not arbitrary line gap).
        adjacent=[]
        for j,room in enumerate(rooms):
            poly=np.array(room["points"],np.float32)
            distance=abs(cv2.pointPolygonTest(poly,tuple(map(float,p)),True))
            if distance<max(10,w*.012):adjacent.append((distance,j))
        if not adjacent:continue
        adjacent.sort()
        if len(adjacent)>1 and adjacent[1][0]-adjacent[0][0]<2.5:continue
        best=None
        for e in edges:
            for seg,(pa,pb) in enumerate(zip(e["points"],e["points"][1:])):
                a=np.array(pa,float);b=np.array(pb,float)
                v=b-a;norm=float(np.dot(v,v))
                if norm==0:continue
                t=max(0.,min(1.,float(np.dot(p-a,v)/norm)))
                q=a+t*v;dist=float(np.linalg.norm(q-p))
                if not 4<=dist<=max(35,w*.055):continue
                xx,yy=line_pixels(p,q)
                if len(xx)<7:continue
                # Skip printed door symbol, but retain conservative obstacle
                # clearance along the exact observed polyline projection.
                if np.mean(dark[yy[5:],xx[5:]]>0)>.08:continue
                if best is None or dist<best[0]:best=(dist,e,q,seg,t)
        if best:
            dist,e,q,seg,t=best
            a=np.rint(p).astype(int).tolist();b=[round(float(v),6) for v in q]
            output.append({"id":f"access{i+1}","doorId":door["id"],"roomId":rooms[adjacent[0][1]]["id"],"toEdge":e["id"],"sourceSegment":seg,"sourceFraction":round(t,9),"points":[a,b],"lengthPx":round(math.dist(a,b),3),"confidence":.35,"evidence":["review-only-door-candidate","nearest-observed-corridor-line","sampled-dark-stroke-clearance"],"reviewOnly":True})
    return output

def ocr_room_labels(frame,labels,room_pairs):
    """Optional local Tesseract OCR: extract room-number-like tokens only,
    independently repeat two image normalizations, and associate with the
    bounded candidate containing the original token. No text generated."""
    import re
    import shutil
    import subprocess
    from collections import defaultdict
    exe=shutil.which("tesseract")
    if not exe or not room_pairs:return {"available":bool(exe),"tested":0,"matched":0}
    gray=cv2.cvtColor(frame,cv2.COLOR_BGR2GRAY)
    tiles=[]
    for rid,rec in room_pairs[:64]:
        x,y,w,h=map(int,rec["rect"])
        local=gray[y:y+h,x:x+w]
        # The free-space connected component has tiny holes at printed
        # glyph ink. Fill the exterior contour before excluding its boundary.
        mask=np.zeros((h,w),np.uint8)
        poly=np.array(rec["item"]["points"],np.int32)-np.array([x,y],np.int32)
        cv2.fillPoly(mask,[poly],1)
        interior=cv2.erode(mask,np.ones((9,9),np.uint8))>0
        if min(w,h)<17 or np.count_nonzero(interior)<50:continue
        bg=cv2.GaussianBlur(local,(0,0),5)
        ink=((bg.astype(np.int16)-local.astype(np.int16)>5)&interior).astype(np.uint8)
        n,ll,stats,_=cv2.connectedComponentsWithStats(ink,8)
        # Compact glyphs; furniture, wall outlines, stair hatches rejected later
        # by token regex, confidence, two-pass agreement, and room association.
        hmax=max(12,min(32,round(frame.shape[1]*.018)))
        glyphs=[]
        for a,b,ww,hh,area in stats[1:]:
            if 2<=hh<=hmax and 1<=ww<=hmax*2.2 and area>=2:
                glyphs.append([int(a),int(b),int(ww),int(hh),int(area)])
        if not glyphs or len(glyphs)>220:continue
        # Group comparable-height glyphs along horizontal text baselines.
        groups=[];used=set()
        for k,g in enumerate(glyphs):
            if k in used:continue
            stack=[k];used.add(k);members=[]
            while stack:
                t=stack.pop();aa,bb,ww,hh,_=glyphs[t];members.append(glyphs[t])
                for j,other in enumerate(glyphs):
                    if j in used:continue
                    c,d,ii,jj,_=other
                    ydelta=abs((bb+hh/2)-(d+jj/2))
                    xgap=max(c-(aa+ww),aa-(c+ii),0)
                    if ydelta<=max(2.5,min(hh,jj)*.55) and max(hh,jj)<=2.0*min(hh,jj) and xgap<=max(4,max(hh,jj)*1.15):
                        used.add(j);stack.append(j)
            groups.append(members)
        for group in groups:
            gx=min(z[0] for z in group);gy=min(z[1] for z in group)
            gr=max(z[0]+z[2] for z in group);gb=max(z[1]+z[3] for z in group)
            gw,gh=gr-gx,gb-gy
            if gw<5 or gh<2 or gw/gh<1.05 or gw/gh>10 or len(group)>14:continue
            if len(group)<2 and gw/gh<1.6:continue
            pad=max(3,round(gh*.35));l=max(0,gx-pad);t=max(0,gy-pad);r=min(w,gr+pad);b=min(h,gb+pad)
            raw=local[t:b,l:r].copy()
            raw[~interior[t:b,l:r]]=255
            # Upscale tiny printed room numbers while preserving token position.
            scale=min(7.,max(1.5,32./max(3,gh)))
            up=cv2.resize(raw,None,fx=scale,fy=scale,interpolation=cv2.INTER_CUBIC)
            if up.shape[1]>420 or up.shape[0]>95:continue
            p10,p90=np.percentile(up,[10,90])
            if p90-p10<8:continue
            norm=np.clip((up.astype(float)-p10)*255/max(1,p90-p10),0,255).astype(np.uint8)
            # A distinct second image normalization confirms the string.
            binary=cv2.threshold(up,0,255,cv2.THRESH_BINARY+cv2.THRESH_OTSU)[1]
            yc,xc=int(y+(gy+gb)/2),int(x+(gx+gr)/2)
            if not (0<=xc<labels.shape[1] and 0<=yc<labels.shape[0] and 0<=xc-x<w and 0<=yc-y<h and interior[yc-y,xc-x]):continue
            rank=abs(xc-(x+w/2))/max(w,1)+abs(yc-(y+h/2))/max(h,1)+(.12 if len(group)<3 else 0)
            tiles.append((rid,[xc,yc],norm,binary,rank))
    if not tiles:return {"available":True,"tested":0,"matched":0}
    # Bound OCR workload; first candidate from each region then further
    # candidates. OCR each compact tile separately so sparse-sheet layout
    # does not confuse Tesseract. Local CPU concurrency is capped at three.
    from concurrent.futures import ThreadPoolExecutor
    unique=defaultdict(list)
    for v in tiles:unique[v[0]].append(v)
    for values in unique.values():values.sort(key=lambda v:v[4])
    tiles=[]
    for round_no in range(6):
        for rid in sorted(unique):
            if len(unique[rid])>round_no:tiles.append(unique[rid][round_no])
            if len(tiles)>=72:break
        if len(tiles)>=72:break
    regex=re.compile(r"^[A-Z]?[0-9]{2,4}(?:-[0-9]{1,2})?$")
    def token_from_tile(image,psm="6"):
        # Crop background while keeping a clear white border for single-line mode.
        ys,xs=np.where(image<220)
        if not len(xs):return None
        tile=image[ys.min():ys.max()+1,xs.min():xs.max()+1]
        tile=cv2.copyMakeBorder(tile,12,12,12,12,cv2.BORDER_CONSTANT,value=255)
        ok,encoded=cv2.imencode(".png",tile)
        if not ok:return None
        try:
            proc=subprocess.run([exe,"stdin","stdout","--psm",psm,"-l","eng","-c","tessedit_char_whitelist=ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-","tsv"],input=encoded.tobytes(),capture_output=True,timeout=2,check=False,env={**__import__("os").environ,"OMP_THREAD_LIMIT":"1"})
        except (subprocess.TimeoutExpired,OSError):return None
        if proc.returncode:return None
        valid=[]
        for line in proc.stdout.decode("utf-8",errors="replace").splitlines()[1:]:
            fields=line.split("\t")
            if len(fields)<12:continue
            try:conf=float(fields[10]);token=fields[11].strip()
            except ValueError:continue
            if token and conf>=0:valid.append((token,conf))
        if len(valid)!=1:return None
        token,conf=valid[0]
        return (token,conf) if conf>=65 and regex.fullmatch(token) else None
    def pair(tile):
        first=token_from_tile(tile[2],"6")
        second=token_from_tile(tile[3],"6")
        if first and second and first[0]==second[0] and max(first[1],second[1])>=78:
            return first[0],min(first[1],second[1])
        if not first and not second:return None
        # Alternate layout mode only when both distinct renderings agree.
        first=token_from_tile(tile[2],"7")
        second=token_from_tile(tile[3],"7")
        if not first or not second or first[0]!=second[0] or max(first[1],second[1])<78:return None
        return first[0],min(first[1],second[1])
    candidates=defaultdict(dict)
    with ThreadPoolExecutor(max_workers=3) as pool:
        for tile,result in zip(tiles,pool.map(pair,tiles)):
            if not result:continue
            token,conf=result;rid,point,*_=tile
            if token not in candidates[rid] or conf>candidates[rid][token][0]:candidates[rid][token]=(conf,point)
    matched=0
    for rid,rec in room_pairs:
        options=candidates.get(rid,{})
        if len(options)!=1:continue
        token,(conf,point)=next(iter(options.items()))
        rec["item"]["label"]=token
        rec["item"]["labelConfidence"]=round(conf/100,3)
        rec["item"]["labelPosition"]=point
        rec["item"]["labelEvidence"]=["local-ocr-two-normalizations-exact-agreement","token-centre-within-region"]
        matched+=1
    return {"available":True,"tested":len(tiles),"matched":matched,"complete":True}

def facility_symbol_candidates(frame,valid,annotation,route,edges):
    """Colour and shape evidence from printed pictograms only. Semantic type
    and real-world accessibility remain explicit review decisions."""
    h,w=frame.shape[:2];hsv=cv2.cvtColor(frame,cv2.COLOR_BGR2HSV);hh,ss,vv=cv2.split(hsv)
    blue,green,red=frame.astype(np.int16).transpose(2,0,1)
    allowed=(valid>0)&(annotation==0)
    masks=[
      ("green",((hh>=27)&(hh<=95)&(ss>=17)&(vv>=40)&(green-red>=6)&(green-blue>=2))),
      ("blue",((hh>=88)&(hh<=135)&(ss>=22)&(vv>=40)&(blue-red>=9))),
      ("magenta",((hh>=135)&(hh<=179)&(ss>=24)&(vv>=40)&(red-green>=8)&(blue-green>=4)&(route==0)))]
    output=[]
    for color,raw in masks:
        raw=(raw&allowed).astype(np.uint8)
        kernel=9 if color=="green" else 3
        mask=cv2.morphologyEx(raw,cv2.MORPH_CLOSE,np.ones((kernel,kernel),np.uint8))
        _,_,stats,_=cv2.connectedComponentsWithStats(mask,8)
        for x,y,ww,tt,area in stats[1:]:
            x,y,ww,tt,area=map(int,(x,y,ww,tt,area))
            if max(ww,tt)>max(25,w*.034) or min(ww,tt)<max(5,w*.003) or area<max(45,w*.055):continue
            aspect=ww/max(1,tt);fill=np.count_nonzero(raw[y:y+tt,x:x+ww])/(ww*tt)
            if color=="green":
                if not .55<=aspect<=1.65 or fill<.20:continue
                kind="EXIT";label="비상구 표식"
            elif color=="blue":
                if .75<=aspect<=1.4 and fill>=.56:
                    kind="ELEVATOR";label="승강기 표식"
                elif .32<=aspect<=.78 and fill>=.43 and area>=max(70,w*.075):
                    kind="RESTROOM";label="남성 화장실 표식"
                else:continue
            else:
                if not .28<=aspect<=.85 or fill<.40 or area<max(55,w*.065):continue
                kind="RESTROOM";label="여성 화장실 표식"
            center=[x+ww/2,y+tt/2]
            output.append({"id":f"facility-{len(output)+1}","kind":kind,"points":[center],"symbolBox":[x,y,ww,tt],"label":label,"confidence":.54 if kind=="EXIT" else .48,"evidence":[f"compact-{color}-pictogram","observed-coloured-print","review-only-semantic-hypothesis"],"reviewOnly":True})
            if len(output)>=80:return output
    return output


def stair_symbol_candidates(walls,facilities,shape):
    """Repeated parallel tread strokes near a printed exit are stair-like
    candidates only, distinct from elevator/exit review and cross-floor links."""
    h,w=shape;segments=[];grid={};cell=max(20,w*.065)
    exits=[f["points"][0] for f in facilities if f["kind"]=="EXIT"]
    if not exits:return []
    for a in walls:
        p,q=np.asarray(a["points"],float);delta=q-p;L=float(np.linalg.norm(delta))
        if not max(9,w*.006)<L<max(35,w*.06):continue
        t=delta/L
        if t[0]<0 or (abs(t[0])<1e-6 and t[1]<0):t=-t
        mid=(p+q)/2;idx=len(segments);segments.append((p,q,mid,t,L));grid.setdefault((int(mid[0]//cell),int(mid[1]//cell)),[]).append(idx)
    parent=list(range(len(segments)))
    def root(i):
        while parent[i]!=i:parent[i]=parent[parent[i]];i=parent[i]
        return i
    for i,(_,_,a,t,L) in enumerate(segments):
        gx,gy=int(a[0]//cell),int(a[1]//cell);nor=np.array([-t[1],t[0]])
        for x in range(gx-1,gx+2):
            for y in range(gy-1,gy+2):
                for j in grid.get((x,y),()):
                    if j>=i:continue
                    _,_,b,s,M=segments[j];d=b-a
                    if abs(np.dot(t,s))<.98 or not .55<=L/M<=1.85:continue
                    along=abs(np.dot(d,t));across=abs(np.dot(d,nor))
                    if along<min(L,M)*.38 and max(2,w*.0015)<across<max(8,w*.009):parent[root(i)]=root(j)
    groups={}
    for i in range(len(segments)):groups.setdefault(root(i),[]).append(i)
    output=[]
    for group in groups.values():
        if len(group)<7:continue
        pts=np.vstack([np.array(segments[i][:2]) for i in group]);x,y,ww,hh=cv2.boundingRect(pts.astype("float32"))
        if min(ww,hh)<8 or max(ww,hh)>w*.13 or not .24<=ww/hh<=4.1:continue
        center=[x+ww/2,y+hh/2]
        if min(math.dist(center,q) for q in exits)>w*.19:continue
        if any(f["kind"]!="EXIT" and math.dist(center,f["points"][0])<max(ww,hh)*.65 for f in facilities):continue
        output.append({"id":f"stairs-{len(output)+1}","kind":"STAIR","points":[center],"symbolBox":[x,y,ww,hh],"label":"계단 표식","confidence":.42,"evidence":["repeated-parallel-observed-tread-strokes","near-printed-exit","review-only-semantic-hypothesis"],"reviewOnly":True})
        if len(output)>=30:break
    return output


def attach_pdf_native_labels(room_pairs,tokens,transform):
    """Match original PDF text boxes to exactly one observed bounded space.
    Token names are extracted by the local PDF renderer, not generated;
    conflicting OCR or multiple room labels are withheld for review.
    """
    import re
    found={};conflicts=0;matched=0
    if not isinstance(tokens,list):return {"tested":0,"matched":0,"conflicts":0}
    for token in tokens[:256]:
        if not isinstance(token,dict) or token.get("evidence")!="LOCAL_PDF_NATIVE_TEXT_BOX":continue
        text=token.get("token");point=token.get("point")
        if not isinstance(text,str) or not re.fullmatch(r"[A-Z]?[0-9]{2,4}(?:-[0-9]{1,2})?",text) or not isinstance(point,list) or len(point)!=2 or not all(isinstance(v,(int,float)) and math.isfinite(v) for v in point):continue
        q=transform@np.array([*point,1.],np.float64)
        if abs(q[2])<1e-9:continue
        xy=(float(q[0]/q[2]),float(q[1]/q[2]))
        hits=[rid for rid,rec in room_pairs if cv2.pointPolygonTest(np.asarray(rec["item"]["points"],np.float32),xy,True)>=1.5]
        if len(hits)==1:found.setdefault(hits[0],{})[text]=[round(v,3) for v in xy]
    for rid,rec in room_pairs:
        choices=found.get(rid,{})
        if not choices:continue
        item=rec["item"]
        if len(choices)!=1 or (item.get("label") and item["label"] not in choices):
            item["labelConflict"]={"nativeTokens":sorted(choices),"ocrToken":item.get("label")}
            for field in ("label","labelConfidence","labelPosition","labelEvidence"):item.pop(field,None)
            conflicts+=1;continue
        text,point=next(iter(choices.items()))
        item["label"]=text;item["labelPosition"]=point
        item["labelConfidence"]=.98
        item["labelEvidence"]=["local-pdf-native-text-box","source-to-derived-coordinate-transform","unique-bounded-space-association"]
        matched+=1
    return {"tested":min(len(tokens),256),"matched":matched,"conflicts":conflicts}


def crossing_candidates(dark,edges):
    """Potential contradictory dark stroke crossing: flag, never interpret as a verified wall."""
    if not edges:return []
    h,w=dark.shape
    lines=cv2.HoughLinesP(dark*255,1,np.pi/180,threshold=30,minLineLength=max(45,w//30),maxLineGap=20)
    if lines is None:return []
    thick=cv2.dilate(dark,np.ones((5,5),np.uint8))
    conflicts=set()
    p=np.array([e["points"][0] for e in edges],float)
    q=np.array([e["points"][-1] for e in edges],float)
    r=q-p;lr=np.linalg.norm(r,axis=1)
    rows=lines.reshape(-1,4)
    if len(rows)>1600:
        order=np.argsort(-np.linalg.norm(rows[:,:2]-rows[:,2:],axis=1))
        rows=rows[order[:1600]]
    pending=np.ones(len(edges),bool)
    for x1,y1,x2,y2 in rows:
        a=np.array([x1,y1],float);b=np.array([x2,y2],float)
        v=b-a;lv=np.linalg.norm(v)
        if lv<45:continue
        unit=v/lv
        den=r[:,0]*v[1]-r[:,1]*v[0]
        eligible=(np.abs(den)>=.70*lr*lv)&(np.abs(den)>1.e-8)&(lr>=10)&pending
        idx=np.flatnonzero(eligible)
        if not len(idx):continue
        d=a-p[idx]
        t=(d[:,0]*v[1]-d[:,1]*v[0])/den[idx]
        u=(d[:,0]*r[idx,1]-d[:,1]*r[idx,0])/den[idx]
        hit=(t>.03)&(t<.97)&(u>22/lv)&(u<1-22/lv)
        for i,along in zip(idx[hit],t[hit]):
            cross=p[i]+along*r[i]
            supported=[]
            for sign in (-1,1):
                pts=np.rint(cross+sign*np.arange(10,23)[:,None]*unit).astype(int)
                if np.any(pts[:,0]<0) or np.any(pts[:,0]>=w) or np.any(pts[:,1]<0) or np.any(pts[:,1]>=h):
                    supported.append(False)
                else:supported.append(np.mean(thick[pts[:,1],pts[:,0]]>0)>=.70)
            if all(supported):
                conflicts.add(edges[i]["id"]);pending[i]=False
        if not pending.any():break
    return sorted(conflicts)


def plain_corridor_mask(dark,valid):
    # Clean floor plan: enclosed elongated free spaces bounded by dark wall marks.
    # Do not infer portals or traverse unbounded/open regions.
    walls=cv2.morphologyEx(dark,cv2.MORPH_CLOSE,np.ones((3,3),np.uint8))
    walls=cv2.dilate(walls,np.ones((3,3),np.uint8))
    free=((walls==0)&(valid>0)).astype(np.uint8)
    n,ls,st,_=cv2.connectedComponentsWithStats(free,8)
    out=np.zeros(free.shape,bool)
    h,w=free.shape
    min_span=max(35,w*.035)
    for i in range(1,n):
        x,y,ww,hh,area=map(int,st[i])
        if area<350 or area>w*h*.22 or min(ww,hh)<10 or max(ww,hh)<min_span:continue
        if x<=round(w*.01) or y<=round(h*.01) or x+ww>=w-round(w*.01) or y+hh>=h-round(h*.01):continue
        local=ls[y:y+hh,x:x+ww]==i
        padded=np.pad(local.astype(np.uint8),1)
        dt=cv2.distanceTransform(padded,cv2.DIST_L2,5)
        radius=float(dt.max())
        fill=area/(ww*hh)
        slender=max(ww,hh)/max(1,min(ww,hh))
        # A narrow enclosed rectangle or bent thin polygon. Large rooms
        # and open inter-room spaces must be manually resolved.
        if not (radius>=4 and max(ww,hh)>=radius*5.5 and (slender>=3 or (fill<.50 and max(ww,hh)>=radius*8))):continue
        out[y:y+hh,x:x+ww]|=local
    return out


def marker_gap_candidates(nodes,edges,markers):
    """Suggest a *separate* hypothesis for a bounded printed occlusion only.
    No hypotheses are inserted into observed graph edges or routed automatically.
    """
    by_id={n["id"]:np.array(n["point"],dtype=float) for n in nodes}
    neighbor={n["id"]:[] for n in nodes}
    for e in edges:
        neighbor[e["from"]].append(e["to"]);neighbor[e["to"]].append(e["from"])
    result=[]
    for x,y,r in markers:
        center=np.array([x,y],dtype=float)
        terminals=[]
        for id,p in by_id.items():
            if len(neighbor[id])!=1:continue
            distance=np.linalg.norm(p-center)
            if not r-2<=distance<=r+max(10,r*.3):continue
            # Trace tangent at terminal on observed geometry (skip minuscule turns).
            prev=id;cur=neighbor[id][0]
            for _ in range(6):
                if np.linalg.norm(by_id[cur]-p)>=12 or len(neighbor[cur])!=2:break
                prev,cur=cur,next(z for z in neighbor[cur] if z!=prev)
            direction=p-by_id[cur]
            if np.linalg.norm(direction)<8:continue
            terminals.append((id,p,direction/np.linalg.norm(direction)))
        candidates=[]
        for ia,(a,p,ta) in enumerate(terminals):
            for b,q,tb in terminals[ia+1:]:
                delta=q-p;length=np.linalg.norm(delta)
                if length<r*1.5 or length>r*2.65:continue
                d=delta/length
                # Opposite tangent signs aligned at cosine >= .95; the
                # intervening segment must pass near the documented marker centre.
                if float(np.dot(ta,d))<.95 or float(np.dot(tb,-d))<.95:continue
                if float(np.dot(p-center,q-center))>=0:continue
                cross=abs(float(d[0]*(center-p)[1]-d[1]*(center-p)[0]))
                if cross>r*.3:continue
                candidates.append((a,b,p,q,length))
        # Multiple plausible connections are ambiguous: produce none.
        if len(candidates)==1:
            a,b,p,q,length=candidates[0]
            result.append({"id":f"gap{len(result)+1}","from":a,"to":b,"points":[p.astype(int).tolist(),q.astype(int).tolist()],"lengthPx":round(float(length),3),"confidence":.35,"evidence":["detected-printed-location-marker","opposing-observed-collinear-route-endpoints"],"reviewOnly":True})
    return result


def component_count(nodes,edges):
    parents={n["id"]:n["id"] for n in nodes}
    def find(x):
        while parents[x]!=x:
            parents[x]=parents[parents[x]];x=parents[x]
        return x
    for e in edges:parents[find(e["from"])]=find(e["to"])
    return len({find(x) for x in parents})


def vector_svg(result):
    from html import escape
    p=result["plan"];w,h=p["width"],p["height"]
    coords=lambda v:" ".join(f"{int(x)},{int(y)}" for x,y in v.get("displayPoints",v["points"]))
    lines=[f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" role="img" aria-label="Unverified vector floor-plan proposal">',f'<rect width="{w}" height="{h}" fill="#fbfcfd"/>','<g fill="#edf1f7" stroke="#bac5d3" stroke-width="1.2">']
    for v in p["regions"]:lines.append(f'<polygon points="{coords(v)}"/>')
    for v in p.get("corridorRegions",[]):lines.append(f'<polygon points="{coords(v)}" fill="#f7f4e9" stroke="#d7cfae"/>')
    lines.append('</g><g fill="none" stroke="#475569" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">')
    for v in p["walls"]:
        if v.get("drawRole")=="REDUNDANT_SEMANTIC_BOUNDARY":continue
        opacity=".18" if v.get("drawRole")=="SECONDARY_STRUCTURE" else ".24" if v.get("drawRole")=="INTERIOR_DETAIL" else ".85"
        lines.append(f'<polyline points="{coords(v)}" stroke-opacity="{opacity}"/>')
    lines.append('</g><g fill="none" stroke="#2563eb" stroke-opacity=".75" stroke-width="2.5" stroke-linecap="round">')
    for v in result["edges"]:lines.append(f'<polyline points="{coords(v)}"/>')
    lines.append('</g><g fill="none" stroke="#0d9488" stroke-width="2.5" stroke-dasharray="5 3">')
    for v in result.get("accessCandidates",[]):lines.append(f'<polyline points="{coords(v)}"/>')
    for v in p["doors"]:lines.append(f'<polyline points="{coords(v)}"/>')
    lines.append('</g><g fill="#fff" stroke="#2563eb" stroke-width="1.5">')
    for n in result["nodes"]:
        x,y=n["point"];lines.append(f'<circle cx="{int(x)}" cy="{int(y)}" r="3"/>')
    lines.append('</g><g font-family="sans-serif" font-size="12" text-anchor="middle" fill="#7c4a12">')
    for v in p["regions"]:
        if not v.get("label") or not v.get("labelPosition"):continue
        x,y=v["labelPosition"];lines.append(f'<text x="{int(x)}" y="{int(y)}">{escape(v["label"])}?</text>')
    lines.append('</g><g font-family="sans-serif" text-anchor="middle" font-size="10">')
    for v in p.get("facilities",[]):
        x,y=v["points"][0];color={"EXIT":"#16a34a","ELEVATOR":"#2563eb","STAIR":"#7c3aed","RESTROOM":"#0f766e"}.get(v["kind"],"#64748b")
        lines.append(f'<circle cx="{x}" cy="{y}" r="5" fill="{color}"><title>{escape(v.get("label",v["kind"]))}?</title></circle>')
    lines.append('</g></svg>')
    return "\n".join(lines)


def analyse(path,roi=None,quad=None,source_tokens=None):
    start=time.monotonic()
    cv2.setNumThreads(2)
    im,sha=read_image(Path(path))
    oh,ow=im.shape[:2]
    frame,valid,H,method,excluded,warnings=normalise(im,roi,quad)
    h,w=frame.shape[:2]
    annotation,markers=annotation_masks(frame,valid)
    mask=route_mask(frame,valid,annotation)
    dark,raw_walls=wall_geometry(frame,valid,mask,annotation)
    walls=coalesce_wall_strokes(raw_walls,dark)
    wall_cleanup=stroke_metrics(raw_walls,walls,dark)
    opening_hypotheses=wall_opening_hypotheses(walls,dark,mask,annotation)
    # Extract room/space candidates first from directly enclosed geometry,
    # then separately use tentative opening seals for semantic segmentation.
    observed_labels,observed_rooms,observed_corridors=inspect_spaces(dark,valid,mask)
    labels,room_items,corridor_items=inspect_spaces(dark,valid,mask,opening_hypotheses)
    doors=doorway_candidates(opening_hypotheses,labels,room_items,corridor_items,dark)
    # Regions sealed by an unvalidated opening have uncertain boundaries; only
    # directly enclosed or room-side of a corroborated doorway are returned.
    # Retain directly observed bounded spaces first. Sealing possible openings
    # can change component IDs and boundaries; it must not discard rooms that
    # were already supported by the original raster.
    room_pairs=[(f"observed-{rid}",rec) for rid,rec in observed_rooms.items()]
    sealed_room_pairs=[]
    for rid,rec in room_items.items():
        if rec["item"]["virtualBoundaryFraction"]<=.08:
            sealed_room_pairs.append((rid,rec))
        else:
            near_room=(labels==rid).astype(np.uint8)
            nearby=cv2.dilate(near_room,np.ones((31,31),np.uint8))
            if any(nearby[int(round((d["points"][0][1]+d["points"][1][1])/2)),int(round((d["points"][0][0]+d["points"][1][0])/2))] for d in doors):
                sealed_room_pairs.append((rid,rec))
    observed_ids=set(observed_rooms)
    for rid,rec in sealed_room_pairs:
        x,y,ww,hh=rec["rect"];local=labels[y:y+hh,x:x+ww]==rid
        covered=observed_labels[y:y+hh,x:x+ww][local]
        if covered.size:
            ids,counts=np.unique(covered,return_counts=True)
            if any(int(k) in observed_ids and c/covered.size>.65 for k,c in zip(ids,counts)):
                continue
        room_pairs.append((f"sealed-{rid}",rec))
    ocr=ocr_room_labels(frame,labels,room_pairs)
    native_text=attach_pdf_native_labels(room_pairs,source_tokens,H)
    rooms=[rec["item"] for rid,rec in room_pairs]
    corridor_regions=[{**rec["item"],"id":f"corridor-region-{i}","kind":"UNCONFIRMED_CORRIDOR","geometryType":"Polygon"} for i,rec in observed_corridors.items() if rec["routeOverlap"]>20 or (not np.any(mask) and rec["slender"]>=3)]
    for rid,rec in corridor_items.items():
        if rec["routeOverlap"]<20:continue
        x,y,ww,hh=rec["rect"];local=labels[y:y+hh,x:x+ww]==rid
        covered=observed_labels[y:y+hh,x:x+ww][local]
        ids,counts=np.unique(covered,return_counts=True)
        if any(int(k) in observed_corridors and count/max(1,covered.size)>.6 for k,count in zip(ids,counts)):continue
        corridor_regions.append({**rec["item"],"id":f"corridor-seal-{rid}","kind":"UNCONFIRMED_CORRIDOR","geometryType":"Polygon"})
    for region in rooms+corridor_regions:semantic_space_geometry(region,dark.shape)
    for i,region in enumerate(rooms):
        region["kind"]="UNCONFIRMED_SPACE";region["id"]=f"room{i+1}"
    doors=door_swing_candidates(rooms,mask,dark,np.isin(labels,list(corridor_items)),doors)
    for i,door in enumerate(doors):door["id"]=f"door{i+1}"
    strong_plain=False;adjacent_rooms=0;graph_ink_support=0.
    min_spur=max(10,round(w*.010))
    if np.count_nonzero(mask)>max(150,w*.11):
        evidence="red-route-marking"
        confidence=.68
        nodes,edges=graph_from_mask(mask,evidence,confidence,min_spur)
        warnings.append("MARKED_ROUTE_ONLY; arrow graphics do not verify walkability, direction or exit status")
    else:
        evidence="enclosed-narrow-free-region"
        proposed,strong_plain,adjacent_rooms=corridor_region_proposal(labels,dict(sealed_room_pairs),corridor_items,dark)
        confidence=.58 if strong_plain else .46
        mask=proposed if np.any(proposed) else plain_corridor_mask(dark,valid)
        nodes,edges=graph_from_mask(mask,evidence,confidence,min_spur)
        graph_ink_support=observed_route_support(mask,edges)
        strong_plain=strong_plain and graph_ink_support>=.995 and bool(edges)
        # Monochrome architectural evidence excludes colored, uncontrolled photos.
        hs=cv2.cvtColor(frame,cv2.COLOR_BGR2HSV)
        strong_plain=strong_plain and float(np.mean(hs[:,:,1][valid>0]>35))<.02
        # Pure architectural lines can represent furniture and closed rooms.
        warnings.append("UNVERIFIED_CORRIDOR_INFERENCE; verify region type and opening connectivity")
    corridor_regions.extend(observed_corridor_ribbons(edges,dark,rooms))
    walls=classify_supplemental_walls(walls,rooms,dark.shape)
    access_candidates=room_access_hypotheses(doors,rooms,edges,dark)
    facilities=facility_symbol_candidates(frame,valid,annotation,mask,edges)
    facilities.extend(stair_symbol_candidates(walls,facilities,dark.shape))
    components=component_count(nodes,edges)
    potential_crossings=crossing_candidates(dark,edges) if evidence=="red-route-marking" else []
    gaps=marker_gap_candidates(nodes,edges,markers) if evidence=="red-route-marking" else []
    quality_issues=[]
    resubmit=[]
    def issue(code,message,severity="WARNING",resubmit_message=None):
        quality_issues.append({"code":code,"severity":severity,"message":message})
        if resubmit_message:resubmit.append({"code":code,"message":resubmit_message})
    gray=cv2.cvtColor(frame,cv2.COLOR_BGR2GRAY)
    valid_core=cv2.erode(valid,np.ones((7,7),np.uint8))>0
    lap=cv2.Laplacian(gray,cv2.CV_32F)[valid_core]
    sharp=float(np.var(lap)) if lap.size else 0.
    if min(ow,oh)<320 or min(w,h)<180:issue("LOW_RESOLUTION","도면 해상도가 낮아 세부 벽선과 출입구 구분이 어렵습니다.","ERROR","도면 영역을 최소 짧은 변 320픽셀 이상으로 촬영 또는 확대하여 다시 올려 주세요.")
    if sharp<8 and not edges:issue("LOW_DETAIL","선명도 또는 선 대비가 부족합니다.","ERROR","초점을 맞추고 반사광 없이 정면에서 촬영하여 다시 올려 주세요.")
    if markers:issue("PRINTED_LOCATION_MARKER","현재 위치 표식은 건축 구조나 경로가 아니므로 제외했습니다.")
    if method=="evacuation-header-crop":issue("CROP_ONLY","자동 영역 검출은 투시 보정이 아닌 자르기입니다. 기울어진 사진은 왜곡이 남을 수 있습니다.")
    if method=="whole-image":issue("FULL_FRAME_ASSUMPTION","도면 영역을 확인하지 못해 전체 이미지를 분석했습니다.")
    if not edges:issue("NO_ROUTE_EVIDENCE","지원되는 경로가 검출되지 않았습니다.","ERROR","복도와 벽선이 끊기지 않고 선명하게 보이는 전체 평면도를 다시 올려 주세요.")
    if not walls:issue("NO_WALL_EVIDENCE","지원되는 벽선이 검출되지 않았습니다.","ERROR","벽선과 방 경계가 선명한 고해상도 평면도를 다시 올려 주세요.")
    if not rooms and len(walls)>=20:issue("ROOM_GEOMETRY_INCOMPLETE","여러 벽선이 검출되었으나 닫힌 공간 윤곽을 복원하지 못했습니다.","ERROR","벽과 문 개구부, 호실 경계가 선명한 도면을 다시 제공하거나 공간 후보를 직접 보정하십시오.")
    if rooms and not any(r.get("label") for r in rooms) and len(rooms)>=4 and method=="evacuation-header-crop":issue("ROOM_LABELS_UNREADABLE","공간 후보의 호실 번호를 판독할 수 없습니다.","ERROR","호실 번호가 선명한 정면 사진 또는 원본 PDF를 제공하십시오.")
    if native_text["conflicts"]:issue("ROOM_LABEL_CONFLICT","PDF 문자 데이터와 이미지 판독 또는 공간 내부 호실 표기가 상충합니다.","ERROR","상충 호실의 실제 명칭과 구분 경계를 확인하십시오.")
    if potential_crossings:issue("POTENTIAL_WALL_CROSSING","경로 후보와 교차하는 양쪽 어두운 선분이 있습니다. 벽인지 계단 표현인지 관리자가 확인해야 합니다.","ERROR","경로와 벽·문·계단의 관계를 확인할 수 있는 깨끗한 도면을 올리거나 재도면 후보를 수정해 주세요.")
    if gaps:issue("OCCLUDED_LINK_CANDIDATE","표식 양쪽의 관찰된 일직선 경로를 참고하여 별도 연결 후보를 생성했습니다. 검토 전 실제 엣지에 포함하지 않습니다.")
    if components>1:issue("DISCONNECTED_GRAPH","독립된 경로 성분 사이의 연결 근거가 부족합니다.","ERROR","현재 위치 표식·반사광·잘림으로 가려진 경로를 확인할 수 있는 다른 도면 또는 정면 사진을 올려 주세요.")
    if evidence!="red-route-marking" and edges and not strong_plain:issue("AMBIGUOUS_FREE_REGION","길쭉한 빈 영역이 복도인지 확정할 수 없습니다.","ERROR","복도와 출입구 경계가 명확한 도면을 올리거나 관리자가 후보를 수정해 주세요.")
    if components>1:warnings.append("DISCONNECTED_GRAPH; no inferred gaps connected")
    if not edges:warnings.append("NO_SUPPORTED_ROUTES")
    if not walls:warnings.append("NO_SUPPORTED_WALL_STROKES")
    warnings.append("PHYSICAL_SCALE_UNKNOWN; distances in derived-frame pixels")
    warnings.append("ROOM_AND_DOOR_GEOMETRY_CANDIDATES_ONLY; review manually; stairs, exits, elevations not classified")
    status="REVIEW_REQUIRED" if edges and walls and components==1 and (evidence=="red-route-marking" or strong_plain) and not resubmit else "HOLD"
    # On detected evacuation signs, fit the derived frame around the actual
    # extracted geometry, not the removed legend. Preserve the full coordinate
    # transform and update *all* numeric geometry in lockstep.
    if method=="evacuation-header-crop" and walls and edges:
        all_points=[pt for v in walls+edges+gaps+rooms+doors+access_candidates+corridor_regions+facilities for pt in v["points"]]
        margin=max(12,round(max(w,h)*.015))
        x0=max(0,math.floor(min(pt[0] for pt in all_points))-margin)
        y0=max(0,math.floor(min(pt[1] for pt in all_points))-margin)
        x1=min(w,math.ceil(max(pt[0] for pt in all_points))+margin+1)
        y1=min(h,math.ceil(max(pt[1] for pt in all_points))+margin+1)
        if x1-x0>=64 and y1-y0>=64:
            H=np.array([[1,0,-x0],[0,1,-y0],[0,0,1]],np.float64)@H
            for n in nodes:n["point"]=[n["point"][0]-x0,n["point"][1]-y0]
            for v in walls+edges+gaps+rooms+doors+access_candidates+corridor_regions+facilities:
                v["points"]=[[a-x0,b-y0] for a,b in v["points"]]
                if "displayPoints" in v:v["displayPoints"]=[[a-x0,b-y0] for a,b in v["displayPoints"]]
                if "symbolBox" in v:v["symbolBox"]=[v["symbolBox"][0]-x0,v["symbolBox"][1]-y0,*v["symbolBox"][2:]]
            for region in rooms:
                if "labelPosition" in region:region["labelPosition"]=[region["labelPosition"][0]-x0,region["labelPosition"][1]-y0]
            markers=[[a-x0,b-y0,r] for a,b,r in markers]
            transformed=[]
            for a,b,ww,hh in excluded:
                l,t=max(a,x0),max(b,y0);rr,bb=min(a+ww,x1),min(b+hh,y1)
                if rr>l and bb>t:transformed.append([l-x0,t-y0,rr-l,bb-t])
            # Keep the mask provenance, even if the final redraw excludes its
            # whole rectangle. Its original cropped-frame rect is below.
            excluded_final=transformed
            w,h=x1-x0,y1-y0
        else:excluded_final=excluded
    else:excluded_final=excluded
    corridors=[{"id":e["id"],"points":e["points"],"confidence":e["confidence"],"evidence":e["evidence"]} for e in edges]
    quality={"issues":quality_issues,"resubmitRequired":bool(resubmit),"resubmitReasons":resubmit,"rectification":{"manual-perspective":"MANUAL_PERSPECTIVE","manual-roi":"CROP_ONLY","evacuation-header-crop":"CROP_ONLY","whole-image":"WHOLE_IMAGE"}[method],"graphComponents":components,"wallCandidateCount":len(walls),"detailLaplacianVariance":round(sharp,2),"potentialConflictEdgeIds":potential_crossings,"strongMonochromeGeometry":strong_plain,"adjacentRoomCount":adjacent_rooms,"graphFreeSpaceSupport":round(graph_ink_support,4)}
    result={"schemaVersion":VERSION,"status":status,"quality":quality,"identityHints":[] ,"source":{"sha256":sha,"width":ow,"height":oh,"transform":H.tolist(),"method":method,"excludedLegendRects":excluded_final,"legendMaskDetected":bool(excluded),"annotationMasks":markers},"plan":{"width":w,"height":h,"coordinateSpace":"FLOOR_IMAGE","walls":walls,"corridors":corridors,"corridorRegions":corridor_regions,"doors":doors,"regions":rooms,"facilities":facilities},"nodes":nodes,"edges":edges,"gapCandidates":gaps,"accessCandidates":access_candidates,"warnings":warnings,"metrics":{"components":components,"elapsedMs":round((time.monotonic()-start)*1000,1),"analysisMaxSide":MAX_SIDE,"routeMaskPixels":int(np.count_nonzero(mask)),"wallStrokeCount":len(walls),"routeMethod":evidence,"wallCleanup":wall_cleanup,"roomCandidateCount":len(rooms),"doorCandidateCount":len(doors),"roomAccessCandidateCount":len(access_candidates),"roomLabelOcr":ocr,"nativePdfText":native_text,"facilityCandidateCount":len(facilities)}}
    result["svg"]=vector_svg(result)
    return result


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--input",required=True)
    p.add_argument("--output",required=True)
    p.add_argument("--svg")
    p.add_argument("--text-tokens",help="Local extracted PDF native text token JSON; no external inquiry")
    group=p.add_mutually_exclusive_group()
    group.add_argument("--roi",help="x,y,width,height in source pixels")
    group.add_argument("--quad",help="TLx,TLy,TRx,TRy,BRx,BRy,BLx,BLy in source pixels")
    a=p.parse_args()
    try:
        roi=tuple(map(int,a.roi.split(","))) if a.roi else None
        quad=tuple(map(float,a.quad.split(","))) if a.quad else None
        if roi is not None and len(roi)!=4:raise ValueError("INVALID_ROI")
        if quad is not None and len(quad)!=8:raise ValueError("INVALID_QUAD")
        tokens=json.loads(Path(a.text_tokens).read_text(encoding="utf-8")) if a.text_tokens else None
        result=analyse(a.input,roi,quad,tokens)
        Path(a.output).write_text(json.dumps(result,ensure_ascii=False,separators=(",",":")),encoding="utf-8")
        if a.svg:Path(a.svg).write_text(result["svg"],encoding="utf-8")
    except Exception as e:
        print(f"floorplan_vectorizer: {type(e).__name__}: {e}",file=sys.stderr)
        return 2
    return 0

if __name__=="__main__":
    raise SystemExit(main())
