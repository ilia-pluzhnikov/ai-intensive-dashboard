"""Cut the hub dragon into cutout-rig layers.

Reads  tools/hub/dragon-source.png
Writes assets/hub/dragon/*.webp   — one full-canvas layer per part
       css/hub-dragon-rig.css     — layer urls, pivots, eye box (generated)

    python tools/hub/dragon_cut.py                  # build
    python tools/hub/dragon_cut.py --check          # rest pose must reproduce the source
    python tools/hub/dragon_cut.py --poses out.png  # extreme poses side by side: look for gaps
"""
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "tools" / "hub" / "dragon-source.png"
OUT_DIR = ROOT / "assets" / "hub" / "dragon"
CSS_OUT = ROOT / "css" / "hub-dragon-rig.css"

BOX = (33, 20, 1516, 987)  # crop in source px: the silhouette with a small margin
EXPORT_W = 528             # layer files: 3x of the 176 px the rig takes on the page

# Moving parts, in source px. "own" is what the part takes out of the picture.
# Parts that sit under the body carry a "layer": own plus a strip of their fur
# that tucks under the body at the joint, so a swung part never opens a gap.
# Parts that sit on top of the body (wing, head) get fur painted under them.
TAIL_OWN = [(412, 588), (425, 640), (440, 700), (452, 750), (455, 768), (430, 759), (400, 764),
            (375, 771), (350, 783), (300, 800), (200, 770), (30, 730), (20, 600), (100, 560),
            (300, 520), (400, 540)]
TAIL_LAYER = [(20, 600), (100, 560), (300, 520), (400, 540), (412, 588), (450, 598), (500, 640),
              (515, 700), (512, 770), (480, 800), (405, 795), (400, 764), (375, 771), (350, 783),
              (300, 800), (200, 770), (30, 730)]
TAIL_PIVOT = (445, 680)

NEAR_LEG_OWN = [(455, 768), (392, 843), (443, 884), (448, 897), (410, 935), (360, 990), (290, 1002),
                (240, 978), (230, 920), (255, 860), (300, 800), (350, 783), (375, 771), (400, 764),
                (430, 759)]
NEAR_LEG_LAYER = [(455, 768), (500, 790), (500, 880)] + NEAR_LEG_OWN[3:]
NEAR_LEG_PIVOT = (448, 825)

FAR_LEG_OWN = [(713, 878), (767, 866), (800, 855), (850, 830), (862, 824), (885, 838), (915, 846),
               (935, 870), (960, 893), (1012, 905), (1030, 930), (1030, 1002), (820, 1002),
               (800, 975), (760, 935), (700, 892), (706, 884)]
FAR_LEG_LAYER = [(700, 892), (700, 840), (767, 822), (800, 811), (850, 788), (880, 805)] + FAR_LEG_OWN[5:15]
FAR_LEG_PIVOT = (800, 868)

ARM_OWN = [(1130, 606), (1165, 606), (1215, 606), (1268, 588), (1300, 565), (1340, 556), (1525, 556),
           (1525, 800), (1075, 800), (1056, 765), (1050, 748), (1080, 705), (1100, 665), (1112, 640)]
ARM_LAYER = [(1085, 603)] + ARM_OWN[1:10] + [(1010, 760), (1035, 705), (1055, 665), (1070, 635)]
ARM_PIVOT = (1120, 685)

WING_OWN = [(498, 598), (507, 560), (520, 530), (547, 505), (598, 471), (650, 444), (707, 430),
            (775, 439), (806, 455), (806, 490), (784, 505), (785, 533), (795, 563), (808, 590),
            (818, 626), (790, 606), (773, 602), (727, 595), (680, 606), (660, 627), (647, 606),
            (627, 580), (600, 572), (543, 581), (512, 601)]
WING_PIVOT = (788, 478)

