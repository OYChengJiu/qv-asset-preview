"""使用 Python、NumPy 和 Pillow 离线生成四套 RGBD 环境贴图。"""
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image

DEST = Path(__file__).resolve().parents[1] / "public" / "engine"
SIZE = 128
LOD_SCALE = .8


# 把向量归一化以便用于方向计算。
def unit(v):
    return v / np.linalg.norm(v, axis=-1, keepdims=True)


# 生成六个立方体面对应的采样方向。
def faces(width):
    t = (np.arange(width, dtype=np.float32) + .5) * (2 / width) - 1
    u, v = np.meshgrid(t, t)
    w = np.ones_like(u)
    # Babylon 环境贴图的面顺序为正 X、负 X、正 Y、负 Y、正 Z、负 Z。
    for axes in [(w, -v, -u), (-w, -v, u), (u, w, v), (u, -w, -v), (u, -v, w), (-u, -v, -w)]:
        yield unit(np.stack(axes, axis=-1))


# 将颜色转换为环境光计算使用的数组。
def rgb(color):
    return np.asarray(color, dtype=np.float32)


# 计算指定环境在采样方向上的亮度。
def radiance(preset, n):
    x, y, z = np.moveaxis(n, -1, 0)

    # 计算方向光斑在不同方向上的强度。
    def lobe(direction, spread):
        a, b, c = unit(rgb(direction))
        return np.exp((a*x + b*y + c*z - 1) / spread)[..., None]

    if preset == "window":
        # 由两扇高窗、深色窗框、暖色墙面和天花板反射组成室内光照。
        front = np.maximum(.01, .88*z - .475*x)
        u, v = np.abs((.88*x + .475*z) / front), np.abs(y / front - .19)
        panes = (u < .57) & (u > .035) & (v < .72) & (front > .4)
        return (rgb([.12, .085, .06]) + panes[..., None] * rgb([4.1, 5.0, 6.4])
                + lobe([.6, .45, -.78], .16) * rgb([1.3, .79, .4])
                + lobe([0, 1, 0], .23) * rgb([.55, .46, .33]))

    height = np.maximum(0, y)[..., None]
    if preset == "sunny":
        sky = rgb([.12, .39, .92]) + (1 - height)**3 * rgb([.77, .67, .43])
        sky += lobe([.62, .68, .39], .0019) * rgb([46, 40, 30])
        sky += lobe([.62, .68, .39], .057) * rgb([2.6, 2.4, 2.1])
        ground = rgb([.18, .19, .095])
    elif preset == "overcast":
        sky = rgb([.49, .56, .66]) + height * rgb([.47, .51, .55])
        sky += lobe([-.72, .58, -.5], .29) * rgb([.91, .91, .89])
        ground = rgb([.24, .26, .28])
    else:
        sky = rgb([.11, .066, .2]) + np.exp(-height * 4.8) * rgb([1.37, .36, .095])
        sky += lobe([-.84, .13, .52], .0017) * rgb([34, 12, 2.1])
        sky += lobe([-.84, .13, .52], .1) * rgb([3.4, .68, .11])
        ground = rgb([.12, .045, .04])
    horizon = (.5 + .5 * np.tanh(y * (8 if preset == "overcast" else 26)))[..., None]
    return ground + (sky - ground) * horizon


# 为指定粗糙度层级计算环境反射。
def prefilter(preset, directions, level):
    if not level:
        return radiance(preset, directions)
    # 当法线与视线重合时，对 GGX 反射方向进行重要性采样。
    # 只累加法线与光线点积为正的样本。细节层级与粗糙度的关系沿用 Babylon HDRFiltering。
    alpha = min(1, 2**(level / LOD_SCALE) / SIZE)
    count = min(2048, 64 << level)
    i = np.arange(count, dtype=np.float32)
    xi = (i + .5) / (count * (1 + alpha**2))
    cosine = 2 * (1 - xi) / (1 + (alpha**2 - 1) * xi) - 1
    angle = i * 2.39996323
    sine = np.sqrt(np.maximum(0, 1 - cosine**2))
    samples = np.stack([sine*np.cos(angle), sine*np.sin(angle), cosine], axis=-1)
    flat = directions.reshape(-1, 3)
    result = np.empty_like(flat)
    # 在最高分辨率下也限制临时采样数组的大小。
    chunk = 65536 // count
    for start in range(0, len(flat), chunk):
        n = flat[start:start+chunk]
        right = unit(np.cross(rgb([0, 1, 0] if np.abs(n[:, 1]).max() < .99999 else [1, 0, 0]), n))
        basis = np.stack([right, np.cross(n, right), n], axis=-2)
        light = radiance(preset, samples @ basis)
        result[start:start+chunk] = np.einsum("ijk,j->ik", light, cosine) / cosine.sum()
    return result.reshape(directions.shape)


# 将环境光投影为供引擎使用的辐照度系数。
def irradiance(base):
    # 先计算按立体角加权的矩，再进行余弦卷积和朗伯缩放，
    # 得到 Babylon 使用的二阶球面多项式系数。
    n = np.concatenate(list(faces(SIZE))).reshape(-1, 3).astype(np.float64)
    solid = np.max(np.abs(n), axis=1)**3
    light = np.concatenate(base).reshape(-1, 3) * (solid / solid.sum())[:, None]
    mean = light.sum(axis=0)
    linear = (4 / 3) * (n.T @ light)
    square = mean + (15 / 32) * ((n**2 - 1/3).T @ light)
    cross = (15 / 16) * ((n * np.roll(n, -1, axis=1)).T @ light)
    return dict(zip("x y z xx yy zz xy yz zx".split(), np.vstack([linear, square, cross]).round(7).tolist()))


# 生成并封装一套环境贴图。
def pack(preset):
    specular = {"mipmaps": [], "lodGenerationScale": LOD_SCALE}
    header = {"version": 2, "width": SIZE, "imageType": "image/png", "specular": specular}
    payload = bytearray()
    for level in range(SIZE.bit_length()):
        images = [prefilter(preset, n, level) for n in faces(SIZE >> level)]
        if not level:
            header["irradiance"] = irradiance(images)
        for image in images:
            divisor = np.floor(255 / np.maximum(1, image.max(axis=-1)))
            encoded = (image * divisor[..., None] / 255)**(1/2.2)
            rgba = np.dstack([np.rint(encoded * 255), divisor]).astype(np.uint8)
            out = io.BytesIO()
            Image.fromarray(rgba).save(out, format="PNG")
            specular["mipmaps"].append({"length": out.tell(), "position": len(payload)})
            payload.extend(out.getvalue())
    binary = bytes.fromhex("86168796f6d69636") + json.dumps(header, separators=(",", ":")).encode() + b"\0" + payload
    (DEST / f"{preset}.env").write_bytes(binary)
    print(preset, len(binary), flush=True)


if __name__ == "__main__":
    for name in ("window", "sunny", "overcast", "sunset"):
        pack(name)
