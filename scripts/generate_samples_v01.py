"""Regenerate the original bundled studio samples with Python, NumPy and Pillow."""
from pathlib import Path
from collections import defaultdict
from io import BytesIO
import json
import math
import struct
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1] / "public" / "samples"
ROOT.mkdir(parents=True, exist_ok=True)
rng = np.random.default_rng(43)
geo = defaultdict(lambda: [[], [], [], []])
doc = {"asset": {"version": "2.0", "generator": "Prism Studio"}, "scene": 0,
       "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0, "name": "Reflex 66"}],
       "meshes": [{"primitives": []}], "materials": [], "bufferViews": [],
       "accessors": [], "images": [], "textures": []}
data = bytearray()

def view(raw):
    while len(data) % 4: data.append(0)
    i = len(doc["bufferViews"])
    doc["bufferViews"].append({"buffer": 0, "byteOffset": len(data), "byteLength": len(raw)})
    data.extend(raw)
    return i

def image(im):
    b = BytesIO()
    im.save(b, format="PNG")
    i = len(doc["images"])
    doc["images"].append({"bufferView": view(b.getvalue()), "mimeType": "image/png"})
    doc["textures"].append({"source": i})
    return {"index": i}

def material(name, color, metal, rough, texture=None, normal=None):
    props = {"baseColorFactor": [*color, 1], "metallicFactor": metal, "roughnessFactor": rough}
    if texture: props["baseColorTexture"] = texture
    m = {"name": name, "pbrMetallicRoughness": props}
    if normal: m["normalTexture"] = normal
    doc["materials"].append(m)
    return len(doc["materials"])-1

steel = material("Satin aluminium", (.55,.55,.51), .88,.25)
silver = material("Polished nickel", (.8,.77,.68), .95,.16)
black = material("Black enamel", (.022,.025,.024), .52,.26)
rubber = material("Vulcanite", (.014,.016,.016), .03,.57)
brass = material("Champagne brass", (.55,.32,.11), .84,.27)
blue = material("Coated optics", (.009,.058,.064), .73,.10)
inner = material("Optical glass", (.006,.021,.029), .45,.08)
red = material("Index red", (.48,.035,.012), .05,.38)
noise = rng.normal(0, 1, (384,384))
grad = (np.roll(noise,1,axis=1)-noise)*20
normal_img = np.uint8(np.clip(np.stack([128+grad,128+np.roll(grad,1,0),np.full_like(grad,249)],-1),0,255))
leather = material("Forest green leather", (.064,.091,.077), .04,.76,normal=image(Image.fromarray(normal_img)))

def surface(mat, positions, indices, uv=None, normals=None):
    ps = np.asarray(positions, dtype=float)
    ids = np.asarray(indices, dtype=int)
    if normals is None:
        normals = np.zeros_like(ps)
        for a,b,c in ids.reshape(-1,3):
            n = np.cross(ps[b]-ps[a], ps[c]-ps[a])
            for j in (a,b,c): normals[j] += n
        normals /= np.maximum(np.linalg.norm(normals,axis=1)[:,None], 1e-12)
    p,n,u,ix = geo[mat]
    ix.extend((ids.flatten()+len(p)).tolist())
    p.extend(ps.tolist()); n.extend(np.asarray(normals).tolist())
    u.extend(uv if uv is not None else [(0,0)]*len(ps))

def quad(mat,a,b,c,d,uv=None):
    surface(mat,[a,b,c,d],[0,1,2,0,2,3],uv or [(0,1),(1,1),(1,0),(0,0)])

def contour(w,h,r):
    pts=[]
    for x,y,start in [(w/2-r,h/2-r,0),(-w/2+r,h/2-r,90),(-w/2+r,-h/2+r,180),(w/2-r,-h/2+r,270)]:
        for t in np.linspace(start,start+90,7):
            pts.append((x+r*math.cos(math.radians(t)),y+r*math.sin(math.radians(t))))
    return pts

def case(x,y,z,w,h,d,r,mat,bevel=.027):
    rings=[]
    for dz,inset in [(-d/2,bevel),(-d/2+bevel,0),(d/2-bevel,0),(d/2,bevel)]:
        rings.append([(x+a,y+b,z+dz) for a,b in contour(w-2*inset,h-2*inset,max(.006,r-inset))])
    for lo,hi in zip(rings,rings[1:]):
        for j in range(len(lo)):
            k=(j+1)%len(lo)
            quad(mat,lo[j],lo[k],hi[k],hi[j])
    for i in (0,-1):
        pts=rings[i] if i==-1 else list(reversed(rings[i]))
        surface(mat,pts,[v for j in range(1,len(pts)-1) for v in (0,j,j+1)],[(a/w+.5,.5-b/h) for a,b,_ in pts])