HEAD_OWN = [(827, 371), (800, 362), (780, 346), (750, 326), (735, 300), (735, 220), (800, 100),
            (960, 28), (1250, 28), (1525, 28), (1525, 556), (1340, 556), (1300, 565), (1268, 588),
            (1215, 606), (1165, 606), (1130, 604), (1100, 600), (1050, 591), (985, 571), (930, 550),
            (880, 515), (855, 470), (835, 420)]
HEAD_PIVOT = (950, 545)
# The neck: a band inside the head along its joint with the body. The body layer
# gets fur here, so a turned head shows a neck, not a hole
NECK = [(1135, 604)] + HEAD_OWN[17:] + [(827, 371), (850, 340), (880, 340), (900, 380), (940, 440),
                                        (1000, 490), (1060, 515), (1105, 540)]

FLAME_OWN = [(1338, 505), (1360, 496), (1385, 487), (1398, 483), (1413, 471), (1426, 456),
             (1450, 428), (1525, 428), (1525, 552), (1338, 552)]
FLAME_PIVOT = (1340, 515)  # at the mouth: the flame grows away from it

EYE = (1197, 388)  # centre of the eye — the laser starts here
EYE_BOX = (1126, 318, 1268, 458)
BROW = [(1100, 298), (1300, 379), (1300, 480), (1100, 480)]  # the eye is below the brow line
LASH = (30, 20, 22, 255)

FUR_SATURATION = 70  # HSV, 0..255: below it is fur, above — spikes, rims, membranes
OUTLINE_VALUE = 33   # HSV, 0..255: darker than this is an ink outline, not fur
WING_SHADOW = (0, 0, 0, 46)  # the fur under the wing is in its shade


def poly_mask(size, poly):
    mask = Image.new("L", size, 0)
    ImageDraw.Draw(mask).polygon(poly, fill=255)
    return mask


def with_alpha(img, mask):
    out = img.copy()
    out.putalpha(ImageChops.multiply(img.getchannel("A"), mask))
    return out


def take(img, poly):
    """img inside poly, transparent elsewhere."""
    return with_alpha(img, poly_mask(img.size, poly))


def erase(img, poly):
    """img with poly cut out."""
    return with_alpha(img, ImageChops.invert(poly_mask(img.size, poly)))


def solid(img):
    """Where img is opaque."""
    return img.getchannel("A").point(lambda v: 255 if v > 200 else 0)


def fur_under(img, mask):
    """Fur for a place the picture never shows — under a part that moves away.

    The plain fur of img is spread, pass by pass, until it covers mask."""
    hsv = img.convert("RGB").convert("HSV")
    plain = ImageChops.multiply(hsv.getchannel("S").point(lambda v: 255 if v < FUR_SATURATION else 0),
                                hsv.getchannel("V").point(lambda v: 255 if v >= OUTLINE_VALUE else 0))
    fur = with_alpha(img, plain)
    fur.putalpha(solid(fur))
    for _ in range(80):
        missing = ImageChops.multiply(mask, ImageChops.invert(fur.getchannel("A")))
        if not missing.getbbox():
            break
        # premultiplied, so empty pixels add no colour to the blur
        grown = fur.convert("RGBa").filter(ImageFilter.GaussianBlur(10)).convert("RGBA")
        grown.putalpha(grown.getchannel("A").point(lambda v: 255 if v >= 64 else 0))
        grown.alpha_composite(fur)
        fur = grown
    return with_alpha(fur, mask)


def tucked(src, own, layer):
    """A part that sits under the body: own, and its fur over the rest of layer.

    The strip is the part's own fur, not a copy of the body above it — a copy
    would carry the body's outlines and show them twice once the part swings."""
    part = take(src, own)
    strip = ImageChops.multiply(poly_mask(src.size, layer), ImageChops.invert(poly_mask(src.size, own)))
    out = fur_under(part, ImageChops.multiply(strip, solid(src)))
    out.alpha_composite(part)
    return out


