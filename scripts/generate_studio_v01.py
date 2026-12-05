"""Generate the bundled RGBD studio environment from analytic area lights."""
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image

out = Path(__file__).resolve().parents[1] / "public/engine/studio_v01.env"
size = 128
manifest = {
    "version": 2, "width": size, "imageType": "image/png",
    "irradiance": {key: [0.0, 0.0, 0.0] for key in ("x", "y", "z", "xx", "yy", "zz", "xy", "yz", "zx")},
    "specular": {"mipmaps": [], "lodGenerationScale": 0.8}
}
for axis in ("xx", "yy", "zz"):
    manifest["irradiance"][axis] = [.38, .40, .43]
manifest["irradiance"]["y"] = [.15, .16, .18]
payload = bytearray()
panels = [
    ([-.58,.64,.5], [.56,.25], [7.4,7.1,6.5]),
    ([.42,.83,-.35], [.65,.17], [4.5,5.1,6.0]),
    ([.85,.1,.35], [.12,.49], [2.6,2.8,3.2]),
    ([-.65,-.08,-.73], [.19,.45], [2.7,2.4,2.1])
]
for level in range(8):
    width = size >> level
    values = (np.arange(width) + .5) * 2 / width - 1
    u, v = np.meshgrid(values, values)
    ones = np.ones_like(u)
    for face in [(ones,-v,-u),(-ones,-v,u),(u,ones,v),(u,-ones,-v),(u,-v,ones),(-u,-v,-ones)]:
        n = np.stack(face, axis=2)
        n /= np.linalg.norm(n, axis=2)[:,:,None]
        sky = (n[:,:,1:2] + 1) * .5
        rgb = .045 + sky * np.array([.21,.25,.32])
        blur = .016 + .0025 * (2 ** (level * 1.22) - 1)
        for direction, extent, energy in panels:
            d = np.array(direction) / np.linalg.norm(direction)
            right = np.cross([0,1,0], d)
            right /= np.linalg.norm(right)
            up = np.cross(d,right)
            facing = n @ d
            denom = np.maximum(facing,.001)
            def band(axis, half):
                x = n @ axis / denom
                return .5 * (np.tanh((x+half)/blur) - np.tanh((x-half)/blur))
            area = band(right,extent[0]) * band(up,extent[1]) * (facing > 0)
            rgb += area[:,:,None] * np.array(energy)
        alpha = np.minimum(255,np.floor(255/np.maximum(.001, rgb.max(axis=2))))
        encoded = np.clip(rgb * alpha[:,:,None] / 255,0,1) ** (1/2.2)
        data = np.dstack([np.round(encoded * 255),alpha]).astype("uint8")
        output = io.BytesIO()
        Image.fromarray(data).save(output, format="PNG")
        binary = output.getvalue()
        manifest["specular"]["mipmaps"].append({"length":len(binary),"position":len(payload)})
        payload.extend(binary)
out.write_bytes(bytes.fromhex("86168796f6d69636") + json.dumps(manifest,separators=(",",":")).encode() + b"\0" + payload)
