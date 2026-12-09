"""生成 docs/assets/demo.gif：与 AgentDock 实际 CLI 输出一致的快速上手动图。

运行：python scripts/make-demo-gif.py
依赖：Pillow（pip install pillow）
"""

from __future__ import annotations

import os

from PIL import Image, ImageDraw, ImageFont

W, H = 960, 560

BG = (11, 18, 32)
GRID = (20, 30, 48)
WIN = (15, 23, 42)
WIN_BORDER = (30, 41, 59)
TITLE = (148, 163, 184)
STEP_COLOR = (251, 146, 60)
CMD = (147, 197, 253)
OUT = (203, 213, 225)
OK = (134, 239, 172)
DIM = (100, 116, 139)
PROMPT = (74, 222, 128)
DOT = [(248, 113, 113), (250, 204, 21), (74, 222, 128)]

FONT_CANDIDATES = [
    r"C:\Windows\Fonts\msyh.ttc",
    r"C:\Windows\Fonts\msyhbd.ttc",
    "/System/Library/Fonts/PingFang.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
]
MONO_CANDIDATES = [
    r"C:\Windows\Fonts\consola.ttf",
    "/System/Library/Fonts/Menlo.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
]


def _first_existing(paths: list[str]) -> str | None:
    for path in paths:
        if os.path.exists(path):
            return path
    return None


UI_FONT = _first_existing(FONT_CANDIDATES)
MONO_FONT = _first_existing(MONO_CANDIDATES) or UI_FONT


def font(size: int, mono: bool = False):
    path = MONO_FONT if mono else UI_FONT
    if path:
        return ImageFont.truetype(path, size)
    return ImageFont.load_default()


# (命令行, [(文本, 颜色, 是否打勾)])
STEPS = [
    (
        "agentdock report --agent all",
        [
            ("AgentDock 体检（本机）：100/100，等级 A", OUT, True),
            ("检查通过 33 项；提醒 0 项；需要处理 0 项。", OUT, False),
            ("可迁移内容：220 项。识别到需要保护的密钥：11 个。", OUT, False),
            ("可视化报告：./agentdock-report/agentdock-report.html", DIM, False),
        ],
    ),
    (
        "agentdock scan --agent all --root ~ --out ./scan-out",
        [
            ("扫描完成（工具范围：all）", OUT, True),
            ("已隔离 11 个密钥（导出时会替换为占位符）", OUT, False),
            ("清单：./scan-out/agentdock.scan.yml", DIM, False),
            ("密钥模板：./scan-out/.env.example", DIM, False),
        ],
    ),
    (
        "agentdock pack --from-scan ./scan-out/agentdock.scan.yml --out ./pkg --zip",
        [
            ("打包完成：./pkg", OUT, True),
            ("lock：./pkg/agentdock.lock.json（5466 个文件）", OUT, False),
            ("zip：./pkg.zip", DIM, False),
        ],
    ),
    (
        "agentdock verify ./pkg.zip",
        [
            ("校验通过：5466 个文件与 agentdock.lock.json 一致", OUT, True),
        ],
    ),
    (
        "agentdock install --dry-run ./pkg ./restore",
        [
            ("安装计划（dry-run — 未写入任何文件）：", OUT, True),
            ("target: ./restore", DIM, False),
            ("197 个新建 · 8 个合并 · 0 个覆盖 · 0 个无需改动 · 0 处冲突", OUT, False),
            ("加 --verbose 可查看逐项清单。", DIM, False),
        ],
    ),
]


def draw_frame(step_index: int, visible: int) -> Image.Image:
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)

    for x in range(0, W, 40):
        for y in range(0, H, 40):
            d.point((x, y), fill=GRID)

    x0, y0, x1, y1 = 48, 40, W - 48, H - 40
    d.rounded_rectangle([x0, y0, x1, y1], radius=18, fill=WIN, outline=WIN_BORDER, width=2)

    cy = y0 + 26
    for i, color in enumerate(DOT):
        dx = x0 + 26 + i * 24
        d.ellipse([dx, cy - 7, dx + 14, cy + 7], fill=color)

    title_font = font(15)
    d.text((x0 + 130, cy - 9), "agentdock — quick start", font=title_font, fill=TITLE)

    label = f"STEP {step_index + 1} / {len(STEPS)}"
    label_w = d.textlength(label, font=title_font)
    d.text((x1 - 30 - label_w, cy - 9), label, font=title_font, fill=STEP_COLOR)

    d.line([x0 + 1, cy + 20, x1 - 1, cy + 20], fill=WIN_BORDER, width=1)

    cmd, lines = STEPS[step_index]
    cmd_font = font(17, mono=True)
    fy = cy + 46
    d.text((x0 + 30, fy), "$", font=cmd_font, fill=PROMPT)
    d.text((x0 + 52, fy), cmd, font=cmd_font, fill=CMD)

    out_font = font(16)
    oy = fy + 46
    for text, color, check in lines[:visible]:
        if check:
            d.text((x0 + 30, oy), "√", font=out_font, fill=OK)
            d.text((x0 + 56, oy), text, font=out_font, fill=color)
        else:
            d.text((x0 + 56, oy), text, font=out_font, fill=color)
        oy += 32

    return img


def main() -> None:
    frames: list[Image.Image] = []
    durations: list[int] = []

    for step_index, (_, lines) in enumerate(STEPS):
        frames.append(draw_frame(step_index, 0))
        durations.append(650)
        for count in range(1, len(lines) + 1):
            frames.append(draw_frame(step_index, count))
            # 每步最后一行停留更久，作为该步骤的阅读时间。
            durations.append(1500 if count == len(lines) else 220)

    paletted = [frame.convert("P", palette=Image.ADAPTIVE, colors=96) for frame in frames]
    out_path = os.path.join("docs", "assets", "demo.gif")
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    paletted[0].save(
        out_path,
        save_all=True,
        append_images=paletted[1:],
        duration=durations,
        loop=0,
        optimize=True,
        disposal=2,
    )
    size_kb = os.path.getsize(out_path) / 1024
    print(f"wrote {out_path} ({W}x{H}, {len(frames)} frames, {size_kb:.0f} KB)")


if __name__ == "__main__":
    main()