def draw_eyelid(head):
    """The eye closed: head fur over the eye and a lash line."""
    size = head.size
    eye = Image.new("L", size, 0)
    ImageDraw.Draw(eye).ellipse(EYE_BOX, fill=255)
    eye = ImageChops.multiply(eye, poly_mask(size, BROW))
    around = with_alpha(head, ImageChops.invert(eye))
    lid = fur_under(around, eye)
    x0, y0, x1, y1 = EYE_BOX
    lash = Image.new("RGBA", size, (0, 0, 0, 0))
    ImageDraw.Draw(lash).arc((x0 + 10, y0 - 40, x1 - 10, y1 - 28), 25, 155, fill=LASH, width=9)
    lid.alpha_composite(with_alpha(lash, eye))
    return lid


def build(src):
    size = src.size
    body = src
    for own in (TAIL_OWN, NEAR_LEG_OWN, FAR_LEG_OWN, ARM_OWN, WING_OWN, HEAD_OWN):
        body = erase(body, own)
    under_wing = ImageChops.multiply(poly_mask(size, WING_OWN), solid(src))
    neck = ImageChops.multiply(poly_mask(size, NECK), solid(src))
    fur = fur_under(body, ImageChops.lighter(under_wing, neck))
    fur.alpha_composite(with_alpha(Image.new("RGBA", size, WING_SHADOW), under_wing))
    fur.alpha_composite(body)
    head = erase(take(src, HEAD_OWN), FLAME_OWN)
    layers = {  # paint order = DOM order in js/hub.js renderDragon()
        "tail": tucked(src, TAIL_OWN, TAIL_LAYER),
        "leg-far": tucked(src, FAR_LEG_OWN, FAR_LEG_LAYER),
        "leg-near": tucked(src, NEAR_LEG_OWN, NEAR_LEG_LAYER),
        "arm": tucked(src, ARM_OWN, ARM_LAYER),
        "body": fur,
        "wing": take(src, WING_OWN),
        "head": head,
        "flame": take(src, FLAME_OWN),
    }
    return layers, draw_eyelid(head)


def check(layers, src):
    """Layers stacked at rest must look like the source picture."""
    rest = Image.new("RGBA", src.size, (0, 0, 0, 0))
    for img in layers.values():
        rest.alpha_composite(img)
    # premultiplied, so fully transparent pixels compare equal whatever their RGB
    diff = ImageChops.difference(rest.convert("RGBa"), src.convert("RGBa"))
    bad = sum(1 for p in diff.getdata() if max(p) > 24)
    solid = sum(1 for a in src.getchannel("A").getdata() if a)
    share = bad / solid
    print(f"rest pose vs source: {bad} px differ ({share:.3%} of the silhouette)")
    return share < 0.005


def turned(img, pivot, deg):
    """img turned around pivot the way CSS rotate() turns it: clockwise for deg > 0."""
    return img.rotate(-deg, resample=Image.BICUBIC, center=pivot)


def pose(layers, lid, angles, blink=False):
    """The rig in one pose over the page's dark ground; angles — degrees per part."""
    frame = Image.new("RGBA", layers["body"].size, (22, 24, 30, 255))
    pivots = {"tail": TAIL_PIVOT, "leg-far": FAR_LEG_PIVOT, "leg-near": NEAR_LEG_PIVOT,
              "arm": ARM_PIVOT, "wing": WING_PIVOT}
    for name in ("tail", "leg-far", "leg-near", "arm", "body", "wing"):
        img = layers[name]
        frame.alpha_composite(turned(img, pivots[name], angles.get(name, 0)) if name in pivots else img)
    head = layers["head"].copy()
    if blink:
        head.alpha_composite(lid)
    head.alpha_composite(layers["flame"])
    frame.alpha_composite(turned(head, HEAD_PIVOT, angles.get("head", 0)))
    return frame.crop(BOX)


