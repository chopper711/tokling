#!/usr/bin/env python3
"""
给 bun 编出来的 Tokling.exe 换图标（资源管理器、任务栏里显示的那个）。

bun 的 --windows-icon 只能在 Windows 上用；现成的改资源工具（resedit）又不支持 bun 的 exe：
bun 把程序代码放在资源段后面的 .bun 段里，资源段不能变大（否则得挪 .bun 段）。这里不挪任何东西：
把原来的资源树读出来，图标换成我们的，整棵树原地写回原来的资源段（bun 的资源段有 260 多 KB，放得下）；
万一放不下，才写进文件末尾新加的一个段，再让 PE 头里的资源目录指过去。

用法：python3 desktop/win/pe_icon.py Tokling.exe helper/assets/app.ico
"""
import struct
import sys

RT_ICON, RT_GROUP_ICON = 3, 14


def align(n, a):
    return (n + a - 1) // a * a


# ---------- 读资源树 ----------
def read_tree(b, base_off, rva_to_off, off=0):
    """返回 {key: 子树或 (数据, codepage)}；key 是整数 id 或字符串名字"""
    chars, ts, major, minor, nnamed, nid = struct.unpack_from("<IIHHHH", b, base_off + off)
    out = {}
    for i in range(nnamed + nid):
        name, child = struct.unpack_from("<II", b, base_off + off + 16 + 8 * i)
        if name & 0x80000000:
            so = base_off + (name & 0x7FFFFFFF)
            ln = struct.unpack_from("<H", b, so)[0]
            key = b[so + 2 : so + 2 + 2 * ln].decode("utf-16-le")
        else:
            key = name
        if child & 0x80000000:
            out[key] = read_tree(b, base_off, rva_to_off, child & 0x7FFFFFFF)
        else:
            rva, size, cp, _ = struct.unpack_from("<IIII", b, base_off + child)
            o = rva_to_off(rva)
            out[key] = (b[o : o + size], cp)
    return out


# ---------- 写资源树 ----------
def sorted_keys(d):
    named = sorted([k for k in d if isinstance(k, str)], key=lambda s: s.upper())
    ids = sorted([k for k in d if isinstance(k, int)])
    return named + ids


def write_tree(tree, base_rva):
    """把资源树按 PE 规定的布局写成一段字节：目录表 → 数据项 → 名字 → 数据"""
    dirs, leaves, names = [], [], []

    def walk(node):  # 广度优先给目录编号
        queue = [node]
        while queue:
            n = queue.pop(0)
            dirs.append(n)
            for k in sorted_keys(n):
                v = n[k]
                if isinstance(k, str) and k not in names:
                    names.append(k)
                if isinstance(v, dict):
                    queue.append(v)
                else:
                    leaves.append(v)

    walk(tree)
    dir_off, pos = {}, 0
    for d in dirs:
        dir_off[id(d)] = pos
        pos += 16 + 8 * len(d)
    leaf_off = {}
    for lf in leaves:
        leaf_off[id(lf)] = pos
        pos += 16
    name_off = {}
    for nm in names:
        name_off[nm] = pos
        pos += 2 + 2 * len(nm)
    pos = align(pos, 8)
    data_off = {}
    for lf in leaves:
        data_off[id(lf)] = pos
        pos = align(pos + len(lf[0]), 8)

    out = bytearray(pos)
    for d in dirs:
        o = dir_off[id(d)]
        keys = sorted_keys(d)
        nn = sum(1 for k in keys if isinstance(k, str))
        struct.pack_into("<IIHHHH", out, o, 0, 0, 0, 0, nn, len(keys) - nn)
        for i, k in enumerate(keys):
            v = d[k]
            name = (0x80000000 | name_off[k]) if isinstance(k, str) else k
            child = (0x80000000 | dir_off[id(v)]) if isinstance(v, dict) else leaf_off[id(v)]
            struct.pack_into("<II", out, o + 16 + 8 * i, name, child)
    for lf in leaves:
        struct.pack_into("<IIII", out, leaf_off[id(lf)], base_rva + data_off[id(lf)], len(lf[0]), lf[1], 0)
        out[data_off[id(lf)] : data_off[id(lf)] + len(lf[0])] = lf[0]
    for nm in names:
        enc = nm.encode("utf-16-le")
        struct.pack_into("<H", out, name_off[nm], len(nm))
        out[name_off[nm] + 2 : name_off[nm] + 2 + len(enc)] = enc
    return bytes(out)


