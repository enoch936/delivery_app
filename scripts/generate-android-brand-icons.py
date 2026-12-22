from pathlib import Path

from PIL import Image, ImageDraw


ROOT = Path(__file__).resolve().parents[1]
NAVY = (7, 31, 75, 255)
BACKGROUND = (248, 250, 253, 255)
SIZES = {
    "mipmap-mdpi": 48,
    "mipmap-hdpi": 72,
    "mipmap-xhdpi": 96,
    "mipmap-xxhdpi": 144,
    "mipmap-xxxhdpi": 192,
}


def draw_mark(size: int) -> Image.Image:
    scale = size / 1024
    image = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)

    def polygon(points: list[tuple[int, int]]) -> None:
        draw.polygon([(round(x * scale), round(y * scale)) for x, y in points], fill=NAVY)

    # The angular P bowl and stem, with a transparent counter.
    polygon([
        (190, 132), (498, 132), (570, 145), (630, 178), (674, 229),
        (696, 293), (696, 354), (676, 409), (638, 455), (584, 487),
        (516, 504), (386, 504), (386, 672), (210, 830), (190, 830),
    ])
    counter = [(386, 256), (502, 256), (547, 270), (570, 297), (570, 332),
               (549, 360), (503, 376), (386, 376)]
    draw.polygon([(round(x * scale), round(y * scale)) for x, y in counter], fill=(0, 0, 0, 0))

    # The rising PK slash and its lower-right arm, joined through the bowl.
    polygon([(205, 794), (268, 858), (650, 467), (966, 145), (846, 145), (606, 357)])
    polygon([(609, 353), (681, 287), (1003, 816), (850, 816), (638, 482)])
    return image


def render() -> None:
    icon = Image.new("RGBA", (1024, 1024), BACKGROUND)
    icon.alpha_composite(draw_mark(1024))
    foreground = Image.new("RGBA", (432, 432), (0, 0, 0, 0))
    mark = draw_mark(286)
    foreground.alpha_composite(mark, ((432 - mark.width) // 2, (432 - mark.height) // 2))

    for app in ("customer-mobile", "courier-mobile"):
        res = ROOT / "apps" / app / "android" / "app" / "src" / "main" / "res"
        for directory, size in SIZES.items():
            target = res / directory / "ic_launcher.png"
            target.parent.mkdir(parents=True, exist_ok=True)
            icon.resize((size, size), Image.Resampling.LANCZOS).save(target, optimize=True)
        foreground_path = res / "drawable-nodpi" / "ic_launcher_foreground.png"
        foreground_path.parent.mkdir(parents=True, exist_ok=True)
        foreground.save(foreground_path, optimize=True)


if __name__ == "__main__":
    render()
