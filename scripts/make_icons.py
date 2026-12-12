"""Compatibility entry point for the icon build script."""
from pathlib import Path
import subprocess


if __name__ == "__main__":
    subprocess.run(["node", str(Path(__file__).with_suffix(".mjs"))], check=True)