# ---------- ico → 资源 ----------
def ico_to_resources(ico):
    _, typ, count = struct.unpack_from("<HHH", ico, 0)
    if typ != 1:
        raise SystemExit("不是 .ico 文件")
    images, group = [], bytearray(struct.pack("<HHH", 0, 1, count))
    for i in range(count):
        w, h, cc, _, planes, bits, size, off = struct.unpack_from("<BBBBHHII", ico, 6 + 16 * i)
        images.append(ico[off : off + size])
        group += struct.pack("<BBBBHHIH", w, h, cc, 0, planes, bits, size, i + 1)
    return images, bytes(group)


def main(exe_path, ico_path):
    b = bytearray(open(exe_path, "rb").read())
    pe = struct.unpack_from("<I", b, 0x3C)[0]
    nsec_off = pe + 6
    nsec = struct.unpack_from("<H", b, nsec_off)[0]
    optsz = struct.unpack_from("<H", b, pe + 20)[0]
    opt = pe + 24
    if struct.unpack_from("<H", b, opt)[0] != 0x20B:
        raise SystemExit("只支持 64 位 exe")
    salign, falign = struct.unpack_from("<II", b, opt + 32)
    size_hdr = struct.unpack_from("<I", b, opt + 60)[0]
    dd_res = opt + 112 + 8 * 2
    sec_tab = opt + optsz

    secs = []
    for i in range(nsec):
        o = sec_tab + 40 * i
        vs, va, rs, rp = struct.unpack_from("<IIII", b, o + 8)
        secs.append((b[o : o + 8].rstrip(b"\0"), va, vs, rp, rs))

    def rva_to_off(rva):
        for _, va, vs, rp, rs in secs:
            if va <= rva < va + max(vs, rs):
                return rva - va + rp
        raise SystemExit(f"RVA {rva:#x} 不在任何段里")

    if sec_tab + 40 * (nsec + 1) > size_hdr:
        raise SystemExit("PE 头里放不下新的段")
    last_end = max(rp + rs for *_, rp, rs in secs)
    if last_end != len(b):
        raise SystemExit("exe 末尾还有别的数据（签名？），不敢动")

    res_rva = struct.unpack_from("<I", b, dd_res)[0]
    tree = read_tree(b, rva_to_off(res_rva), rva_to_off) if res_rva else {}

    images, group = ico_to_resources(open(ico_path, "rb").read())
    old_group = tree.get(RT_GROUP_ICON, {})
    gname = sorted_keys(old_group)[0] if old_group else 1
    langs = sorted_keys(old_group[gname]) if old_group else [1033]
    tree[RT_GROUP_ICON] = {gname: {lang: (group, 0) for lang in langs}}
    tree[RT_ICON] = {i + 1: {lang: (img, 0) for lang in langs} for i, img in enumerate(images)}

    # 首选：原地写回原来的资源段（放得下就不加新段，资源管理器读图标最稳）
    rsrc = next((x for x in secs if x[1] <= res_rva < x[1] + max(x[2], x[4])), None) if res_rva else None
    if rsrc and res_rva == rsrc[1]:
        _, va, vs, rp, rs = rsrc
        raw = write_tree(tree, va)
        if len(raw) <= min(vs, rs):
            b[rp : rp + rs] = raw + b"\0" * (rs - len(raw))
            struct.pack_into("<II", b, dd_res, va, len(raw))
            struct.pack_into("<I", b, opt + 64, 0)  # CheckSum：exe 不校验，改过内容后清零
            open(exe_path, "wb").write(b)
            print(f"  图标已写进 {exe_path}（{len(images)} 种尺寸，写回原资源段）")
            return

    # 放不下：在文件末尾加一个新的资源段
    new_va = align(max(va + vs for _, va, vs, *_ in secs), salign)
    raw = write_tree(tree, new_va)
    raw_size = align(len(raw), falign)
    raw_ptr = align(len(b), falign)

    hdr = struct.pack("<8sIIIIIIHHI", b".rsrc2", len(raw), new_va, raw_size, raw_ptr, 0, 0, 0, 0, 0x40000040)
    b[sec_tab + 40 * nsec : sec_tab + 40 * nsec + 40] = hdr
    struct.pack_into("<H", b, nsec_off, nsec + 1)
    struct.pack_into("<I", b, opt + 56, align(new_va + len(raw), salign))  # SizeOfImage
    struct.pack_into("<I", b, opt + 8, struct.unpack_from("<I", b, opt + 8)[0] + raw_size)  # SizeOfInitializedData
    struct.pack_into("<II", b, dd_res, new_va, len(raw))
    struct.pack_into("<I", b, opt + 64, 0)  # CheckSum：exe 不校验，改过内容后清零
    b += b"\0" * (raw_ptr - len(b))
    b += raw + b"\0" * (raw_size - len(raw))
    open(exe_path, "wb").write(b)
    print(f"  图标已写进 {exe_path}（{len(images)} 种尺寸）")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    main(sys.argv[1], sys.argv[2])
