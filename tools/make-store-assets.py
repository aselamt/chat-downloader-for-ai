"""Capture website and store views. Pass the folder containing the EN/TR
panel-current and panel-choose captures from tools/e2e/extension.js.
Set CHROME_BIN to override the Chrome executable."""
from pathlib import Path
import os
import shutil
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[1]
src = Path(sys.argv[1]).resolve()
store = root / "store"
assets = root / "docs/assets"
chrome = os.getenv("CHROME_BIN") or shutil.which("google-chrome") or shutil.which("chromium") or "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"


def capture(page, output, width, height, dark=False):
    subprocess.run([
        chrome, "--headless", "--no-first-run", "--disable-background-networking",
        "--hide-scrollbars", "--force-device-scale-factor=1",
        "--user-data-dir=" + str(work / "profile"),
        "--window-size=" + str(width) + "," + str(height),
        "--virtual-time-budget=1500", "--screenshot=" + str(output),
        *(["--force-dark-mode"] if dark else []), page.as_uri()
    ], check=True)


with tempfile.TemporaryDirectory() as temp:
    work = Path(temp)
    page = work / "preview.html"
    for lang in ("en", "tr"):
        demo = work / lang
        subprocess.run(["node", root / "tools/store-demo.js", demo, lang], check=True)
        archive = next(demo.glob("chats/*/conversation.html"))
        original = archive.read_text()
        for scheme in ("light", "dark"):
            dark = scheme == "dark"
            # Pin the demo's media query even when the host OS forces dark mode.
            archive.write_text(original.replace("@media(prefers-color-scheme:dark)",
                                                "@media all" if dark else "@media not all"))
            suffix = ("-dark" if dark else "") + "-" + lang + ".png"
            capture(archive, assets / ("screenshot-2" + suffix), 1280, 800, dark)
            for number, view in ((1, "current"), (3, "choose")):
                panel = src / f"panel-{view}-{scheme}-{lang}.png"
                shutil.copyfile(panel, assets / (f"screenshot-{number}" + suffix))
                if dark != (number == 3):
                    continue
                # The Store requires landscape frames. Show the archive beside the panel.
                page.write_text(f"""<!doctype html><style>
                  body {{margin:0; display:flex}}
                  iframe {{flex:1; border:0; height:100vh}}
                  img {{height:100vh; border-left:1px solid #648c8c}}
                </style><iframe src="{archive.as_uri()}"></iframe><img src="{panel.as_uri()}">""")
                capture(page, store / (f"screenshot-{number}-{lang}.png"), 1280, 800, dark)
        shutil.copyfile(assets / f"screenshot-2-{lang}.png", store / f"screenshot-2-{lang}.png")

    page.write_text(f"""<!doctype html><style>
      body {{margin:0; display:grid; place-items:center; height:100vh;
            background:radial-gradient(ellipse at top,#effdfc,#a4d9d7)}}
      img {{width:192px}}
    </style><img src="{(root / 'icons/icon512.png').as_uri()}">""")
    capture(page, store / "promo-small-440x280.png", 440, 280)