def poses(layers, lid, out):
    """A sheet of poses at the far ends of every swing — to look for gaps and ghosts."""
    sheet = [
        pose(layers, lid, {}),
        pose(layers, lid, {"tail": 9, "leg-near": 10, "leg-far": -10, "arm": -6, "wing": 12, "head": 3}),
        pose(layers, lid, {"tail": -9, "leg-near": -10, "leg-far": 10, "arm": 8, "wing": -4, "head": -4}, blink=True),
        pose(layers, lid, {"tail": 4, "wing": 6, "head": -14}),
    ]
    w, h = sheet[0].size
    page = Image.new("RGB", (w * 2, h * 2), (22, 24, 30))
    for i, img in enumerate(sheet):
        page.paste(img.convert("RGB"), ((i % 2) * w, (i // 2) * h))
    page.save(out)
    print(f"wrote {out}")


def export(img, name):
    crop = img.crop(BOX)
    size = (EXPORT_W, round(EXPORT_W * crop.height / crop.width))
    # premultiplied, so the colour of empty pixels does not leak into the edges
    small = crop.convert("RGBa").resize(size, Image.LANCZOS).convert("RGBA")
    small.save(OUT_DIR / f"{name}.webp", "WEBP", quality=88, method=6)


def pct(x, y):
    bx0, by0, bx1, by1 = BOX
    return f"{(x - bx0) / (bx1 - bx0) * 100:.2f}% {(y - by0) / (by1 - by0) * 100:.2f}%"


def write_css():
    bx0, by0, bx1, by1 = BOX
    w, h = bx1 - bx0, by1 - by0
    ex0, ey0, ex1, ey1 = EYE_BOX
    sides = (ey0 - by0) / h * 100, (bx1 - ex1) / w * 100, (by1 - ey1) / h * 100, (ex0 - bx0) / w * 100
    shut = "inset({:.2f}% {:.2f}% {:.2f}% {:.2f}%)".format(*sides)
    open_ = "inset({:.2f}% {:.2f}% {:.2f}% {:.2f}%)".format(sides[0], sides[1], 100 - sides[0], sides[3])

    def part(name, pivot=None):
        origin = f" transform-origin: {pct(*pivot)};" if pivot else ""
        return (f'.race .dragon-rig .part.{name} {{ background-image: '
                f'url("../assets/hub/dragon/{name}.webp");{origin} }}')

    lines = [
        "/* Generated by tools/hub/dragon_cut.py — do not edit by hand. */",
        f".race .dragon-rig {{ aspect-ratio: {w} / {h}; --lid-open: {open_}; --lid-shut: {shut}; }}",
        part("tail", TAIL_PIVOT),
        part("leg-far", FAR_LEG_PIVOT),
        part("leg-near", NEAR_LEG_PIVOT),
        part("arm", ARM_PIVOT),
        part("body"),
        part("wing", WING_PIVOT),
        f".race .dragon-rig .head-aim, .race .dragon-rig .head-idle {{ transform-origin: {pct(*HEAD_PIVOT)}; }}",
        part("head"),
        part("eyelid"),
        part("flame", FLAME_PIVOT),
        f".race .dragon-rig .eye {{ left: {(ex0 - bx0) / w * 100:.2f}%; top: {(ey0 - by0) / h * 100:.2f}%; "
        f"width: {(ex1 - ex0) / w * 100:.2f}%; height: {(ey1 - ey0) / h * 100:.2f}%; }}",
    ]
    CSS_OUT.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main():
    src = Image.open(SRC).convert("RGBA")
    layers, lid = build(src)
    if "--check" in sys.argv:
        sys.exit(0 if check(layers, src) else 1)
    if "--poses" in sys.argv:
        poses(layers, lid, sys.argv[sys.argv.index("--poses") + 1])
        return
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for name, img in {**layers, "eyelid": lid}.items():
        export(img, name)
    write_css()
    total = sum(p.stat().st_size for p in OUT_DIR.glob("*.webp"))
    print(f"wrote {len(layers) + 1} layers ({total / 1024:.0f} KB) and {CSS_OUT.name}")


if __name__ == "__main__":
    main()