def wheel(x,y,z,profile,mat,axis="z",count=72,teeth=0):
    pts=[]; idx=[]
    def axis_point(a,b,h):
        if axis=="x": return (x+h,y+b,z-a)
        if axis=="y": return (x+a,y+h,z-b)
        return (x+a,y+b,z+h)
    for h,r in profile:
        for j in range(count):
            t=2*math.pi*j/count
            rad=r*(1-.04*(j%2)) if teeth else r
            pts.append(axis_point(rad*math.cos(t),rad*math.sin(t),h))
    for i in range(len(profile)-1):
        for j in range(count):
            a=i*count+j; b=i*count+(j+1)%count
            idx.extend([a,b,b+count,a,b+count,a+count])
    surface(mat,pts,idx)
    for k in (0,len(profile)-1):
        ring=pts[k*count:(k+1)*count]
        if k==0: ring=ring[::-1]
        surface(mat,ring,[v for i in range(1,count-1) for v in (0,i,i+1)])

def disk(x,y,z,r,d,mat,axis="z",teeth=0):
    f=min(.013,d*.25,r*.1)
    wheel(x,y,z,[(-d/2,r-f),(-d/2+f,r),(d/2-f,r),(d/2,r-f)],mat,axis,96 if teeth else 64,teeth)

def sign(text, x,y,z,w,h,small=False):
    im=Image.new("RGB",(800,136),(27,31,29)); draw=ImageDraw.Draw(im)
    fontdir=Path("C:/Windows/Fonts")
    font=ImageFont.truetype(str(fontdir/("arial.ttf" if small else "arialbd.ttf")),85)
    draw.text((400,65),text,font=font,anchor="mm",fill=(224,218,193))
    m=material(text,(1,1,1),.22,.38,texture=image(im))
    quad(m,(x-w/2,y-h/2,z),(x+w/2,y-h/2,z),(x+w/2,y+h/2,z),(x-w/2,y+h/2,z))

# A twin-lens reflex with a leather-covered cast body and machined lens barrels.
case(0,0,0,2.12,3.0,1.36,.19,black,.06)
case(0,0,-.685,2.03,2.9,.06,.17,steel,.014)
case(0,0,-.73,1.95,2.82,.055,.15,leather,.012)
case(0,0,.606,2.15,2.98,.17,.17,silver)
case(0,0,.70,2.04,2.87,.075,.145,leather,.018)
case(0,-.04,.777,1.51,2.38,.10,.27,steel,.02)
case(0,-.04,.84,1.44,2.29,.085,.245,black,.018)
case(0,1.265,.749,1.48,.30,.09,.05,steel,.012)
sign("P R I S M",0,1.27,.798,1.31,.217)
for y,r in [(.52,.48),(-.57,.54)]:
    for depth,rad,thick,m,teeth in [(0,r+.085,.12,steel,0),(.08,r+.036,.12,black,0),(.15,r+.03,.052,silver,0),(.22,r+.025,.095,black,1),(.282,r+.002,.046,brass,0),(.318,r,.04,silver,0),(.344,r-.02,.045,black,0),(.373,r*.74,.025,steel,0),(.385,r*.70,.022,black,0),(.40,r*.57,.023,blue,0),(.412,r*.45,.015,inner,0)]:
        disk(0,y,.88+depth,rad,thick,m,teeth=teeth)
    for j in range(41):
        t=j*2*math.pi/41
        xx,yy=(r-.057)*math.cos(t),y+(r-.057)*math.sin(t)
        if j%3==0: disk(xx,yy,1.25,.011,.008,steel)
    disk(-.038,y+.029,1.302,r*.17,.004,blue)
