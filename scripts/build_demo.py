"""Build a local, explicitly labelled evidence replay; never access a browser or model.

Usage: python scripts/build_demo.py path/to/demo-manifest.json
       python scripts/build_demo.py path/to/demo-manifest.json --prepare-only
The second form writes only PNG cards and the reviewed manifest copy.
All synthesis uses Windows System.Speech through narrate-demo.ps1.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import shutil
import subprocess
import sys
import wave
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont, ImageOps


ROOT = Path(__file__).resolve().parents[1]
DELIVERY = ROOT.parent / "交付材料"
ASSETS = DELIVERY / "演示素材"
VIDEO = DELIVERY / "问修_演示.mp4"
FONT = Path("C:/Windows/Fonts/msyh.ttc")
SIZE = (1920, 1080)
FPS = 12
MAX_SECONDS = 180
BG = "#0A1425"
PANEL = "#101F34"
TEXT = "#F1F5FA"
MUTED = "#9CB0C9"
TEAL = "#54D9C2"
RULE = "#27405C"
REPLAY_LABEL = "真实运行证据回放 · 等待已省略"


def required_text(value, field, maximum):
    if not isinstance(value, str) or not value.strip() or len(value) > maximum:
        raise ValueError(f"{field} must be nonempty text, at most {maximum} characters.")
    return value.strip()


def load_manifest(file):
    value = json.loads(file.read_text(encoding="utf-8-sig"))
    if not isinstance(value, dict) or value.get("schemaVersion") != 1:
        raise ValueError("Expected a manifest object with schemaVersion: 1.")
    title = required_text(value.get("title"), "title", 100)
    subtitle = required_text(value.get("subtitle", "实际运行证据回放"), "subtitle", 120)
    voice = required_text(value.get("voice", "Microsoft Huihui Desktop"), "voice", 100)
    rate = value.get("speechRate", 0)
    if type(rate) is not int or not -3 <= rate <= 3:
        raise ValueError("speechRate must be an integer from -3 to 3.")
    raw_scenes = value.get("scenes")
    if not isinstance(raw_scenes, list) or not 1 <= len(raw_scenes) <= 20:
        raise ValueError("scenes must contain 1 to 20 actual evidence scenes.")
    scenes = []
    for index, item in enumerate(raw_scenes, 1):
        if not isinstance(item, dict):
            raise ValueError(f"Scene {index} is not an object.")
        points = item.get("points")
        if not isinstance(points, list) or not 1 <= len(points) <= 5:
            raise ValueError(f"Scene {index}: provide 1 to 5 evidence points.")
        hold = item.get("holdSeconds", 1)
        if isinstance(hold, bool) or not isinstance(hold, (int, float)) or not math.isfinite(hold) or not 0.5 <= hold <= 5:
            raise ValueError(f"Scene {index}: holdSeconds must be between 0.5 and 5.")
        scene = {
            "title": required_text(item.get("title"), f"Scene {index} title", 90),
            "kicker": required_text(item.get("kicker"), f"Scene {index} kicker", 90),
            "points": [required_text(point, f"Scene {index} point", 240) for point in points],
            "narration": required_text(item.get("narration"), f"Scene {index} narration", 1800),
            "sourceLabel": required_text(item.get("sourceLabel"), f"Scene {index} sourceLabel", 220),
            "holdSeconds": float(hold),
        }
        if item.get("image"):
            image_path = required_text(item["image"], f"Scene {index} image", 1500)
            if "://" in image_path or image_path.startswith(("\\\\", "//")):
                raise ValueError("Only local PNG files are accepted; remote image URLs are disabled.")
            image_file = Path(image_path)
            if not image_file.is_absolute():
                image_file = file.parent / image_file
            image_file = image_file.resolve(strict=True)
            if not image_file.is_file() or image_file.suffix.lower() != ".png":
                raise ValueError(f"Scene {index}: image must be a local PNG file.")
            scene["image"] = str(image_file)
        scenes.append(scene)
    return {"schemaVersion": 1, "title": title, "subtitle": subtitle, "voice": voice, "speechRate": rate, "scenes": scenes}


def font(size):
    return ImageFont.truetype(str(FONT), size=size)


def wrap(draw, text, face, width):
    lines = []
    for paragraph in text.split("\n"):
        line = ""
        for char in paragraph:
            if line and draw.textlength(line + char, font=face) > width:
                lines.append(line.rstrip())
                line = char.lstrip()
            else:
                line += char
        lines.append(line.rstrip())
    return lines


def draw_text_block(draw, text, box, max_size=44, min_size=22, fill=TEXT, line_gap=1.42):
    left, top, right, bottom = box
    for size in range(max_size, min_size - 1, -1):
        face = font(size)
        lines = wrap(draw, text, face, right - left)
        step = round(size * line_gap)
        if len(lines) * step <= bottom - top:
            for index, line in enumerate(lines):
                draw.text((left, top + index * step), line, font=face, fill=fill)
            return len(lines) * step
    raise ValueError("Scene text cannot fit without becoming unreadable; shorten the title or points.")


def draw_points(draw, points, box, max_size=34):
    left, top, right, bottom = box
    for size in range(max_size, 23, -1):
        face = font(size)
        lines = [wrap(draw, point, face, right - left - 34) for point in points]
        line_height = round(size * 1.5)
        gap = 27
        if sum(len(item) * line_height for item in lines) + gap * (len(points) - 1) <= bottom - top:
            y = top
            for item in lines:
                draw.rounded_rectangle((left, y + 16, left + 9, y + 25), radius=3, fill=TEAL)
                for line in item:
                    draw.text((left + 30, y), line, font=face, fill=TEXT)
                    y += line_height
                y += gap
            return
    raise ValueError("Too much evidence text for one scene; split the scene or shorten points.")


def draw_scene(manifest, scene, index, directory):
    card = Image.new("RGB", SIZE, BG)
    draw = ImageDraw.Draw(card)
    draw.rounded_rectangle((62, 48, 120, 106), radius=14, fill=TEAL)
    draw.text((72, 51), "问", font=font(36), fill=BG)
    draw_text_block(draw, manifest["title"], (139, 58, 1250, 115), 27, 22)
    draw.rounded_rectangle((1323, 58, 1858, 111), radius=8, fill=PANEL, outline=RULE)
    draw.text((1345, 69), REPLAY_LABEL, font=font(24), fill=TEAL)
    draw.line((62, 137, 1858, 137), fill=RULE, width=2)
    draw_text_block(draw, scene["kicker"], (66, 166, 1858, 202), 23, 18, TEAL)
    draw_text_block(draw, scene["title"], (62, 207, 1858, 326), 52, 35, line_gap=1.25)

    if scene.get("image"):
        # Preserve every source pixel's aspect ratio; no clipping or invented image content.
        frame = (62, 353, 1230, 912)
        draw.rounded_rectangle(frame, radius=18, fill=PANEL, outline=RULE, width=2)
        with Image.open(scene["image"]) as original:
            if original.format != "PNG":
                raise ValueError("Image contents must be a PNG, not only a PNG filename.")
            original.load()
            rgba = original.convert("RGBA")
            paper = Image.new("RGBA", rgba.size, "white")
            paper.alpha_composite(rgba)
            fitted = ImageOps.contain(paper.convert("RGB"), (1132, 523), Image.Resampling.LANCZOS)
        x = frame[0] + (frame[2] - frame[0] - fitted.width) // 2
        y = frame[1] + (frame[3] - frame[1] - fitted.height) // 2
        card.paste(fitted, (x, y))
        draw.text((1272, 357), "证据解读", font=font(23), fill=MUTED)
        draw_points(draw, scene["points"], (1272, 407, 1848, 899), 32)
    else:
        draw.rounded_rectangle((62, 353, 1858, 912), radius=18, fill=PANEL, outline=RULE, width=2)
        draw.text((102, 383), "本段说明", font=font(23), fill=MUTED)
        draw_points(draw, scene["points"], (102, 439, 1796, 875), 39)

    draw_text_block(draw, "来源：" + scene["sourceLabel"], (66, 933, 1628, 992), 22, 18, MUTED, 1.3)
    draw.text((1714, 945), f"{index:02d} / {len(manifest['scenes']):02d}", font=font(25), fill=TEXT)
    draw.line((62, 1015, 1858, 1015), fill=RULE, width=3)
    progress = round(1796 * index / len(manifest["scenes"]))
    draw.line((62, 1015, 62 + progress, 1015), fill=TEAL, width=3)
    draw_text_block(draw, manifest["subtitle"], (66, 1032, 1600, 1074), 18, 16, MUTED)
    output = directory / f"scene-{index:03d}.png"
    card.save(output, optimize=True)
    return output


def command(args, cwd=None):
    result = subprocess.run([str(arg) for arg in args], cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
    if result.returncode:
        raise RuntimeError(f"{Path(str(args[0])).name} failed ({result.returncode}):\n{result.stderr[-6000:]}\n{result.stdout[-1500:]}")
    return result.stdout


def wav_seconds(file):
    with wave.open(str(file), "rb") as audio:
        if audio.getnframes() <= 0 or audio.getframerate() <= 0:
            raise ValueError(f"Speech audio is empty: {file.name}")
        return audio.getnframes() / audio.getframerate()


def write_json(file, value):
    file.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def build(manifest_file, prepare_only=False):
    if not FONT.is_file():
        raise FileNotFoundError("Microsoft YaHei font not found at C:/Windows/Fonts/msyh.ttc.")
    manifest = load_manifest(manifest_file)
    ASSETS.mkdir(parents=True, exist_ok=True)
    reviewed = ASSETS / "manifest-reviewed.json"
    write_json(reviewed, manifest)
    scene_files = [draw_scene(manifest, scene, index, ASSETS) for index, scene in enumerate(manifest["scenes"], 1)]
    print(f"Prepared {len(scene_files)} PNG evidence cards: {ASSETS}")
    if prepare_only:
        print("Preparation only: no speech synthesis or video encoding was run.")
        return
    ffmpeg, ffprobe, powershell = (shutil.which(name) for name in ("ffmpeg", "ffprobe", "powershell"))
    if not all((ffmpeg, ffprobe, powershell)):
        raise RuntimeError("ffmpeg, ffprobe and Windows powershell must be available on PATH.")
    command([powershell, "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", ROOT / "scripts" / "narrate-demo.ps1", "-ManifestPath", reviewed, "-OutputDirectory", ASSETS])
    segments = []
    for index, scene in enumerate(manifest["scenes"], 1):
        audio = ASSETS / f"speech-{index:03d}.wav"
        seconds = wav_seconds(audio)
        duration = math.ceil(max(5, seconds + scene["holdSeconds"]) * FPS) / FPS
        segments.append({"number": index, "title": scene["title"], "sourceLabel": scene["sourceLabel"], "speechSeconds": round(seconds, 3), "durationSeconds": duration, "image": f"scene-{index:03d}.png", "audio": audio.name, "video": f"segment-{index:03d}.mp4"})
    total = sum(item["durationSeconds"] for item in segments)
    write_json(ASSETS / "timing.json", {"replayLabel": REPLAY_LABEL, "fps": FPS, "estimatedSeconds": total, "maxSeconds": MAX_SECONDS, "scenes": segments})
    if total > MAX_SECONDS - 0.25:
        raise ValueError(f"Narration plus holds needs {total:.2f}s; shorten narration to stay below {MAX_SECONDS}s. No video was encoded.")
    for item in segments:
        print(f"Encoding {item['number']:02d}/{len(segments):02d} ({item['durationSeconds']:.2f}s)")
        command([ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-threads", "2", "-loop", "1", "-framerate", str(FPS), "-i", ASSETS / item["image"], "-i", ASSETS / item["audio"], "-t", f"{item['durationSeconds']:.6f}", "-map", "0:v:0", "-map", "1:a:0", "-c:v", "libx264", "-preset", "medium", "-tune", "stillimage", "-crf", "20", "-pix_fmt", "yuv420p", "-r", str(FPS), "-threads", "2", "-filter_threads", "2", "-af", "apad", "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "1", "-movflags", "+faststart", ASSETS / item["video"]])
    concat = ASSETS / "concat.txt"
    # Filenames are generated ASCII names; no manifest text enters concat syntax.
    concat.write_text("".join(f"file '{item['video']}'\n" for item in segments), encoding="ascii")
    temporary = ASSETS / "wenxiu-final.tmp.mp4"
    command([ffmpeg, "-hide_banner", "-loglevel", "error", "-y", "-threads", "2", "-f", "concat", "-safe", "1", "-i", concat, "-c", "copy", "-movflags", "+faststart", temporary])
    probe = json.loads(command([ffprobe, "-v", "error", "-show_entries", "format=duration,size:stream=codec_type,width,height,codec_name,r_frame_rate", "-of", "json", temporary]))
    actual_seconds = float(probe["format"]["duration"])
    video_streams = [stream for stream in probe["streams"] if stream["codec_type"] == "video"]
    if actual_seconds > MAX_SECONDS or len(video_streams) != 1 or (video_streams[0].get("width"), video_streams[0].get("height")) != SIZE:
        raise ValueError("Final video exceeds the duration limit or does not have the required 1920x1080 format; not published.")
    if not any(stream["codec_type"] == "audio" for stream in probe["streams"]):
        raise ValueError("Final video has no audio; not published.")
    temporary.replace(VIDEO)
    write_json(ASSETS / "video-metadata.json", {"video": VIDEO.name, "durationSeconds": actual_seconds, "sizeBytes": VIDEO.stat().st_size, "sha256": hashlib.sha256(VIDEO.read_bytes()).hexdigest(), "replayLabel": REPLAY_LABEL, "probe": probe})
    print(f"Created {VIDEO} ({actual_seconds:.2f}s; local TTS, no browser or model calls).")


def main():
    parser = argparse.ArgumentParser(description="Create a labelled local evidence replay from real PNGs and a reviewed JSON manifest.")
    parser.add_argument("manifest", type=Path, help="UTF-8 JSON evidence-scene manifest")
    parser.add_argument("--prepare-only", action="store_true", help="Write PNG cards and the normalized manifest only; no TTS/video")
    args = parser.parse_args()
    try:
        build(args.manifest.resolve(strict=True), args.prepare_only)
    except (OSError, ValueError, RuntimeError, wave.Error) as error:
        print(f"Demo build stopped: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
