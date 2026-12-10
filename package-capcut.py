"""Package the selected export files below their UTF-8 download name."""

import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


def main():
    source, destination, name, *files = sys.argv[1:]
    source = Path(source)
    with ZipFile(destination, "x", compression=ZIP_DEFLATED, compresslevel=1) as archive:
        archive.mkdir(name)
        for file in files:
            archive.write(source / file, f"{name}/{file}")


if __name__ == "__main__":
    main()
