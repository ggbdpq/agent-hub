"""以锁定的 HTML 为唯一基准。原图不移动、不缩放、不遮罩，放大图仅用于人工定位。"""
import csv
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops


def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def checksum(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def bounds(el):
    return [el[key] for key in ("x", "y", "w", "h")]


def channel_peak(a, b):
    red, green, blue = ImageChops.difference(a, b).split()
    return np.asarray(ImageChops.lighter(ImageChops.lighter(red, green), blue))


def row_centers(box, nodes, dpi, pairs):
    # UIA 将设备行暴露为整个按钮。用同行单行读数的中心，与按钮中心比较。
    lines = {line["text"].strip(): line["rects"][0] for line in box["lines"]}
    rows = {}
    for label, text in pairs:
        el = next((n for n in nodes if (n["text"] or "").startswith(text)), None)
        if not el or label not in lines:
            raise ValueError("缺少行 " + label)
        _, y, _, h = lines[label]
        rows[label] = (el["y"] + el["h"] / 2) / dpi - (y + h / 2)
    return rows


def compare(folder, locked, case, window, audit):
    name = case["name"]
    dest = folder / name
    dest.mkdir(exist_ok=True)
    native = folder / (name + ".png")
    html = locked / (name + ".png")
    meta = load(html.with_suffix(".json"))
    if checksum(html) != meta["png"]:
        raise ValueError("HTML 基准图已变化")
    nodes = load(native.with_suffix(".json"))
    text = "|".join(n["text"] or "" for n in nodes)
    if not all(t in text for t in case["required"]) or not all(t in meta["text"] for t in case["expect"]):
        raise ValueError("页面状态不一致")
    if case["html"] != meta["steps"]:
        raise ValueError("原型操作步骤与锁定记录不符")
    ref = Image.open(html).convert("RGB")
    img = Image.open(native).convert("RGB")
    w, h = ref.size
    dpi = window["dpi"] / 96
    if ref.size != img.size or (w,h) != (window["w"],window["h"]) or meta["dpr"] != dpi or meta["zoom"] != 1:
        raise ValueError("DPI 或物理像素尺寸不符")
    if min(a[1]-a[0] for a in img.getextrema()) < 32:
        raise ValueError("无效帧")
    if meta["dark"] != (sum(img.getpixel((w//2, 3))) < 360):
        raise ValueError("主题不一致")
    selected = {"six": "6 小时", "day": "24 小时", "hover": "1 小时"}
    if name in selected and meta.get("selected") != selected[name]:
        raise ValueError("温度图选中时段不一致")
    if name == "hover" and meta.get("tip") != "14:02 69 °C":
        raise ValueError("未触发悬停读数")
    if name != "hover" and any(n.get("id") == "plot" and "小时 · " in n["text"] for n in nodes):
        raise ValueError("非悬停场景出现了图表提示")
    peak = channel_peak(ref, img)
    bad = peak > 24
    # 仅作抗锯齿诊断。相邻一像素存在近似颜色也计入原始差异。
    neighbor = np.zeros_like(bad)
    for dy,dx in ((1,0),(-1,0),(0,1),(0,-1)):
        x, y = max(0, dx), max(0, dy)
        right, bottom = w + min(0, dx), h + min(0, dy)
        neighbor[y:bottom, x:right] |= channel_peak(
            img.crop((x, y, right, bottom)), ref.crop((x-dx, y-dy, right-dx, bottom-dy))
        ) <= 24
    adjacent = int((neighbor & bad).sum())
    side = Image.new("RGB",(w*2,h))
    side.paste(ref);side.paste(img,(w,0))
    layer = Image.blend(ref,img,0.5)
    heat = np.zeros((h,w,3),dtype=np.uint8)
    heat[:,:,0] = np.where(bad,255,0)
    heat[:,:,1] = np.where(bad,255-peak,0)
    heat = Image.fromarray(heat)
    for key,pic in [("side",side),("overlay",layer),("heat",heat)]:
        pic.save(dest/(key+".png"),compress_level=1)
    by_id = {el["id"]:el for el in nodes if el.get("id")}
    buttons = {el["text"]:el for el in nodes if el["role"]=="Button"}
    regions = {}
    missing = []
    reasons = []
    for key in case["areas"]:
        el = by_id.get(key) or buttons.get({"报告":"查看报告","支付":"模拟支付"}.get(key,key))
        x,y,rw,rh = bounds(meta["boxes"][key])
        left,top,right,bottom = [round(v*dpi) for v in (x,y,x+rw,y+rh)]
        pixels = bad[max(0,top):bottom,max(0,left):right]
        if not pixels.size:
            raise ValueError("比较区域不可见 "+key)
        region = regions[key] = {"html":[x,y,rw,rh],"ratio":float(pixels.mean()),"pixels":int(pixels.sum())}
        if key in {"批准", "拒绝", "下单", "支付", "确认"}:
            # 纯文字按钮。相同位置若两图的通道极差相差 >2×24，则至少一个通道必定超差。
            # 只记录诊断，保留整块按钮（包括边框）和全图的原始分母、分子。
            rect = (left, top, right, bottom)
            source = np.ptp(np.asarray(ref.crop(rect), dtype=np.int16), axis=2)
            actual = np.ptp(np.asarray(img.crop(rect), dtype=np.int16), axis=2)
            ceiling = int(actual.max())
            minimum = int((source > ceiling + 48).sum())
            region["channelSpread"] = dict(
                htmlMax=int(source.max()), nativeMax=ceiling,
                minimumOverTolerance=minimum, total=int(pixels.size),
                minimumRatio=minimum / pixels.size,
            )
        if region["ratio"]>0.03:
            reasons.append(key+" 像素")
        if not el:
            missing.append(key)
            continue
        rect = [n/dpi for n in bounds(el)]
        offsets = [a-b for a,b in zip(rect,region["html"])]
        dx,dy,dw,dh = offsets
        edge = max(map(abs,[dx,dy,dx+dw,dy+dh]))
        region.update(native=rect,delta=offsets,maxEdge=edge)
        if (name, key) in {("detail", "popup"), ("trace", "talk")}:
            pairs = [("返回对话", "返回对话")]
            if name == "detail":
                pairs = [("92.6 °C", "A-03 ·"), ("86%", "A-01 ·"), ("74%", "A-02 ·")]
                pairs.extend((s, s) for s in ("执行进度", "创建巡检", "采集与分析", "识别异常", "请求审批"))
            offsets_y = row_centers(meta["boxes"][key], nodes, dpi, pairs)
            region["rowCenterDeltaY"] = offsets_y
            edge = region["maxEdge"] = max(edge, *map(abs, offsets_y.values()))
        if edge>4:
            reasons.append(key+" 边界")
        if min(rect[0],rect[1]) < -0.1 or rect[0]+rect[2]>w/dpi+0.1 or rect[1]+rect[3]>h/dpi+0.1:
            reasons.append(key+" 截断")
    if missing:
        reasons.append("未识别控件 "+" ".join(missing))
    if bad.mean()>0.01:
        reasons.append("全图像素")
    if not audit:
        reasons.append("交互未核实")
    # 固定大小的热点按有效像素排名，记录精确位置，避免全图留白淹没细节。
    tiles=[]
    for y in range(0,h,96):
        for x in range(0,w,160):
            box=(x,y,min(x+160,w),min(y+96,h))
            area=bad[y:box[3],x:box[2]]
            tiles.append((int(area.sum()),box))
    largest=sorted(tiles,reverse=True)[:3]
    for i,(_,box) in enumerate(largest):
        crop=Image.new("RGB",(4*160,96))
        for j,pic in enumerate((ref,img,layer,heat)):
            crop.paste(pic.crop(box),(160*j,0))
        crop.resize((1280,192),Image.Resampling.NEAREST).save(dest/f"zoom{i+1}.png",compress_level=1)
    edge=max((r.get("maxEdge",0) for r in regions.values()),default=0)
    key=max(regions,key=lambda k:regions[k]["ratio"])
    return dict(status="未通过" if reasons else "通过",ratio=float(bad.mean()),bad=int(bad.sum()),total=w*h,
                adjacentColorCandidates=adjacent,masks=[],maxEdge=edge,worst=key,local=regions[key]["ratio"],
                reasons=reasons,largest=largest,regions=regions,html=str(html),native=str(native),window=window)


def main(root):
    windows=[json.loads(s) for s in (root/"windows.jsonl").read_text(encoding="utf-8-sig").splitlines()] if (root/"windows.jsonl").exists() else []
    rows=[]
    for group in load(root/"plan.json"):
        gid,width=group["id"],group["width"]
        folder=root/str(width)
        folder.mkdir(exist_ok=True)
        window=next((v for v in windows if v["group"]==gid and v["w"]==round(width*v["dpi"]/96)),None)
        receipt=folder/(gid+"-audit.json")
        audit=load(receipt) if receipt.exists() else None
        verified=bool(audit and audit["writes"]==1 and audit["replays"]==1 and audit["dispatches"]==int(group["approve"]) and audit["approved"]==group["approve"])
        for case in group["cases"]:
            name=case["name"]
            try:
                if not window:
                    raise ValueError("未验证窗口身份")
                ref=root.parent/("html-"+str(window["dpi"]))
                lock=load(ref/"lock.json")
                if checksum(Path(lock["source"]))!=lock["sha256"]:
                    raise ValueError("原型变更")
                data=compare(folder,ref/str(width),case,window,verified)
            except (OSError,ValueError,KeyError,TypeError) as e:
                data={"status":"未验证","reasons":[str(e)]}
            (folder/(name+"-metrics.json")).write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding="utf-8")
            def fmt(k):
                return f"{data[k]*100:.3f}%" if k in data else "—"
            rows.append([width,name,data["status"],fmt("ratio"),fmt("local"),data.get("worst","—"),round(data.get("maxEdge",0),2) if "maxEdge" in data else "—","、".join(data["reasons"])])
    header=["宽度","场景","结论","全图","最大局部","区域","最大边差","原因"]
    with (root/"results.csv").open("w",newline="",encoding="utf-8-sig") as f:
        csv.writer(f).writerows([header,*rows])
    md=["| "+" | ".join(map(str,r))+" |" for r in [header,["---"]*len(header),*rows]]
    (root/"results.md").write_text("\n".join(md)+"\n",encoding="utf-8")
    print(root, {s:sum(row[2]==s for row in rows) for s in ("通过","未通过","未验证")})
    return 0 if len(rows)==72 and all(r[2]=="通过" for r in rows) else 1


if __name__=="__main__":
    sys.exit(main(Path(sys.argv[1])))
