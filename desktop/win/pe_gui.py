"""把 Windows exe 的 Subsystem 从命令行（3）改成窗口程序（2）：双击运行时不再弹黑色命令行窗口。
等价于 Visual Studio 的 editbin /SUBSYSTEM:WINDOWS，用法：python3 pe_gui.py TokenPet.exe"""
import struct
import sys

path = sys.argv[1]
with open(path, "r+b") as f:
    data = bytearray(f.read())
    pe = struct.unpack_from("<I", data, 0x3C)[0]
    assert data[pe:pe + 4] == b"PE\0\0", "不是 PE 文件"
    opt = pe + 24
    magic = struct.unpack_from("<H", data, opt)[0]
    assert magic in (0x10B, 0x20B), "未知的可选头"
    sub_off = opt + 68  # PE32 和 PE32+ 的 Subsystem 都在可选头第 68 字节
    old = struct.unpack_from("<H", data, sub_off)[0]
    struct.pack_into("<H", data, sub_off, 2)
    # 改了头要把校验和清零，否则个别杀毒软件会报文件被篡改
    struct.pack_into("<I", data, opt + 64, 0)
    f.seek(0)
    f.write(data)
print(f"  Subsystem {old} → 2（窗口程序）")