sign("REFLEX  66",0,-1.30,.744,1.03,.132,True)
# Waist-level finder and folding hinges.
case(0,1.46,-.02,2.0,.19,1.34,.065,steel,.024)
case(0,1.57,-.01,1.85,.16,1.23,.055,black,.025)
case(0,1.665,-.02,1.70,.071,1.09,.035,steel,.017)
case(0,1.698,-.02,1.48,.044,.91,.02,leather,.016)
for x in [-.74,.74]: disk(x,1.56,.52,.055,.17,silver,"x")
for x in [-.82,.82]:
    for y in [-1.26,.97]:
        disk(x,y,.747,.045,.028,silver)
        case(x,y,.768,.052,.009,.008,.003,black,.001)
for x in [-.67,.67]:
    disk(x,-1.5,-.27,.15,.12,rubber,"y")
for s in [-1,1]:
    disk(s*1.07,.32,0,.4,.12,steel,"x")
    disk(s*1.16,.32,0,.348,.13,black,"x",1)
    disk(s*1.25,.32,0,.29,.07,silver,"x")
    disk(s*1.294,.32,0,.226,.033,black,"x")
    disk(s*1.318,.32,0,.082,.025,brass,"x")
    disk(s*1.07,1.04,.13,.12,.14,silver,"x")
    disk(s*1.095,-.64,.03,.22,.09,steel,"x",1)
    disk(s*1.155,-.64,.03,.14,.045,black,"x")
disk(.818,-.79,.765,.098,.11,silver)
disk(.818,-.79,.844,.068,.055,red)
for i in range(5):
    case(0,-1.43+.03*i,-.76,1.05,.012,.014,.005,black,.002)

def accessor(values, typ, kind, gl_type):
    ar=np.asarray(values,dtype=kind)
    obj={"bufferView":view(ar.tobytes()),"componentType":gl_type,"count":len(ar),"type":typ}
    if typ=="VEC3": obj.update(min=ar.min(axis=0).tolist(), max=ar.max(axis=0).tolist())
    doc["accessors"].append(obj)
    return len(doc["accessors"])-1

for mat,(pos,norm,uv,indices) in geo.items():
    attrs={"POSITION":accessor(pos,"VEC3","<f4",5126),"NORMAL":accessor(norm,"VEC3","<f4",5126),"TEXCOORD_0":accessor(uv,"VEC2","<f4",5126)}
    doc["meshes"][0]["primitives"].append({"attributes":attrs,"indices":accessor(indices,"SCALAR","<u4",5125),"material":mat})
while len(data)%4:data.append(0)
doc["buffers"]=[{"byteLength":len(data)}]
js=json.dumps(doc,separators=(",",":")).encode()
js+=b" "*(-len(js)%4)
(ROOT/"reflex_66_v01.glb").write_bytes(struct.pack("<4sII",b"glTF",2,28+len(js)+len(data))+struct.pack("<I4s",len(js),b"JSON")+js+struct.pack("<I4s",len(data),b"BIN\0")+data)

# Periodic glaze and weave samples, generated locally.
y,x=np.indices((512,512),dtype=float)
edge=np.minimum.reduce([x%128,127-x%128,y%128,127-y%128])
tile=np.clip(edge/5,0,1)
wave=np.sin(x*.08+np.cos(y*.06))*2+np.sin(y*.11)*1.4+rng.normal(0,1.25,x.shape)
img=np.uint8(np.clip(np.array([53,134,117])+wave[:,:,None]+(1-tile[:,:,None])*np.array([55,-33,-17]),0,255))
Image.fromarray(img).save(ROOT/"celadon_BaseColor_v01.jpg",quality=91)
h=(tile+.035*np.sin(x*.07)*np.cos(y*.08))
nx=-(np.roll(h,-1,1)-np.roll(h,1,1))*4
ny=(np.roll(h,-1,0)-np.roll(h,1,0))*4
vec=np.stack([nx,ny,np.ones_like(nx)],-1);vec/=np.linalg.norm(vec,axis=2)[:,:,None]
Image.fromarray(np.uint8((vec*.5+.5)*255)).save(ROOT/"celadon_NormalGL_v01.png")
Image.fromarray(np.uint8(np.clip(55+(1-tile)*130+wave,0,255))).save(ROOT/"celadon_Roughness_v01.jpg",quality=88)
threads=np.where((x//5+y//5)%2==0,np.cos((x%5-2)*.57),np.cos((y%5-2)*.57))*.32+.68
color=np.stack([threads*168,threads*130,threads*87],-1)+rng.normal(0,5,x.shape)[:,:,None]
Image.fromarray(np.uint8(np.clip(color,0,255))).save(ROOT/"linen_weave_v01.jpg",quality=96)
