"""Pack small native AlphaEarth COG windows. Requires the GDAL command-line tools."""
import argparse
import array
import base64
import json
import pathlib
import re
import subprocess
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("output", type=pathlib.Path)
parser.add_argument("--index", type=pathlib.Path, help="Google aef_index.parquet for automatic tile selection")
parser.add_argument("--years", nargs="+", type=int, default=[2017, 2021, 2025])
parser.add_argument("tiles", nargs="*", help="YEAR=local.tif or YEAR=https://storage.googleapis.com/alphaearth_foundations/...")
parser.add_argument("--bbox", required=True, type=float, nargs=4, metavar=("WEST","SOUTH","EAST","NORTH"))
args = parser.parse_args()
west, south, east, north = args.bbox
if not (-180 <= west < east <= 180 and -80 <= south < north <= 84):
    parser.error("Invalid WGS84 bounds")
if not east-west < .5 or not north-south < .35:
    parser.error("Choose field-scale bounds")
if args.index:
    if args.tiles or not 2 <= len(set(args.years)) <= 4:
        parser.error("Use the index with two to four years and no explicit tiles")
    query = ["ogrinfo", "-json", "-features", "-spat", *map(str,args.bbox), str(args.index.resolve(strict=True))]
    records = json.loads(subprocess.check_output(query))["layers"][0]["features"]
    for year in sorted(set(args.years)):
        candidates = [f["properties"] for f in records if f["properties"]["year"]==year]
        # Require full coverage, allowing for overlapping UTM zones.
        candidates = [r for r in candidates if r["wgs84_west"] <= west and r["wgs84_south"] <= south
                      and r["wgs84_east"] >= east and r["wgs84_north"] >= north]
        candidates = sorted(candidates, key=lambda f: (f["crs"],f["path"]))
        if not candidates:
            parser.error(f"No single tile covers these bounds for {year}. Choose a smaller area or another year.")
        path = candidates[0]["path"]
        if not re.fullmatch(r"gs://alphaearth_foundations/satellite_embedding/v1/annual/\d{4}/\d{1,2}[NS]/[A-Za-z0-9_-]+\.tiff", path):
            parser.error("Unrecognized index entry")
        args.tiles.append(f"{year}=https://storage.googleapis.com/{path[5:]}")
if not 2 <= len(args.tiles) <= 4:
    parser.error("Pass two to four years of the same tile or supply --index")
pack = {}
for item in sorted(args.tiles):
    year, path = item.split("=",1)
    if not re.fullmatch(r"20\d\d",year) or year in pack.get("years", {}):
        parser.error("Expected distinct four-digit years")
    if path.startswith("https://storage.googleapis.com/alphaearth_foundations/"):
        path = "/vsicurl/" + path
    else:
        path = str(pathlib.Path(path).resolve(strict=True))
    opts = ["--config","GDAL_DISABLE_READDIR_ON_OPEN","TRUE","--config","GDAL_HTTP_TIMEOUT","45","--config","GDAL_CACHEMAX","96","--config","GDAL_HTTP_MULTIPLEX","NO","--config","GDAL_HTTP_MAX_RETRY","1"]
    info = json.loads(subprocess.check_output(["gdalinfo",*opts,"-json",path]))
    epsg = int(re.findall(r'ID\["EPSG",(\d+)\]',info["coordinateSystem"]["wkt"])[-1])
    x, dx, sx, y, sy, dy = info["geoTransform"]
    if (epsg//100 not in [326,327] or sx or sy or dx != 10 or abs(dy)!=10 or len(info["bands"])!=64
        or any(b["type"]!="Int8" or b.get("noDataValue")!=-128 or b["description"]!=f"A{i:02}" for i,b in enumerate(info["bands"]))):
        parser.error("Use the original 64-band 10 m AlphaEarth UTM product")
    points = "".join(f"{lon} {lat}\n" for lon in (west,east) for lat in (south,north))
    projected = subprocess.check_output(["gdaltransform","-s_srs","EPSG:4326","-t_srs",f"EPSG:{epsg}"],input=points,text=True)
    cols, rows = zip(*[(int((float(a)-x)//dx),int((float(b)-y)//dy)) for a,b,*_ in (s.split() for s in projected.splitlines())])
    left, top = min(cols), min(rows)
    width, height = max(cols)-left+1, max(rows)-top+1
    if left < 0 or top < 0 or max(cols)>=info["size"][0] or max(rows)>=info["size"][1] or width*height>20000:
        parser.error("Use a smaller area within one tile (20,000 native cells or fewer)")
    frame = [epsg,x+left*dx,y+top*dy,dy,width,height]
    if not pack:
        pack = {"frame":frame, "years":{}, "credit":"The AlphaEarth Foundations Satellite Embedding dataset is produced by Google and Google DeepMind. CC BY 4.0 · clipped and repacked."}
    if frame != pack["frame"]:
        parser.error("Windows must align")
    with tempfile.TemporaryDirectory() as tmp:
        dst = pathlib.Path(tmp)/"pixels.bin"
        subprocess.run(["gdal_translate",*opts,"-q","-srcwin",*map(str,[left,top,width,height]),"-ot","Int16","-of","ENVI","-co","INTERLEAVE=BIP",path,str(dst)],check=True)
        values = array.array("h",dst.read_bytes())
        if len(values)!=64*width*height:
            parser.error("Incomplete raster")
        data = bytes(n&255 for n in values)
        pack["years"][year] = base64.b64encode(data).decode("ascii")
out=json.dumps(pack,separators=(",",":"))
if args.output.suffix==".js":
    out="window.LandformEmbeddings="+out+";"
args.output.write_text(out+"\n")
